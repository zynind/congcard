//! Clients that follow a game through deltas, as the web client does with `applySnapshotDelta`.

use super::*;
use crate::frame::Frame;
use crate::wire::{Dec, Enc, Value};
use std::collections::HashSet;

/// Everybody at the table, and one connection without a place in the game.
#[derive(Default)]
pub struct Clients {
    frame: Frame,
    views: Vec<(Id, Value)>,
    /// Random rounds compare one client per move; a wrong value stays wrong, so it is found soon after.
    pub samples: bool,
    moves: usize,
}

/// Fields in alphabetical order, so that equal maps compare as equal.
fn sorted(value: Value) -> Value {
    match value {
        Value::Map(fields) => {
            let mut fields: Vec<_> = fields.into_iter().map(|(key, value)| (key, sorted(value))).collect();
            fields.sort_by(|a, b| a.0.cmp(&b.0));
            assert!(fields.is_sorted_by(|a, b| a.0 < b.0), "a field is sent twice");
            Value::Map(fields)
        }
        Value::List(items) => Value::List(items.into_iter().map(sorted).collect()),
        value => value,
    }
}

pub fn read(bytes: &[u8]) -> Value {
    let mut decoder = Dec::new(bytes);
    let value = decoder.value().expect("readable MessagePack");
    assert!(decoder.rest.is_empty());
    sorted(value)
}

fn encoded(fill: impl FnOnce(&mut Enc)) -> Value {
    let mut e = Enc::default();
    e.map(fill);
    read(&e.buf)
}

impl Clients {
    pub fn view(&self, id: Id) -> &Value {
        &self.views.iter().find(|(client, _)| *client == id).expect("a client").1
    }

    /// Sends everybody the changes since the last time and compares what they have with the truth.
    pub fn sync(&mut self, game: &mut Game) {
        let mut next = Frame::default();
        next.capture(game, self.frame.id + 1);
        let game = &*game;
        let people = game.players.iter().map(|player| player.id).chain(game.viewers.iter().map(|viewer| viewer.id));
        let ids: Vec<Id> = people.chain([Id::new("")]).collect();
        self.views.retain(|(id, _)| ids.contains(id));
        self.moves += 1;

        let shared = (self.frame.id > 0).then(|| encoded(|e| next.put_delta(e, &self.frame, game, None)));
        for (index, id) in ids.iter().enumerate() {
            let compares = !self.samples || index == self.moves % ids.len();
            let full = || encoded(|e| next.put_full(e, game, *id));
            let Some((_, view)) = self.views.iter_mut().find(|(client, _)| client == id) else {
                self.views.push((*id, full()));
                continue;
            };
            match &shared {
                Some(shared) if next.is_ordinary(&self.frame, *id) => apply(view, shared),
                _ => apply(view, &encoded(|e| next.put_delta(e, &self.frame, game, Some(*id)))),
            }
            if compares {
                let full = full();
                assert_same(*id, view, &full);
                check_secrets(game, *id, &full);
            }
        }
        self.frame = next;
    }
}

fn field<'a>(map: &'a mut Value, key: &str) -> Option<&'a mut Value> {
    let Value::Map(fields) = map else { return None };
    fields.iter_mut().find(|(name, _)| **name == *key).map(|(_, value)| value)
}

fn set(map: &mut Value, key: &str, value: Value) {
    let Value::Map(fields) = map else { panic!("{key} belongs into a map") };
    fields.retain(|(name, _)| **name != *key);
    // `nil` takes a field away.
    if value != Value::Nil {
        let index = fields.partition_point(|(name, _)| **name < *key);
        fields.insert(index, (key.into(), value));
    }
}

fn items(value: &Value) -> &[Value] {
    if let Value::List(items) = value { items } else { panic!("{value:?} is not a list") }
}

fn patch_cards(hand: Option<&mut Value>, patch: &Value, id: &str) {
    let Some(Value::List(hand)) = hand else { panic!("a patch for a hand that this client does not have") };
    for removed in patch.get("remove").map_or(&[][..], items) {
        let index = hand.iter().position(|card| card.get(id) == Some(removed)).expect("a card to take away");
        hand.remove(index);
    }
    hand.extend_from_slice(patch.get("add").map_or(&[], items));
}

fn append(view: &mut Value, key: &str, added: &Value, limit: usize) {
    let Some(Value::List(entries)) = field(view, key) else { panic!("{key} is missing") };
    entries.extend_from_slice(items(added));
    entries.drain(..entries.len().saturating_sub(limit));
}

