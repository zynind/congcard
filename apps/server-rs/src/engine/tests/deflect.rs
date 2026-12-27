//! Passing a draw penalty on with a Skip or back with a Reverse.

use super::*;

fn deflect_table(hands: &str, rules: &str) -> Table {
    table(hands, &format!("deflect -call {rules}"))
}

#[test]
fn a_skip_passes_the_penalty_on() {
    let mut t = deflect_table("rdraw2 g1 g2 | rskip b1 b2 | y1 y2 | rskip g3 g4", "");
    t.ok("a plays rdraw2");
    t.shows("pendingStack: targetPlayerId=b totalDraw=2");
    assert!(t.turn() == "b" && t.turn_deadline.is_some());
    t.ok("b plays rskip");
    assert!(t.has_logged("Ben deflected 2 cards to Cy.") && t.clockwise);
    expect(&t.event("deflect"), "actorId=b targetIds=c amount=2");
    assert_eq!(t.event("skip"), Value::Undefined);
    // Cy has no answer, so the cards are drawn at once.
    t.shows("pendingDraw: playerId=c totalCount=2");
    t.settle();
    assert_eq!((t.counts(), t.turn().as_str()), (vec![2, 2, 4, 3], "d"));
}

#[test]
fn a_reverse_sends_it_back_and_it_can_be_passed_on_again() {
    let mut t = deflect_table("rdraw2 g1 g2 | rreverse b1 b2 | y1 y2", "");
    t.ok("a plays rdraw2; b plays rreverse");
    assert!(!t.clockwise && t.has_logged("Ben deflected 2 cards to Ava."));
    assert_eq!(t.event("reverse"), Value::Undefined);
    t.settle();
    assert_eq!((t.counts()[0], t.turn().as_str()), (4, "c"));

    let mut t = deflect_table("rdraw2 rskip g1 g2 | rreverse b1 b2 | y1 y2", "");
    t.ok("a plays rdraw2; b plays rreverse");
    t.shows("pendingStack: targetPlayerId=a totalDraw=2 challengeable=false");
    assert_eq!(t.turn(), "a");
    t.ok("a plays rskip");
    t.shows("pendingDraw: playerId=c totalCount=2");
}

#[test]
fn only_the_active_color_deflects_and_only_with_the_rule() {
    let mut t = deflect_table("rdraw2 g1 g2 | bskip rskip b1 | y1 y2", "");
    t.ok("a plays rdraw2");
    t.no("b plays bskip", "invalid_card");
    t.shows("pendingStack: targetPlayerId=b");

    let mut off = table("rdraw2 g1 g2 | rskip bdraw2 | y1 y2", "stacking -call");
    off.ok("a plays rdraw2");
    off.no("b plays rskip", "invalid_card");

    let mut none = deflect_table("rdraw2 g1 g2 | bdraw2 bskip | y1 y2", "");
    none.ok("a plays rdraw2");
    assert!(none.stack.is_none());
    none.shows("pendingDraw: playerId=b totalCount=2");
    none.settle();
    assert_eq!(none.turn(), "c");
}

#[test]
fn the_penalty_can_be_taken_by_choice_or_by_waiting() {
    const HANDS: &str = "rdraw2 g1 g2 | rskip b1 b2 | y1 y2";
    let mut chosen = deflect_table(HANDS, "");
    chosen.ok("a plays rdraw2; b draws");
    chosen.shows("pendingDraw: playerId=b totalCount=2");

    let mut expired = deflect_table(HANDS, "");
    expired.ok("a plays rdraw2");
    assert_eq!(expired.next_wake(), expired.turn_deadline);
    expired.step();
    expired.shows("pendingDraw: playerId=b totalCount=2");
}

#[test]
fn draw_cards_only_raise_the_penalty_with_stacking() {
    let mut t = deflect_table("rdraw2 g1 g2 | rskip rdraw2 bdraw2 | rdraw2 y1 y2", "jump batch");
    t.ok("a plays rdraw2");
    t.no("b plays rdraw2", "invalid_card");
    t.no("b batches rdraw2 bdraw2", "invalid_card");
    t.no("c plays rdraw2", "not_your_turn");
    t.shows("pendingStack: targetPlayerId=b totalDraw=2");

    let mut batch = deflect_table("rdraw2 bdraw2 g1 g2 | bskip b1 b2 | y1 y2", "batch");
    batch.ok("a batches rdraw2 bdraw2");
    batch.step();
    batch.shows("pendingStack: targetPlayerId=b totalDraw=4");
    batch.ok("b plays bskip");
    batch.shows("pendingDraw: playerId=c totalCount=4");

    let mut both = deflect_table("rdraw2 g1 g2 | rskip bskip b1 | bdraw2 y1 y2 | g3 g4", "stacking batch");
    both.ok("a plays rdraw2");
    both.no("b batches rskip bskip", "invalid_card");
    both.ok("b plays rskip");
    both.shows("pendingStack: targetPlayerId=c totalDraw=2");
    both.ok("c plays bdraw2");
    both.shows("pendingDraw: playerId=d totalCount=4");
}

