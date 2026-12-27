use super::*;

#[test]
fn a_reverse_skips_with_two_players() {
    let mut t = table("rreverse b2 b3 | g1 g2", "");
    t.ok("a plays rreverse");
    assert_eq!(t.turn(), "a");
    assert!(!t.clockwise);
}

#[test]
fn cards_match_by_color_or_value() {
    let mut t = table("b5 g1 g2 | y1 bskip b2 | g7", "");
    t.no("a plays g1", "invalid_card");
    t.no("b plays bskip", "not_your_turn");
    t.no("a plays r9", "card_not_found");
    t.ok("a plays b5");
    t.shows("discardTop: color=blue value=5");
    t.no("b plays y1", "cannot be played");
    t.ok("b plays bskip");
    assert_eq!(t.turn(), "a");
}

#[test]
fn a_wild_needs_a_color_and_other_cards_ignore_one() {
    let mut t = table("wild g1 g2 | b1 b2 b3 | y1 y2", "");
    t.no("a plays wild", "color_required");
    t.ok("a plays wild blue");
    t.ok("b plays b1 green");
    assert_eq!(t.active_color, Some(Color::Blue));

    let mut drawn = table("g1 g2 | g3 g4", "");
    drawn.pile("r1");
    drawn.ok("a draws");
    drawn.settle();
    drawn.ok("a plays drawn blue");
    assert_eq!((drawn.pile_top().as_str(), drawn.active_color), ("r1", Some(Color::Red)));

    for play in ["a plays peek", "a plays peek blue"] {
        let mut chaos = table("peek g1 g2 | b1 b2", "mode=chaos");
        chaos.ok(play);
        assert_eq!(chaos.active_color, None);
    }
}

#[test]
fn drawing_commits_to_the_drawn_card() {
    let mut t = table("r1 g1 | g2 g3", "");
    t.pile("r2 b1");
    t.ok("a draws");
    t.settle();
    t.sees("a", &format!("self: drawnCardId={}", t.players[0].hand[2].id.text()));
    assert_eq!(t.turn(), "a");
    t.no("a draws", "already");
    t.no("a plays r1", "drew");
    t.no("b keeps", "not_your_turn");
    t.ok("a keeps");
    assert_eq!((t.turn().as_str(), t.players[0].drawn), ("b", None));
    t.no("b keeps", "");
}

#[test]
fn the_discards_are_shuffled_when_the_pile_is_empty() {
    let mut t = table("g9 | g8", "");
    t.draw_pile.clear();
    t.discard = cards("y3 b4 r5");
    t.ok("a draws");
    assert_eq!(names(&t.discard), "r5");
    assert!(t.has_logged("Discard pile was shuffled"));
}

#[test]
fn a_fresh_box_is_opened_when_every_card_is_in_a_hand() {
    let mut t = table("g9 | g8", "");
    t.draw_pile.clear();
    t.ok("a draws");
    t.settle();
    assert_eq!((t.counts(), t.draw_pile.len()), (vec![2, 1], 107));
    assert!(t.has_logged("A fresh deck of 108 cards"));
    assert!(t.draw_pile.iter().chain(&t.players[0].hand[1..]).all(|card| card.deck == 1));

    // One card comes from the discards, the other one from the new box.
    let mut penalty = table("rdraw2 b2 | g8", "");
    penalty.draw_pile.clear();
    penalty.ok("a plays rdraw2");
    penalty.settle();
    assert_eq!((penalty.counts(), penalty.turn().as_str()), (vec![1, 3], "a"));
}

#[test]
fn a_penalty_is_shown_card_by_card() {
    let mut t = table("rdraw2 b1 | g8", "");
    t.ok("a plays rdraw2");
    t.step();
    assert_eq!(t.draw.as_ref().unwrap().revealed.len(), 1);
    assert!(t.draw.as_ref().unwrap().reveal.as_ref().unwrap().starts - t.now <= 150);
    t.step();
    t.sees("b", "pendingDraw.revealedCards.1: color=yellow value=9");
    t.sees("a", "pendingDraw: drawnCount=2 revealedCards=-");
    assert!(t.draw.as_ref().unwrap().settles.unwrap() - t.now >= 650);
    t.step();
    assert!(t.draw.is_none());
}

#[test]
fn a_slow_player_draws_a_card_and_loses_the_turn() {
    let mut t = table("g1 g2 | g3 g4", "");
    assert_eq!(t.next_wake(), t.turn_deadline);
    assert!(!t.wait(29_999));
    assert!(t.wait(1));
    t.shows("pendingDraw: playerId=a reason=timeout totalCount=1");
    t.settle();
    assert_eq!((t.counts(), t.turn().as_str()), (vec![3, 2], "b"));
    assert!(t.has_logged("Ava timed out and drew one card."));
}