fn apply(view: &mut Value, delta: &Value) {
    let Value::Map(changes) = delta else { panic!("a delta is a map") };
    assert_eq!(view.get("frameId"), delta.get("baseFrameId"));
    for (key, value) in changes {
        match &**key {
            "baseFrameId" => {}
            "actionLogAppend" => append(view, "actionLog", value, LOG_LIMIT),
            "presentationEventsAppend" => append(view, "presentationEvents", value, EVENT_LIMIT),
            "selfHandPatch" => {
                let me = field(view, "self").expect("a client with a hand");
                patch_cards(field(me, "hand"), value, "id");
                if let Some(drawn) = value.get("drawnCardId") {
                    set(me, "drawnCardId", drawn.clone());
                }
            }
            "playerPatches" => {
                let Some(Value::List(players)) = field(view, "players") else { panic!("players are missing") };
                for patch in items(value) {
                    let player = players.iter_mut().find(|player| player.get("id") == patch.get("id")).unwrap();
                    let Value::Map(changes) = patch else { panic!("a patch is a map") };
                    for (key, value) in changes {
                        match &**key {
                            "oppositeHandPatch" => patch_cards(field(player, "oppositeHand"), value, "trackingId"),
                            key => set(player, key, value.clone()),
                        }
                    }
                }
            }
            key => set(view, key, value.clone()),
        }
    }
}

fn assert_same(id: Id, view: &Value, truth: &Value) {
    if view == truth {
        return;
    }
    let (Value::Map(seen), Value::Map(real)) = (view, truth) else { unreachable!() };
    for (key, _) in seen.iter().chain(real) {
        assert_eq!(view.get(key), truth.get(key), "{id:?} has a wrong {key}");
    }
}

/// Nobody may learn a card or a token of somebody else, except where the rules show it.
fn check_secrets(game: &Game, id: Id, view: &Value) {
    let others = || game.players.iter().filter(|player| player.id != id);
    let cards = others().flat_map(|player| &player.hand).map(|card| card.id.text().to_string());
    let secrets: HashSet<String> = cards.chain(others().map(|player| player.token.to_string())).collect();
    let peeks = game.chaos.as_ref().is_some_and(Chaos::is_peek_reveal);
    let chaos = view.get("pendingChaos");
    if chaos.and_then(|chaos| chaos.get("selectableCards")).is_some() {
        assert_eq!(text_of(at(view, "pendingChaos.chooserId")), id.as_str(), "only the chooser sees the choice");
    }
    assert_eq!(chaos.is_some_and(|chaos| chaos.get("revealedHands").is_some()), peeks);

    let is_shown = |key: &str| match key {
        "pendingBatchPlay" | "selectableCards" | "affectedCards" | "collectedCards" => true,
        "revealedHands" | "oppositeHand" => peeks,
        _ => false,
    };
    let mut open = vec![("", view)];
    while let Some((key, value)) = open.pop() {
        match value {
            Value::Str(text) => assert!(!secrets.contains(text), "{id:?} sees a secret in {key}"),
            Value::List(items) => open.extend(items.iter().map(|item| (key, item))),
            Value::Map(fields) => {
                open.extend(fields.iter().filter(|(key, _)| !is_shown(key)).map(|(key, value)| (&**key, value)));
            }
            _ => {}
        }
    }
    let own = view.get("players").map_or(&[][..], items).iter().find(|player| text_of(at(player, "id")) == id.as_str());
    assert!(own.is_none_or(|own| own.get("oppositeHand").is_none()), "{id:?} sees the backs of their own cards");
}

/// Whether each of these clients can be sent the same changes as somebody who only watches.
fn share(table: &mut Table, change: impl FnOnce(&mut Table)) -> String {
    let mut before = Frame::default();
    before.capture(&mut table.game, 1);
    change(table);
    let mut after = Frame::default();
    after.capture(&mut table.game, 2);
    let people = table.players.iter().map(|player| player.id).chain(table.viewers.iter().map(|viewer| viewer.id));
    let shares = people.filter(|id| after.is_ordinary(&before, *id));
    shares.map(|id| id.to_string()).collect::<Vec<_>>().join(" ")
}

/// The changes one client is sent.
fn delta(table: &mut Table, who: &str, change: impl FnOnce(&mut Table)) -> Value {
    let mut before = Frame::default();
    before.capture(&mut table.game, 1);
    change(table);
    let mut after = Frame::default();
    after.capture(&mut table.game, 2);
    encoded(|e| after.put_delta(e, &before, &table.game, (!who.is_empty()).then(|| Id::new(who))))
}

const FLIP_HANDS: &str = "r7/k3 g1/p1 g2/p2 g3/p3 g4/p4 b1/c1 | g6/p6 g7/p7 g8/p8 b2/c2 b3/c3 | g9/p9 b6/c6";

fn flip_table() -> Table {
    let mut t = table(FLIP_HANDS, "mode=flip");
    t.pile("y1/o1 y2/o2 y3/o3");
    t.join("watcher");
    t
}