#[test]
fn a_wild_four_can_be_challenged_deflected_or_taken() {
    let wild = || {
        let mut t = deflect_table("wild4 r1 g1 g2 | bskip g3 g4 | bskip y1 y2 | g6 g7", "");
        t.ok("a plays wild4 blue");
        t.shows("pendingChallenge: challengerId=b");
        t
    };
    let mut t = wild();
    t.ok("b challenges");
    assert!(t.stack.is_none());
    t.shows("pendingDraw: playerId=a totalCount=4");
    t.settle();
    assert_eq!(t.turn(), "b");

    let mut t = wild();
    t.ok("b plays bskip");
    assert!(t.challenge.is_none());
    t.shows("pendingStack: targetPlayerId=c totalDraw=4 challengeable=false offenderId=-");
    t.no("c challenges", "no_challenge");
    t.ok("c draws");
    t.settle();
    assert_eq!((t.counts()[2], t.turn().as_str()), (7, "d"));

    let mut t = wild();
    t.ok("b declines");
    t.shows("pendingDraw: playerId=b totalCount=4");
    t.settle();
    assert_eq!(t.turn(), "c");
}

#[test]
fn two_players_send_it_straight_back() {
    for (card, clockwise) in [("rskip", true), ("rreverse", false)] {
        let mut t = deflect_table(&format!("rdraw2 g1 g2 | {card} b1 b2"), "");
        t.ok(&format!("a plays rdraw2; b plays {card}"));
        assert_eq!(t.clockwise, clockwise);
        t.shows("pendingDraw: playerId=a totalCount=2");
        t.settle();
        assert_eq!(t.turn(), "b");
    }
}

#[test]
fn a_penalty_never_reaches_the_winner() {
    let mut t = deflect_table("rdraw2 | rreverse rskip b1 b2 | y1 y2", "");
    t.ok("a plays rdraw2");
    t.shows("pendingStack: targetPlayerId=b roundWinnerId=a");
    t.no("b plays rreverse", "invalid_card");
    t.ok("b plays rskip");
    t.shows("pendingDraw: playerId=c");
    t.settle();
    assert_eq!((t.phase, t.winner().as_str()), (Phase::RoundEnd, "a"));

    let mut two = deflect_table("rdraw2 | rreverse rskip b1 b2", "");
    two.ok("a plays rdraw2");
    two.shows("pendingDraw: playerId=b totalCount=2");
    two.settle();
    assert_eq!((two.winner().as_str(), two.counts()[1]), ("a", 6));

    let mut jump = deflect_table("rdraw2 | bdraw2 b1 b2 | rdraw2 y1 y2 | g3 g4", "stacking jump");
    jump.ok("a plays rdraw2; c plays rdraw2");
    jump.shows("pendingDraw: playerId=d totalCount=2");
    jump.settle();
    assert_eq!((jump.phase, jump.winner().as_str()), (Phase::RoundEnd, "a"));
}

#[test]
fn a_last_card_can_deflect() {
    let mut t = deflect_table("rdraw2 g1 g2 | rskip | rskip y1 y2", "");
    t.ok("a plays rdraw2; b plays rskip");
    t.shows("pendingStack: targetPlayerId=c roundWinnerId=b");
    assert_eq!(t.phase, Phase::Playing);
    t.ok("c draws");
    t.settle();
    assert_eq!((t.phase, t.winner().as_str()), (Phase::RoundEnd, "b"));

    let mut stand = deflect_table("rdraw2 | rreverse | y1 y2 | g3 g4", "target=lastStand");
    stand.ok("a plays rdraw2; b plays rreverse");
    assert_eq!(stand.ranks(), [1, 2, 0, 0]);
    // Ava has finished, so backwards it reaches Dee.
    stand.shows("pendingDraw: playerId=d totalCount=2");
    stand.settle();
    assert_eq!((stand.phase, stand.turn().as_str()), (Phase::Playing, "c"));

    let mut end = deflect_table("rdraw2 g1 g2 | rskip", "target=lastStand");
    end.ok("a plays rdraw2; b plays rskip");
    end.settle();
    assert_eq!((end.phase, end.ranks(), end.counts()), (Phase::RoundEnd, vec![2, 1], vec![4, 0]));
}

#[test]
fn a_draw_waits_for_the_one_window() {
    let mut t = table("rdraw2 g1 g2 | rskip b3 | y1 y2", "deflect");
    t.ok("a plays rdraw2; b plays rskip");
    assert_eq!(t.window(), "b");
    t.shows("pendingStack: targetPlayerId=c");
    t.open_window();
    t.ok("b calls");
    t.wait(250);
    assert!(t.player("b").called_one);
    t.shows("pendingDraw: playerId=c totalCount=2");
}

#[test]
fn autoplay_stacks_first_and_deflects_otherwise() {
    for (rules, card, total) in [("stacking", "bdraw2", 4), ("", "rskip", 2)] {
        let hands = "rdraw2 g1 g2 | rskip bdraw2 b1 b2 | rskip gdraw2 bskip | g3 g4";
        let mut t = deflect_table(hands, &format!("absent=autoplay {rules}"));
        t.ok("b leaves; a plays rdraw2");
        t.wait(0);
        t.wait(1_400);
        assert_eq!(t.pile_top(), card);
        t.shows(&format!("pendingStack: targetPlayerId=c totalDraw={total}"));
    }
}

#[test]
fn a_hunt_is_deflected_with_its_color() {
    let mut t = deflect_table("wildColor g1 g2 | kskip b1 b2 | kskip y1 y2", "mode=flip");
    t.flip_side = Some(Side::Dark);
    t.ok("a plays wildColor pink; b plays kskip");
    t.shows("pendingStack: kind=wildColor targetPlayerId=c totalDraw=1 targetColor=pink");
    t.ok("c draws");
    t.shows("pendingDraw: playerId=c reason=colorHunt targetColor=pink requiredMatches=1");
}
