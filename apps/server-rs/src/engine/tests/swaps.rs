//! 0-7: a seven swaps two hands and a zero passes every hand on.

use super::*;

const CHOICE: i64 = 8_000;
const MOVE: i64 = 1_400;

fn swap_table(hands: &str, rules: &str) -> Table {
    table(hands, &format!("mode=zeroSeven {rules}"))
}

#[test]
fn a_seven_swaps_two_whole_hands() {
    let mut t = swap_table("r7 g1 g2 g3 | b1 b2 | y1 y2 y3 y4 y6", "");
    t.ok("a plays r7");
    t.shows("pendingHandSwap: kind=swap phase=chooseTarget actorId=a eligibleTargetIds=b,c targetId=-");
    let deadline = Some(t.now + CHOICE);
    assert_eq!((t.turn().as_str(), t.turn_deadline, t.next_wake()), ("a", deadline, deadline));

    t.wait(1_000);
    t.ok("a swaps c");
    t.shows("pendingHandSwap: phase=moving targetId=c eligibleTargetIds=-");
    assert_eq!((t.turn_deadline, t.next_wake()), (None, Some(t.now + MOVE)));
    expect(&t.event("handSwap"), "actorId=a targetIds=c");
    let events = t.events.last_seq();
    assert!(!t.wait(MOVE - 1));
    assert_eq!(t.hand("a"), "g1 g2 g3");
    assert!(t.wait(1));
    assert_eq!([t.hand("a"), t.hand("b"), t.hand("c")], ["y1 y2 y3 y4 y6", "b1 b2", "g1 g2 g3"]);
    t.shows("players: 0.cardCount=5 1.cardCount=2 2.cardCount=3");
    assert!(t.swap.is_none() && t.has_logged("Ava swapped hands with Cy."));
    assert_eq!((t.turn().as_str(), t.turn_deadline), ("b", Some(t.now + 30_000)));
    assert_eq!(t.events.last_seq(), events);
}

#[test]
fn a_single_opponent_is_not_a_choice() {
    let mut t = swap_table("r7 g1 g2 g3 | b1 b2", "");
    t.ok("a plays r7");
    t.shows("pendingHandSwap: phase=moving targetId=b");
    t.step();
    assert_eq!([t.hand("a"), t.hand("b"), t.turn()], ["b1 b2", "g1 g2 g3", "b"]);
}

#[test]
fn only_the_player_of_the_seven_chooses() {
    let mut t = swap_table("r7 g1 g2 | r1 b1 | y1 y2", "jump");
    t.no("a swaps b", "no_hand_swap_choice");
    t.ok("a plays r7");
    t.no("b swaps c", "not_hand_swap_chooser");
    t.no("a swaps a", "invalid_hand_swap_target");
    t.no("a swaps nobody", "invalid_hand_swap_target");
    t.no("b plays r1", "hand_swap_pending");
    t.no("a draws", "hand_swap_pending");
    t.ok("a swaps b");
    t.no("a swaps c", "no_hand_swap_choice");
    t.no("b plays r1", "hand_swap_pending");
}

#[test]
fn an_undecided_seven_takes_the_next_player() {
    for (clockwise, next) in [(true, "b"), (false, "d")] {
        let mut t = swap_table("r7 g1 g2 | b1 b2 | y1 y2 | g3 g4", "");
        t.clockwise = clockwise;
        t.ok("a plays r7");
        assert!(!t.wait(CHOICE - 1));
        assert!(t.wait(1));
        t.shows(&format!("pendingHandSwap: phase=moving targetId={next}"));
    }
}

#[test]
fn a_choice_waits_for_a_player_who_comes_back_in_time() {
    let mut t = swap_table("r7 g1 g2 | b1 b2 | y1 y2", "");
    t.ok("a plays r7");
    let deadline = t.swap.as_ref().unwrap().resolves;
    t.ok("a drops");
    assert!(!t.wait(3_000));
    t.ok("a reconnects");
    assert_eq!(t.swap.as_ref().unwrap().resolves, deadline);
    t.ok("a swaps c");
    t.shows("pendingHandSwap: phase=moving targetId=c");
}

