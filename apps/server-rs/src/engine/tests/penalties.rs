//! Draw cards, challenges and stacking.

use super::*;

/// `a` calls One in time.
fn call(t: &mut Table, id: &str) {
    t.open_window();
    t.ok(&format!("{id} calls"));
    t.wait(100);
    assert!(t.player(id).called_one);
}

#[test]
fn a_challenge_punishes_a_bluff() {
    let mut t = table("wild4 r9 | g1", "");
    t.ok("a plays wild4 blue");
    assert!(t.challenge.as_ref().unwrap().guilty);
    call(&mut t, "a");
    t.no("a challenges", "not_challenger");
    t.ok("b challenges");
    t.settle();
    assert_eq!((t.counts(), t.turn().as_str(), t.window().as_str()), (vec![5, 1], "b", "-"));
    assert!(!t.player("a").called_one);
}

#[test]
fn a_challenge_costs_six_cards_without_a_bluff() {
    let mut t = table("wild4 g2 | y7", "");
    t.ok("a plays wild4 green");
    call(&mut t, "a");
    t.ok("b challenges");
    t.settle();
    assert_eq!((t.counts(), t.turn().as_str(), t.window().as_str()), (vec![1, 7], "a", "-"));
    assert!(t.player("a").called_one);
}

#[test]
fn a_missed_window_stays_closed_after_a_challenge() {
    let mut t = table("wild4 g2 | y7", "");
    t.ok("a plays wild4 green");
    t.miss_window();
    t.ok("b challenges");
    t.settle();
    assert_eq!((t.counts()[0], t.window().as_str()), (1, "-"));
    assert!(!t.player("a").called_one);
}

#[test]
fn an_unanswered_challenge_counts_as_declined() {
    let mut t = table("wild4 r9 | g8", "");
    t.ok("a plays wild4 blue");
    t.turn_deadline = Some(t.now);
    t.wait(0);
    assert!(t.challenge.is_some(), "the One window comes first");
    t.miss_window();
    t.settle();
    assert!(t.challenge.is_none());
    assert_eq!((t.counts(), t.turn().as_str()), (vec![1, 5], "a"));
}

#[test]
fn without_challenges_the_four_cards_are_drawn_at_once() {
    let mut t = table("wild4 r9 | b8", "-challenge");
    t.ok("a plays wild4 green");
    assert!(t.challenge.is_none());
    t.settle();
    assert_eq!((t.counts(), t.turn().as_str()), (vec![1, 5], "a"));
}

/// A bluff is judged by the declared color, not by a card below the Wild.
#[test]
fn a_bluff_is_judged_by_the_active_color() {
    for (hand, rules, guilty) in
        [("wild4 r9 g2", "", false), ("wild4 b1 g2", "", true), ("wild4 r9 g2", "stacking", false)]
    {
        let mut t = table(&format!("{hand} | wild4 b1 | g8"), rules);
        t.put_on_top("wild");
        t.active_color = Some(Color::Blue);
        t.ok("a plays wild4 green");
        assert_eq!(t.challenge.as_ref().unwrap().guilty, guilty, "{hand}");
    }
}

/// Neither the snapshots nor the deltas may contain it.
#[test]
fn nobody_is_told_whether_it_was_a_bluff() {
    for rules in ["", "stacking", "deflect"] {
        let mut t = table("wild4 r9 g1 | g2 g3 | g4 g5", rules);
        t.ok("a plays wild4 blue");
        for who in ["b", "a", ""] {
            t.sees(who, "pendingChallenge: offenderId=a challengerId=b declaredColor=blue drawCount=4 guilty=-");
            t.sees(who, "phase: guilty=-");
            assert_eq!(at(&t.view(who), "pendingStack.guilty"), &Value::Undefined);
        }
        t.ok("b challenges");
        t.shows("pendingDraw: playerId=a reason=challenge totalCount=4");
    }
}

#[test]
fn a_batch_of_wild_fours_is_one_penalty() {
    let mut t = table("wild4 wild4 r9 b1 | g1 | g2", "batch");
    t.ok("a batches wild4 wild4 blue");
    t.step();
    t.shows("pendingChallenge: offenderId=a challengerId=b drawCount=8");
    t.ok("b challenges");
    t.settle();
    assert_eq!((t.counts(), t.turn().as_str()), (vec![10, 1, 1], "b"));
}

