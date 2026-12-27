use super::*;

/// The same table on the dark side, with an orange five on the pile.
fn dark_table(hands: &str, rules: &str) -> Table {
    let mut t = table(hands, &format!("mode=flip {rules}"));
    t.flip_side = Some(Side::Dark);
    t.active_color = Some(Color::Orange);
    t.discard = cards("o5");
    for card in t.players.iter_mut().flat_map(|player| &mut player.hand) {
        card.back = None;
    }
    t.add_backs();
    t.sync();
    t
}

#[test]
fn a_flip_turns_every_card() {
    let mut t = table("rflip/oflip b2/k2 | ydraw2/cdraw5 g1/p1 | g3/p3", "mode=flip");
    t.discard = cards("r5/o5");
    t.pile("g9/o9 y1/c1");
    t.ok("a plays rflip");
    t.shows("pendingFlip: playerId=a fromSide=light toSide=dark opening=-");
    t.no("b draws", "Flip transition");
    t.step();
    assert_eq!(t.flip_side, Some(Side::Dark));
    assert_eq!([t.hand("a"), t.hand("b"), t.hand("c")], ["k2", "cdraw5 p1", "p3"]);
    assert_eq!((names(&t.draw_pile).as_str(), t.turn().as_str()), ("c1 o9", "b"));
    t.shows("discardTop: color=orange value=flip side=dark");
    t.sees("b", "players.0.oppositeHand.0: color=blue value=2 side=light");
}

#[test]
fn every_flip_of_a_batch_turns_the_cards() {
    let mut t = table("rflip/oflip yflip/cflip g1/p1 | g2/p2", "mode=flip batch");
    t.ok("a batches rflip yflip");
    t.step();
    assert_eq!(t.flipping.as_ref().unwrap().times.len(), 2);
    t.shows("pendingFlip: toSide=light");
    t.step();
    assert_eq!((t.flip_side, t.hand("a").as_str()), (Some(Side::Light), "g1"));
}

#[test]
fn a_wild_three_can_be_challenged() {
    let mut t = table("wild3 r9 g1 | g2 | g3", "mode=flip");
    t.ok("a plays wild3 blue");
    t.shows("pendingChallenge: kind=wild3 drawCount=3");
    assert!(t.challenge.as_ref().unwrap().guilty);
}

#[test]
fn a_hunt_ends_with_the_declared_color() {
    let mut t = dark_table("wildColor o1 p1 | p5 p6 | p7", "");
    t.pile("p3 c2 k1");
    t.ok("a plays wildColor cyan");
    assert!(t.challenge.is_none());
    t.shows("pendingDraw: playerId=b reason=colorHunt mode=choice requiredMatches=1 targetColor=cyan matchesFound=0");
    t.no("c hunts auto", "");
    t.ok("b hunts auto");
    t.settle();
    assert_eq!((t.hand("b").as_str(), t.turn().as_str()), ("p5 p6 p3 c2", "c"));
}

#[test]
fn a_hunt_by_hand_keeps_its_deadline() {
    let mut t = dark_table("wildColor o1 p1 | p5 p6 | p7", "");
    t.pile("p3 c2 k1");
    t.ok("a plays wildColor cyan");
    let deadline = t.draw.as_ref().unwrap().deadline;
    t.ok("b hunts manual; b hunts");
    t.no("b hunts", "not ready");
    t.step();
    t.shows("pendingDraw: mode=manual drawnCount=1 matchesFound=0");
    assert!(deadline.is_some() && t.draw.as_ref().unwrap().deadline == deadline);
    t.ok("b hunts");
    t.settle();
    assert_eq!((t.counts()[1], t.turn().as_str()), (4, "c"));
}

#[test]
fn a_wild_is_no_match_in_a_hunt() {
    let mut t = dark_table("wildColor o1 p1 | p5 p6", "");
    t.pile("wild c2");
    t.ok("a plays wildColor cyan; b hunts auto");
    t.step();
    t.shows("pendingDraw: drawnCount=1 matchesFound=0");
    t.settle();
    assert_eq!(t.hand("b"), "p5 p6 wild c2");
}

#[test]
fn an_undecided_hunt_starts_by_itself() {
    let mut t = dark_table("wildColor o1 p1 | p5 p6 | p7", "");
    t.pile("p3 c2");
    t.ok("a plays wildColor cyan");
    t.step();
    t.shows("pendingDraw: mode=auto");
    t.settle();
    assert_eq!(t.counts()[1], 4);
}

#[test]
fn hunts_stack_with_the_newest_color() {
    let mut t = dark_table("wildColor wildColor o1 | wildColor c1 | wildColor p1", "batch stacking -call");
    t.ok("a batches wildColor wildColor cyan");
    t.step();
    t.shows("pendingStack: kind=wildColor totalDraw=2 targetColor=cyan targetPlayerId=b");
    t.ok("b plays wildColor purple");
    assert!(t.challenge.is_none());
    t.shows("pendingStack: totalDraw=3 targetColor=purple targetPlayerId=c");
}

#[test]
fn dark_wilds_count_more() {
    let mut t = table("r1 | wild wild3 wildColor odraw5", "mode=flip");
    t.ok("a plays r1");
    t.shows("roundScore: total=170 players.0.actionPoints=20 players.0.wildPoints=150 players.0.handValue=170");
}

#[test]
fn a_kick_during_a_flip_does_not_stop_the_table() {
    let mut last = table("g1 g2 | rflip g3", "mode=flip target=lastStand");
    last.current_seat = 1;
    last.ok("b plays rflip; a kicks b");
    assert_eq!((last.phase, last.paused), (Phase::RoundEnd, false));

    let mut three = table("g1 g2 | rflip g3 | g4 g5", "mode=flip -call");
    three.current_seat = 1;
    three.ok("b plays rflip; a kicks b");
    three.step();
    assert!(three.flipping.is_none() && three.next_wake().is_some());
    assert!(three.turn_deadline.unwrap() > three.now);
}
