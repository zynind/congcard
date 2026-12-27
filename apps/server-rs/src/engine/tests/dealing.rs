use super::*;

fn ready_table(players: usize, rules: &str) -> Table {
    let mut t = lobby(players, rules);
    for id in &IDS[1..players] {
        t.ok(&format!("{id} readies"));
    }
    t
}

fn all_cards(t: &Table) -> usize {
    let shown = t.draw.as_ref().is_some_and(|draw| draw.reveal.is_some());
    t.draw_pile.len() + t.discard.len() + t.counts().iter().sum::<usize>() + usize::from(shown)
}

#[test]
fn a_round_is_dealt_by_itself_and_hidden_until_it_starts() {
    let mut t = ready_table(3, "");
    t.ok("a starts");
    t.shows("roundDeal: stage=auto event.kind=deal cardsPerPlayer=7 readyPlayerCount=0 totalPlayerCount=3");
    let Some(DealEvent { kind: DealKind::Cards { targets, interval, .. }, .. }) = &t.deal.as_ref().unwrap().event
    else {
        panic!("cards are on their way");
    };
    assert!((2_500..=6_000).contains(&((targets.len() as i64 - 1) * interval)));
    assert_eq!(t.draw_pile_count(), 108);
    t.step();
    assert_eq!(t.counts(), [1, 0, 0]);
    t.sees("a", "self: hand=");
    t.no("a plays r1", "not currently playing");
    t.deal_out();
    assert!(t.counts().iter().all(|count| *count >= 7) && t.discard.len() == 1);
    assert_eq!(all_cards(&t), 108);
    assert_ne!(text_of(at(&t.view("a"), "self.hand")), "");
}

#[test]
fn the_number_of_boxes_follows_the_table() {
    let mut t = ready_table(5, "max=6");
    assert_eq!(t.settings.deck_boxes, 2);
    t.no("a sets boxes=1", "room minimum");
    t.ok("a starts");
    t.deal_out();
    assert_eq!(all_cards(&t), 216);

    let mut chaos = ready_table(2, "mode=chaos");
    assert_eq!(chaos.settings.deck_boxes, 2);
    chaos.no("a sets boxes=1", "room minimum");
    chaos.ok("a starts");
    chaos.deal_out();
    assert!(chaos.counts().iter().all(|count| *count >= 10));
}

#[test]
fn a_deck_of_special_cards_still_opens() {
    let mut t = ready_table(2, "mode=chaos specials=100");
    t.ok("a starts");
    t.deal_out();
    assert_eq!((t.phase, t.discard.len(), t.counts()), (Phase::Playing, 1, vec![10, 10]));
    assert!(t.active_color.is_some());
}

#[test]
fn the_opening_card_has_its_effect() {
    let open = |players: usize, card: &str, rules: &str| {
        let mut t = ready_table(players, rules);
        t.ok("a starts");
        // The opening card is the last one with a color that is left in the pile.
        t.draw_pile = cards(card);
        t.deal_out();
        t.pile(&"y9 ".repeat(9));
        t
    };
    assert_eq!(open(3, "r3", "").turn(), "a");
    assert_eq!(open(3, "rskip", "").turn(), "b");
    let mut reverse = open(3, "rreverse", "");
    assert_eq!((reverse.turn().as_str(), reverse.clockwise), ("a", false));
    assert_eq!(open(2, "rreverse", "").turn(), "b");
    let mut draw = open(3, "rdraw2", "");
    draw.shows("pendingDraw: playerId=a reason=opening totalCount=2");
    draw.settle();
    assert_eq!((draw.counts(), draw.turn().as_str()), (vec![9, 7, 7], "b"));
    let mut flip = open(3, "rflip/oflip", "mode=flip");
    flip.shows("pendingFlip: toSide=dark opening=true");
    flip.settle();
    assert_eq!((flip.flip_side, flip.turn().as_str()), (Some(Side::Dark), "a"));
}

#[test]
fn the_loser_deals_and_the_winner_starts() {
    let mut t = ready_table(3, "target=lastStand");
    t.ok("a starts");
    t.shows("roundDeal: dealerPlayerId=a firstPlayerId=a stage=shuffleChoice readyPlayerCount=0 totalPlayerCount=3");

    let mut next = lobby(3, "target=lastStand");
    next.phase = Phase::RoundEnd;
    let place = |id, rank, is_loser| Placement { player: Id::new(id), rank, finished: START, is_loser };
    next.placements = vec![place("b", 1, false), place("a", 2, false), place("c", 3, true)];
    next.ok("a starts");
    next.shows("roundDeal: dealerPlayerId=c firstPlayerId=b");
}

#[test]
fn a_dealer_can_shuffle_deal_by_hand_and_let_it_finish() {
    let mut t = ready_table(3, "target=lastStand");
    t.ok("a starts");
    t.no("b begins", "assigned dealer");
    t.ok("a shuffles");
    t.shows("roundDeal: event.kind=shuffle event.playerId=a");
    t.no("a begins", "cannot begin");
    t.step();
    t.ok("a begins");
    t.no("a shuffles", "shuffle_unavailable");
    t.ok("a deals c");
    assert!(t.lasts("roundDeal.event") <= 400.0);
    t.no("a deals c", "current card");
    t.step();
    t.ok("a deals a");
    t.step();
    assert_eq!(t.counts(), [1, 0, 1]);
    t.no("b deals", "assigned dealer");
    for _ in 0..6 {
        t.ok("a deals c");
        t.step();
    }
    t.no("a deals c", "enough cards");
    t.ok("a deals");
    t.deal_out();
    assert!(t.phase == Phase::Playing && t.counts().iter().all(|count| *count >= 7));
}

#[test]
fn somebody_else_deals_when_the_dealer_is_away() {
    let mut t = ready_table(3, "target=lastStand");
    t.ok("a starts; a leaves");
    t.shows("roundDeal: dealerPlayerId=b");
    let wake = t.next_wake().unwrap();
    assert_eq!(wake, t.now + deal::INACTIVITY_MS);
    t.step();
    t.shows("roundDeal: stage=auto event.kind=deal");
}

#[test]
fn a_player_who_reconnects_while_dealing_gets_their_cards() {
    let mut t = ready_table(3, "");
    t.ok("a starts");
    t.step();
    t.resume("b", "b2");
    t.deal_out();
    assert!(t.player("b2").hand.len() >= 7);
}