#[test]
fn a_round_is_scored() {
    let mut t = table("r1 | gskip wild", "");
    t.ok("a plays r1");
    assert_eq!((t.phase, t.winner().as_str(), t.scores()), (Phase::RoundEnd, "a", vec![70, 0]));
    t.shows("roundScore: winnerId=a total=70 isGameEnd=false winnerTeam=-");
    t.shows("roundScore.players.0: playerId=b cardCount=2 handValue=70 numberPoints=0 actionPoints=20 wildPoints=50");
    t.shows("roundScore.players.1: -");
    assert_eq!(t.next_wake(), None);

    let mut last = table("r1 | wild", "target=500");
    last.players[0].score = 460;
    last.ok("a plays r1");
    assert_eq!((last.phase, last.scores()), (Phase::GameEnd, vec![510, 0]));
    last.shows("roundScore: isGameEnd=true");
    last.no("a starts", "game_finished");
}

#[test]
fn a_running_round_cannot_be_started_again() {
    let mut t = table("r1 | g1", "");
    t.no("a starts", "already in progress");
    t.no("b starts", "not_host");
}

#[test]
fn a_jump_in_takes_the_turn_with_the_same_card() {
    let mut t = table("r5 b1 g2 | y7 | r5 b9 b8", "jump");
    t.ok("a plays r5");
    assert_eq!(t.turn(), "b");
    t.ok("c plays r5");
    assert_eq!(t.turn(), "a");
    table("r5 b1 g2 | y7 | r5 b9 b8", "").no("c plays r5", "not_your_turn");
}

#[test]
fn a_refused_jump_in_leaves_the_turn_alone() {
    let mut window = table("r5 g1 | g3 g4 | r5 g5 g6", "jump");
    window.ok("a plays r5");
    window.no("c plays r5", "one_window_active");
    assert_eq!(window.turn(), "b");

    let mut wild = table("wild g1 g2 | g3 g4 | wild g5 g6", "jump -call");
    wild.ok("a plays wild green");
    wild.no("c plays wild", "color_required");
    wild.ok("c plays wild blue");
    assert_eq!(wild.turn(), "a");
}

#[test]
fn a_run_of_equal_cards_gets_louder_up_to_eight() {
    let mut t = table("r5 b1 | g2 y3", "-call");
    for _ in 0..500 {
        t.put_on_top("r5");
    }
    t.ok("a plays r5");
    expect(&t.event("cardPlayed"), "level=8");
}

// ----- Batches -----

#[test]
fn a_batch_lands_together() {
    let mut t = table("r5 b5 g9 | g1 | g2", "batch");
    t.ok("a batches r5 b5");
    t.shows("pendingBatchPlay: playerId=a cards.0.color=red cards.1.color=blue cards.2=-");
    assert_eq!(t.turn_deadline, None);
    t.no("a draws", "current batch");
    t.step();
    assert_eq!((t.pile_top().as_str(), t.active_color), ("b5", Some(Color::Blue)));
    assert_eq!((t.hand("a").as_str(), t.turn().as_str(), t.window().as_str()), ("g9", "b", "a"));
}

#[test]
fn a_batch_needs_equal_values_and_the_drawn_card() {
    let mut t = table("r5 g5 y5 b6 | g1", "batch");
    t.no("a batches r5 b6", "same value");
    t.no("a batches r5 r5", "card_not_found");
    t.players[0].drawn = Some(t.players[0].hand[0].id);
    t.no("a batches g5 y5", "just drew");
    t.ok("a batches r5 g5");
    assert_eq!(t.players[0].drawn, None);
    table("r5 g5 y1 | g1", "").no("a batches r5 g5", "disabled");
}

#[test]
fn skips_in_a_batch_pass_over_the_player_themselves() {
    let mut t = table("rskip yskip gskip bskip r1 | b1 | g2 | y3", "batch");
    t.ok("a batches rskip yskip gskip bskip");
    t.step();
    assert_eq!(t.turn(), "c");
}

#[test]
fn every_reverse_of_a_batch_counts() {
    let mut odd = table("rreverse yreverse breverse g1 | g2 | g3", "batch");
    odd.ok("a batches rreverse yreverse breverse");
    odd.step();
    assert_eq!((odd.clockwise, odd.turn().as_str()), (false, "c"));

    let mut even = table("rreverse yreverse g1 | g2 | g3", "batch");
    even.ok("a batches rreverse yreverse");
    even.step();
    assert_eq!((even.clockwise, even.turn().as_str()), (true, "b"));
}