#[test]
fn everybody_who_is_not_involved_shares_one_delta() {
    let mut t = flip_table();
    let pings = share(&mut t, |t| {
        t.players[0].ping = 42;
        t.players[1].ping = 65;
    });
    assert_eq!(pings, "a b c watcher");
    assert_eq!(share(&mut t, |t| t.ok("a plays r7")), "b c watcher");
    // The first draw of somebody shows them their own card.
    assert_eq!(share(&mut t, |t| t.ok("b draws")), "a c watcher");
}

#[test]
fn a_ping_changes_nothing_else() {
    let mut t = flip_table();
    let change = delta(&mut t, "b", |t| t.players[0].ping = 33);
    let Value::Map(fields) = &change else { unreachable!() };
    let keys: Vec<&str> = fields.iter().map(|(key, _)| &**key).collect();
    assert_eq!(keys, ["baseFrameId", "frameId", "playerPatches", "seq", "serverNow"]);
    assert_eq!(items(at(&change, "playerPatches")).len(), 1);
    assert_eq!(
        at(&change, "playerPatches.0"),
        &encoded(|e| {
            e.field("id", "a");
            e.field("ping", &33i64);
        })
    );
}

#[test]
fn hands_change_card_by_card() {
    let mut t = flip_table();
    let (id, back) = (t.players[0].hand[0].id, t.view("b"));
    let back = text_of(at(&back, "players.0.oppositeHand.0.trackingId"));
    let play = |t: &mut Table| t.ok("a plays r7");

    let mut other = flip_table();
    other.players[0].hand[0] = t.players[0].hand[0];
    let shared = delta(&mut t, "", play);
    expect(&shared, "playerPatches.0.id=a playerPatches.0.oppositeHand=- self=- selfHandPatch=-");
    assert_eq!(text_of(at(&shared, "playerPatches.0.oppositeHandPatch.remove")), back);

    let own = delta(&mut other, "a", play);
    expect(&own, "self=- playerPatches.0.id=a playerPatches.0.oppositeHandPatch=- selfHandPatch.add=-");
    assert_eq!(text_of(at(&own, "selfHandPatch.remove")), id.text().as_str());

    for (who, path) in [("a", "playerPatches.0.oppositeHandPatch"), ("b", "selfHandPatch")] {
        let mut t = flip_table();
        t.current_seat = 1;
        t.ok("b draws");
        let change = delta(&mut t, who, |t| {
            while t.counts()[1] == 5 {
                t.step()
            }
        });
        assert_eq!(items(at(&change, &format!("{path}.add"))).len(), 1, "{who}");
        assert_eq!(at(&change, &format!("{path}.remove")), &Value::Undefined);
        assert_eq!(at(&change, "self"), &Value::Undefined);
    }
}

#[test]
fn only_the_drawer_sees_a_card_before_it_is_played() {
    let mut t = table("g1 | g2", "");
    t.pile("b7");
    t.ok("a draws");
    t.sees("a", "pendingDraw.reveal.visibleCard: color=blue value=7");
    t.sees("b", "pendingDraw.reveal: index=1 visibleCard=-");
    assert_eq!(t.counts(), [1, 1]);
    t.settle();
    assert_eq!(t.hand("a"), "g1 b7");
}

#[test]
fn others_see_the_back_of_a_flip_card() {
    let mut t = flip_table();
    t.sees("a", "players.0: oppositeHand=- cardCount=6");
    for who in ["b", "watcher", ""] {
        t.sees(who, "players.0.oppositeHand.0: color=pink value=3 side=dark");
    }
    let next = text_of(at(&t.view("b"), "drawPileBack.trackingId"));
    t.shows("drawPileBack: color=orange value=1 side=dark");
    t.ok("a draws");
    t.sees("a", "pendingDraw.reveal.visibleCard: color=yellow value=1 side=light");
    t.sees("b", "pendingDraw.reveal.visibleCard: color=orange value=1 side=dark");
    t.sees("watcher", "pendingDraw.reveal.visibleCard: color=orange value=1 side=dark");
    t.settle();
    t.sees("b", &format!("players.0.oppositeHand.6: trackingId={next}"));
}

#[test]
fn histories_keep_the_newest_entries() {
    let mut t = lobby(2, "");
    for _ in 0..25 {
        t.ok("b leaves; b returns");
    }
    let view = t.view("b");
    assert_eq!(items(at(&view, "actionLog")).len(), LOG_LIMIT);
    assert!(items(at(&view, "presentationEvents")).len() <= EVENT_LIMIT);
}

#[test]
fn an_event_has_its_times_and_reaches_everybody_alike() {
    let mut t = table("r7 g4 | y1", "");
    t.ok("a plays r7");
    let event = t.event("cardPlayed");
    expect(&event, "actorId=a cardValue=7 color=red level=1");
    assert_eq!(at(&event, "id"), at(&event, "seq"));
    assert!(at(&event, "resolvesAt").as_num() > at(&event, "startsAt").as_num());
    let events = |view: Value| at(&view, "presentationEvents").clone();
    assert_eq!(events(t.view("a")), events(t.view("b")));
}