// ----- Stacking -----

#[test]
fn a_stack_grows_until_somebody_cannot_answer() {
    let mut t = table("rdraw2 b1 g2 | bdraw2 y7 | g8", "stacking");
    t.ok("a plays rdraw2");
    t.shows("pendingStack: kind=draw2 targetPlayerId=b totalDraw=2");
    t.no("b plays y7", "invalid_card");
    t.ok("b plays bdraw2");
    t.shows("pendingStack: targetPlayerId=c totalDraw=4");
    // The One call of `b` holds up the draw.
    call(&mut t, "b");
    t.settle();
    assert!(t.stack.is_none());
    assert_eq!((t.counts(), t.turn().as_str()), (vec![2, 1, 5], "a"));
}

#[test]
fn a_target_without_an_answer_draws_at_once_and_others_may_choose_to() {
    let mut t = table("rdraw2 b1 g2 | y7 | g8", "stacking");
    t.ok("a plays rdraw2");
    t.settle();
    assert_eq!((t.counts(), t.turn().as_str()), (vec![2, 3, 1], "c"));

    let mut t = table("rdraw2 b1 g2 | bdraw2 y7 | g8", "stacking");
    t.ok("a plays rdraw2; b draws");
    t.settle();
    assert!(t.stack.is_none());
    assert_eq!((t.counts(), t.turn().as_str()), (vec![2, 4, 1], "c"));
}

#[test]
fn the_first_wild_four_of_a_stack_can_be_challenged_or_answered() {
    let mut t = table("wild4 r9 b1 | wild4 b1 y2 | wild4 g8", "stacking");
    t.ok("a plays wild4 blue");
    t.shows("pendingStack: kind=wild4 targetPlayerId=b totalDraw=4 challengeable=true offenderId=a declaredColor=blue");
    t.shows("pendingChallenge: offenderId=a challengerId=b");
    t.ok("b plays wild4 green");
    assert!(t.challenge.is_none());
    t.shows("pendingStack: targetPlayerId=c totalDraw=8 challengeable=false offenderId=-");
    t.no("c challenges", "There is no Wild Draw Four");

    let mut t = table("wild4 r9 b1 | b1 | g8", "stacking");
    t.ok("a plays wild4 blue; b challenges");
    t.settle();
    assert!(t.challenge.is_none() && t.stack.is_none());
    assert_eq!((t.counts(), t.turn().as_str()), (vec![6, 1, 1], "b"));
}

#[test]
fn a_jump_in_starts_the_stack_again() {
    let mut t = table("rdraw2 bdraw2 r9 | bdraw2 ydraw2 b1 | gdraw2", "stacking jump");
    t.ok("a plays rdraw2; b plays bdraw2");
    t.shows("pendingStack: targetPlayerId=c totalDraw=4");
    t.ok("a plays bdraw2");
    t.shows("pendingStack: kind=draw2 targetPlayerId=b totalDraw=2");

    let mut t = table("wild4 wild4 r9 b1 | wild4 wild4 b1 | wild4 g8", "stacking jump");
    t.ok("a plays wild4 blue; b plays wild4 green");
    t.shows("pendingStack: targetPlayerId=c totalDraw=8 challengeable=false");
    t.ok("a plays wild4 red");
    assert!(t.challenge.is_none() && t.stack.unwrap().challenge.is_none());
    t.shows("pendingStack: targetPlayerId=b totalDraw=4");
}

#[test]
fn batches_multiply_a_stack() {
    let mut t = table("rdraw2 bdraw2 r1 g3 | ydraw2 gdraw2 b1 b2 | g8", "stacking batch");
    t.ok("a batches rdraw2 bdraw2");
    t.step();
    t.shows("pendingStack: targetPlayerId=b totalDraw=4");
    t.ok("b batches ydraw2 gdraw2");
    t.step();
    t.shows("pendingDraw: playerId=c totalCount=8");

    let mut t = table("wild4 r9 b1 | wild4 wild4 g1 g2 | wild4 y8", "stacking batch");
    t.ok("a plays wild4 blue");
    t.shows("pendingStack: targetPlayerId=b totalDraw=4 challengeable=true");
    t.ok("b batches wild4 wild4 green");
    t.step();
    assert!(t.challenge.is_none());
    t.shows("pendingStack: targetPlayerId=c totalDraw=12 challengeable=false");
    t.no("c challenges", "There is no Wild Draw Four");
}