#[test]
fn an_absent_player_swaps_at_the_deadline() {
    for absent in ["none", "draw", "autoplay"] {
        for leave in ["a leaves", "a drops"] {
            let mut t = swap_table("r7 g1 g2 | b1 b2 | y1 y2", &format!("absent={absent}"));
            t.ok("a plays r7");
            t.ok(leave);
            assert_eq!(t.next_wake(), Some(t.now + CHOICE));
            t.step();
            t.shows("pendingHandSwap: phase=moving targetId=b");
            t.step();
            assert_eq!((t.hand("a").as_str(), t.turn().as_str()), ("b1 b2", "b"));
        }
    }
}

#[test]
fn autoplay_chooses_at_once() {
    let mut t = swap_table("r7 g1 g2 | b1 b2 | y1 y2", "absent=autoplay");
    t.ok("a leaves");
    t.wait(0);
    t.wait(1_400);
    assert_eq!(t.pile_top(), "r7");
    t.shows("pendingHandSwap: phase=moving targetId=b");
}

#[test]
fn a_pause_gives_the_full_time_again() {
    let mut t = swap_table("r7 g1 g2 | b1 b2 | y1 y2", "");
    t.ok("a plays r7; b leaves; c leaves");
    assert!(t.paused);
    assert_eq!(t.next_wake(), None);
    assert!(!t.wait(60_000));
    t.shows("pendingHandSwap: phase=chooseTarget");
    t.ok("c returns");
    let deadline = Some(t.now + CHOICE);
    assert_eq!((t.turn().as_str(), t.turn_deadline, t.next_wake()), ("a", deadline, deadline));
    t.ok("a swaps b");
    t.step();
    assert_eq!(t.hand("a"), "b1 b2");
}

#[test]
fn a_zero_passes_every_hand_on() {
    for (clockwise, hands, next) in [(true, ["y1", "g1", "b1"], "b"), (false, ["b1", "y1", "g1"], "c")] {
        let mut t = swap_table("r0 g1 g2 | b1 b2 b3 | y1 y2 y3 y4", "-call");
        t.clockwise = clockwise;
        t.ok("a plays r0");
        t.shows("pendingHandSwap: kind=rotate phase=moving actorId=a");
        assert_eq!((t.lasts("pendingHandSwap"), t.turn_deadline), (MOVE as f64, None));
        expect(&t.event("handRotate"), "actorId=a targetIds=a,b,c");
        t.step();
        let first: Vec<String> = t.players.iter().map(|player| name(&player.hand[0])).collect();
        assert_eq!((first, t.turn().as_str()), (hands.map(String::from).to_vec(), next));
        assert!(t.turn_deadline.is_some() && t.has_logged("Every hand moved one seat."));
    }
    let mut two = swap_table("r0 g1 g2 | b1 b2 b3", "");
    two.ok("a plays r0");
    two.step();
    assert_eq!([two.hand("a"), two.hand("b"), two.turn()], ["b1 b2 b3", "g1 g2", "b"]);
}

#[test]
fn a_last_seven_or_zero_wins() {
    for card in ["r7", "r0"] {
        let mut t = swap_table(&format!("{card} | b1 b2 | y1 y2 y3"), "");
        t.ok(&format!("a plays {card}"));
        assert!(t.swap.is_none());
        assert_eq!((t.phase, t.winner().as_str(), t.hand("b").as_str()), (Phase::RoundEnd, "a", "b1 b2"));

        let mut other = table(&format!("{card} g1 g2 | b1 b2 | y1 y2 y3"), "");
        other.ok(&format!("a plays {card}"));
        assert!(other.swap.is_none(), "only in 0-7");
        assert_eq!(other.turn(), "b");
    }
}