// ----- Last Stand -----

const LAST: &str = "target=lastStand call";

#[test]
fn last_stand_goes_on_until_one_player_is_left() {
    let mut t = table("r1 | r2 | b7", LAST);
    t.ok("a plays r1");
    assert_eq!((t.phase, t.winner().as_str(), t.turn().as_str()), (Phase::Playing, "a", "b"));
    t.shows("lastStandPlacements: 0.playerId=a 0.rank=1 1=-");
    t.shows("players.0: finishedRank=1");
    t.ok("b plays r2");
    assert_eq!((t.phase, t.ranks(), t.scores()), (Phase::RoundEnd, vec![1, 2, 3], vec![0, 0, 0]));
    t.shows("lastStandPlacements: 0.isLoser=- 1.playerId=b 1.isLoser=- 2.playerId=c 2.isLoser=true");

    t.ok("a starts");
    assert_eq!((t.phase, t.ranks()), (Phase::Dealing, vec![0, 0, 0]));
    t.shows("lastStandPlacements: -");
}

#[test]
fn penalties_pass_over_finished_players() {
    let mut t = table("r1 | rdraw2 g8 | b7", LAST);
    t.ok("a plays r1; b plays rdraw2");
    t.settle();
    assert_eq!((t.counts(), t.turn().as_str()), (vec![0, 1, 3], "b"));
}

#[test]
fn a_last_wild_four_cannot_be_challenged() {
    let mut t = table("wild4 | y7 | b7", LAST);
    t.ok("a plays wild4 blue");
    assert!(t.challenge.is_none() && t.draw.is_some() && !t.paused);
    assert_eq!(t.player("a").rank, 0);
    t.settle();
    assert_eq!((t.player("a").rank, t.phase), (1, Phase::Playing));

    let mut two = table("wild3 | r7", "mode=flip stacking target=lastStand");
    two.ok("a plays wild3 yellow");
    assert!(two.challenge.is_none() && two.draw.is_some() && !two.paused);
    two.settle();
    assert_eq!((two.phase, two.ranks(), two.paused), (Phase::RoundEnd, vec![1, 2], false));
}

#[test]
fn a_stack_runs_on_behind_finished_players() {
    let mut t = table("rdraw2 | bdraw2 | g7", "target=lastStand stacking");
    t.ok("a plays rdraw2");
    assert_eq!(t.player("a").rank, 1);
    t.shows("pendingStack: targetPlayerId=b totalDraw=2");
    t.ok("b plays bdraw2");
    t.settle();
    assert_eq!((t.phase, t.ranks(), t.counts()), (Phase::RoundEnd, vec![1, 2, 3], vec![0, 0, 5]));
}

#[test]
fn a_jump_in_can_finish_a_hand() {
    let mut t = table("r5 b1 g2 | y7 | r5", "target=lastStand jump");
    t.ok("a plays r5; c plays r5");
    assert_eq!((t.player("c").rank, t.phase, t.winner().as_str()), (1, Phase::Playing, "c"));
}

/// The last card of `a` runs an effect. Afterwards the next player has a time limit and the table goes on.
#[track_caller]
fn goes_on_with(mut t: Table, next: &str) {
    t.settle();
    assert_eq!((t.player("a").rank, t.phase, t.turn().as_str()), (1, Phase::Playing, next));
    assert!(t.turn_deadline.is_some_and(|deadline| deadline > t.now));
    let cards = t.player(next).hand.len();
    t.step();
    t.settle();
    assert_eq!(t.player(next).hand.len(), cards + 1);
    assert_ne!(t.turn(), next);
}

#[test]
fn the_turn_goes_on_after_a_last_card_with_an_effect() {
    let last = |card: &str, rules: &str| {
        table(&format!("{card} | g1 g2 | b1 b2 | g3 g4"), &format!("target=lastStand time=15 {rules}"))
    };
    let mut draw = last("rdraw2", "");
    draw.ok("a plays rdraw2");
    goes_on_with(draw, "c");
    let mut wild = last("wild4", "");
    wild.ok("a plays wild4 blue");
    goes_on_with(wild, "c");
    let mut flip = last("rflip", "mode=flip");
    flip.ok("a plays rflip");
    goes_on_with(flip, "b");
    let mut chaos = last("peek", "mode=chaos");
    chaos.ok("a plays peek");
    goes_on_with(chaos, "b");
}