// ----- Penalties around a player who has won -----

#[test]
fn the_win_stays_when_the_target_is_kicked() {
    for rules in ["stacking -call", "deflect -call"] {
        let mut t = table("rdraw2 | bdraw2 rskip g5 | g1 g2", rules);
        t.ok("a plays rdraw2");
        t.shows("pendingStack: targetPlayerId=b roundWinnerId=a");
        t.ok("a kicks b");
        assert_eq!((t.phase, t.winner().as_str()), (Phase::RoundEnd, "a"), "{rules}");
    }
    let mut t = table("wild4 | g1 g2 | g3 g4", "-call");
    t.ok("a plays wild4 blue");
    t.shows("pendingDraw: playerId=b");
    t.settle();
    assert_eq!((t.phase, t.winner().as_str()), (Phase::RoundEnd, "a"));
}

#[test]
fn a_stack_stops_before_the_winner() {
    let mut two = table("rdraw2 | bdraw2 g1 g2", "stacking deflect -call");
    two.ok("a plays rdraw2");
    two.shows("pendingDraw: playerId=b totalCount=2");
    two.settle();
    assert_eq!((two.phase, two.winner().as_str(), two.counts()), (Phase::RoundEnd, "a", vec![0, 5]));

    const HANDS: &str = "rdraw2 | bdraw2 g1 g2 | gdraw2 ydraw2 breverse g3 g4";
    let mut t = table(HANDS, "stacking deflect batch -call");
    t.ok("a plays rdraw2; b plays bdraw2");
    t.shows("pendingStack: targetPlayerId=c totalDraw=4 roundWinnerId=a");
    t.no("c plays gdraw2", "invalid_card");
    t.no("c batches gdraw2 ydraw2", "invalid_card");
    t.ok("c draws");
    t.settle();
    assert_eq!((t.winner().as_str(), t.counts()), ("a", vec![0, 2, 9]));

    // Sending it back moves it away from the winner.
    let mut back = table(HANDS, "stacking deflect -call");
    back.ok("a plays rdraw2; b plays bdraw2; c plays breverse");
    back.settle();
    assert_eq!((back.winner().as_str(), back.counts()), ("a", vec![0, 6, 4]));

    let mut jump = table("rdraw2 | bdraw2 g1 g2 | rdraw2 g3 g4", "stacking jump -call");
    jump.ok("a plays rdraw2");
    jump.no("c plays rdraw2", "not_your_turn");
    jump.shows("pendingStack: targetPlayerId=b totalDraw=2 roundWinnerId=a");
}

#[test]
fn in_last_stand_a_stack_passes_the_finished_player() {
    let mut t = table("rdraw2 | bdraw2 g1 g2 | gdraw2 g3 g4", "stacking target=lastStand");
    t.ok("a plays rdraw2; b plays bdraw2; c plays gdraw2");
    t.shows("pendingDraw: playerId=b totalCount=6");
}

/// One hand after the other, with the One window and both kinds of penalty.
#[test]
fn a_whole_sequence_leaves_nothing_behind() {
    let mut t = table("r1 g1 | rdraw2 wild4 b4 | g8 b8 y8", "");
    t.pile("r7 b9 b2 b1 y6 y5 y4 y3 y2 y1");
    t.ok("a plays r1");
    assert_eq!((t.turn().as_str(), t.window().as_str()), ("b", "a"));
    t.open_window();
    t.ok("b catches a");
    t.settle();
    assert_eq!((t.hand("a").as_str(), t.window().as_str()), ("g1 r7 b9", "-"));
    t.ok("b plays rdraw2");
    t.settle();
    assert_eq!((t.counts()[2], t.turn().as_str(), t.window().as_str()), (5, "a", "-"));
    t.ok("a plays r7; b plays wild4 blue");
    assert!(!t.challenge.as_ref().unwrap().guilty);
    assert_eq!(t.window(), "b");
    t.no("c challenges", "One window");
    call(&mut t, "b");
    t.ok("c challenges");
    t.settle();
    assert!(t.challenge.is_none() && t.player("b").called_one);
    assert_eq!((t.counts()[2], t.turn().as_str(), t.window().as_str()), (11, "a", "-"));
}