#[test]
fn a_batch_moves_the_hands_once() {
    let mut sevens = swap_table("r7 b7 g7 g1 g2 | b1 | y1 y2 y3", "batch");
    sevens.ok("a batches r7 b7 g7");
    sevens.step();
    sevens.shows("pendingHandSwap: phase=chooseTarget");
    sevens.ok("a swaps c");
    sevens.step();
    assert!(sevens.swap.is_none());
    assert_eq!((sevens.hand("a").as_str(), sevens.turn().as_str()), ("y1 y2 y3", "b"));

    let mut zeros = swap_table("r0 b0 g1 g2 | b1 b2 b3 | y1 y2 y3 y4", "batch");
    zeros.ok("a batches r0 b0");
    zeros.step();
    zeros.shows("pendingHandSwap: kind=rotate");
    zeros.step();
    assert_eq!((zeros.counts(), zeros.swap.is_none()), (vec![4, 2, 3], true));

    let mut last = swap_table("r7 b7 | b1 b2 b3", "batch");
    last.ok("a batches r7 b7");
    last.step();
    assert_eq!((last.phase, last.winner().as_str()), (Phase::RoundEnd, "a"));
}

#[test]
fn one_is_called_after_the_hands_have_moved() {
    let mut t = swap_table("r7 g1 | b1 | y1 y2 y3", "");
    t.ok("a plays r7");
    assert_eq!(t.window(), "-");
    t.ok("a swaps b");
    assert_eq!(t.window(), "-");
    t.step();
    assert_eq!((t.window().as_str(), t.player("a").called_one), ("a", false));
    t.open_window();
    t.ok("a calls");
    t.wait(250);
    assert!(t.player("a").called_one);
}

#[test]
fn a_player_who_is_given_one_card_cannot_be_caught() {
    let mut t = swap_table("r7 g1 | b1 b2 b3 b4 | y1 y2 y3", "");
    t.ok("a plays r7; a swaps b");
    t.step();
    assert_eq!((t.window().as_str(), t.hand("b").as_str(), t.player("b").called_one), ("-", "g1", true));
    t.no("c catches b", "catch_failed");

    for (rules, called, window) in [("", [false, true, true], "a"), ("-call", [false; 3], "-")] {
        let mut t = swap_table("r0 g1 | b1 | y1", rules);
        t.ok("a plays r0");
        t.step();
        assert_eq!(t.players.iter().map(|player| player.called_one).collect::<Vec<_>>(), called);
        assert_eq!(t.window(), window);
    }
}

#[test]
fn a_swap_forgets_the_drawn_card() {
    let mut t = swap_table("r7 g1 g2 | r7 b1 b2 | y1 y2", "jump");
    t.put_on_top("r7");
    t.players[0].drawn = Some(t.players[0].hand[0].id);
    t.ok("b plays r7; b swaps a");
    t.step();
    assert!(t.players.iter().all(|player| player.drawn.is_none()));
    assert_eq!((t.hand("b").as_str(), t.turn().as_str()), ("r7 g1 g2", "c"));
}

#[test]
fn a_swap_survives_new_sessions() {
    let mut t = swap_table("r7 g1 g2 | b1 b2 | y1 y2 y3", "");
    t.ok("a plays r7");
    t.resume("a", "a2");
    t.shows("pendingHandSwap: actorId=a2");
    t.resume("b", "b2");
    t.sees("c", "pendingHandSwap: eligibleTargetIds=b2,c");
    t.ok("a2 swaps b2");
    t.resume("b2", "b3");
    t.shows("pendingHandSwap: targetId=b3");
    t.step();
    assert_eq!([t.hand("a2"), t.hand("b3")], ["b1 b2", "g1 g2"]);
}

#[test]
fn a_kick_can_end_a_swap() {
    for choose in [false, true] {
        let mut t = swap_table("g1 g2 | r7 b1 b2 | y1 y2 y3 | g3 g4 b3 b4", "");
        t.current_seat = 1;
        t.ok("b plays r7");
        if choose {
            t.ok("b swaps d");
        }
        t.ok("a kicks b");
        assert!(t.swap.is_none());
        assert_eq!((t.turn().as_str(), t.turn_deadline), ("c", Some(t.now + 30_000)));
        assert_eq!(t.player("d").hand.len(), 4);
    }

    let mut target = swap_table("r7 g1 | b1 b2 | y1 y2 y3", "");
    target.ok("a plays r7; a swaps b; a kicks b");
    assert!(target.swap.is_none());
    assert_eq!([target.hand("a"), target.window(), target.turn()], ["g1", "a", "c"]);
    assert_eq!(target.turn_deadline, Some(target.now + 30_000));

    let mut only = swap_table("r7 g1 g2 | b1 b2", "");
    only.ok("a plays r7; a kicks b");
    assert_eq!((only.phase, only.swap.is_none()), (Phase::RoundEnd, true));
}

#[test]
fn a_kicked_player_is_no_longer_a_choice() {
    let mut t = swap_table("r7 g1 g2 | b1 b2 | y1 y2 y3 | g3 g4 b3 b4", "");
    t.ok("a plays r7");
    let deadline = t.turn_deadline;
    t.ok("a kicks b");
    t.shows("pendingHandSwap: phase=chooseTarget eligibleTargetIds=c,d");
    assert_eq!(t.turn_deadline, deadline);
    t.ok("a kicks c");
    t.shows("pendingHandSwap: phase=moving targetId=d");
    t.step();
    assert_eq!(t.hand("a"), "g3 g4 b3 b4");

    let mut zero = swap_table("r0 g1 g2 | b1 b2 b3 | y1 y2 y3 y4", "");
    zero.ok("a plays r0; a kicks b");
    zero.step();
    assert_eq!([zero.hand("a"), zero.hand("c")], ["y1 y2 y3 y4", "g1 g2"]);
}

// ----- Last Stand -----

/// `b` has finished already.
fn with_finished_player(hands: &str) -> Table {
    let mut t = swap_table(hands, "target=lastStand");
    let id = Id::new("b");
    t.players[1].rank = 1;
    t.placements = vec![Placement { player: id, rank: 1, finished: START, is_loser: false }];
    t.round_winner = Some(id);
    t
}

#[test]
fn finished_players_keep_out_of_the_swaps() {
    let mut t = with_finished_player("r7 g1 g2 | | y1 y2 y3 | g3 g4 b3 b4");
    t.ok("a plays r7");
    t.shows("pendingHandSwap: eligibleTargetIds=c,d");
    t.no("a swaps b", "invalid_hand_swap_target");
    t.step();
    t.shows("pendingHandSwap: targetId=c");
    t.step();
    assert_eq!((t.counts(), t.turn().as_str()), (vec![3, 0, 2, 4], "c"));

    let mut zero = with_finished_player("r0 g1 g2 | | y1 y2 y3 | g3 g4 b3 b4");
    zero.ok("a plays r0");
    expect(&zero.event("handRotate"), "targetIds=a,c,d");
    zero.step();
    assert_eq!((zero.counts(), zero.phase), (vec![4, 0, 2, 3], Phase::Playing));

    let mut kick = with_finished_player("r7 g1 g2 | | y1 y2 y3");
    kick.ok("a plays r7; a kicks c");
    assert_eq!((kick.phase, kick.ranks(), kick.swap.is_none()), (Phase::RoundEnd, vec![2, 1], true));
}

#[test]
fn a_last_seven_takes_a_place_in_last_stand() {
    let mut t = swap_table("r7 | b1 b2 | y1 y2 y3", "target=lastStand");
    t.ok("a plays r7");
    assert_eq!((t.player("a").rank, t.phase, t.swap.is_none()), (1, Phase::Playing, true));
    assert!(t.turn_deadline.is_some());
}

#[test]
fn a_new_round_starts_without_a_swap() {
    let mut t = swap_table("r7 g1 g2 | b1 b2 | y1 y2", "");
    t.ok("a plays r7");
    t.phase = Phase::RoundEnd;
    t.ok("a starts");
    assert!(t.swap.is_none());
}
