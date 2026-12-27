//! Calling One and catching players who forgot.

use super::*;

fn window_table() -> Table {
    let mut t = table("r1 b2 | r3 g8 g7", "");
    t.ok("a plays r1");
    t
}

#[test]
fn a_call_counts_after_a_short_wait() {
    let mut t = window_table();
    // The window opens late enough for every client to have heard of it.
    assert!(t.one_window.as_ref().unwrap().opens > t.now + 150);
    t.no("a calls", "One window is open");
    t.open_window();
    t.ok("a calls");
    assert!(!t.player("a").called_one);
    t.sees("a", "oneWindow: playerId=a callPending=true");
    t.no("b catches a", "cannot be caught");
    t.no("b plays r3", "One call is still being resolved");
    t.wait(100);
    assert!(t.player("a").called_one);
    assert_eq!((t.window().as_str(), t.counts()[0]), ("-", 1));
    t.ok("b plays r3");
}

#[test]
fn a_call_that_is_due_counts_with_the_next_move() {
    let mut t = window_table();
    t.open_window();
    t.ok("a calls");
    t.now += 100;
    t.ok("b plays r3");
    assert!(t.player("a").called_one);
    assert_eq!(t.turn(), "a");
}

#[test]
fn a_caught_player_draws_two() {
    let mut t = window_table();
    t.open_window();
    t.no("a catches a", "catch yourself");
    t.ok("b catches a");
    t.shows("pendingDraw: playerId=a reason=catch totalCount=2");
    t.settle();
    assert_eq!((t.counts()[0], t.window().as_str(), t.player("a").called_one), (3, "-", false));
    t.no("b catches a", "cannot be caught");
}

#[test]
fn a_window_closes_without_a_penalty() {
    let mut t = window_table();
    t.no("b plays r3", "One window");
    t.no("b plays g8", "cannot be played");
    assert_eq!(t.window(), "a");
    let deadline = t.one_window.as_ref().unwrap().deadline;
    t.now = deadline;
    assert!(!must(t.expire_one_window()));
    t.now += 1;
    t.no("a calls", "One window is open");
    t.no("b catches a", "cannot be caught");
    t.ok("b plays r3");
    assert_eq!((t.window().as_str(), t.counts()[0], t.turn().as_str()), ("-", 1, "a"));

    let mut t = window_table();
    t.miss_window();
    assert_eq!(t.counts()[0], 1);
}

#[test]
fn without_the_rule_there_is_no_window() {
    let mut t = table("r1 b2 | g1", "-call");
    t.ok("a plays r1");
    assert_eq!((t.window().as_str(), t.player("a").called_one), ("-", false));
}

#[test]
fn a_window_opens_after_the_penalty_has_landed() {
    let mut t = table("rdraw2 b1 | g8", "");
    t.ok("a plays rdraw2");
    assert_eq!(t.window(), "-");
    t.settle();
    assert_eq!(t.window(), "a");
}

#[test]
fn a_draw_ends_a_window_that_has_run_out() {
    let mut t = table("r1 b2 | rdraw2 g8 b9", "");
    t.ok("a plays r1");
    t.now = t.one_window.as_ref().unwrap().deadline + 1;
    t.ok("b plays rdraw2");
    t.settle();
    assert_eq!((t.counts()[0], t.window().as_str()), (3, "-"));
}

#[test]
fn a_running_window_stops_the_turn_timer() {
    let mut t = window_table();
    t.turn_deadline = Some(t.now);
    assert_eq!(t.next_wake(), Some(t.one_window.as_ref().unwrap().deadline + 1));
    t.wait(0);
    assert!(t.draw.is_none());
    t.open_window();
    t.ok("a calls");
    t.one_window.as_mut().unwrap().deadline = t.now - 1;
    // The call settles later than the window ends, and nothing is due before that.
    assert_eq!(t.next_wake(), Some(t.now + 100));
    t.wait(99);
    assert!(t.draw.is_none() && !t.player("a").called_one);
    t.wait(1);
    assert!(t.player("a").called_one);
}

// ----- Who was first -----

/// `a` plays down to one card. The clock then stands at the opening of the window.
fn race_table(pings: &[i64]) -> Table {
    let mut t = lobby(pings.len(), "");
    for (player, ping) in t.players.iter_mut().zip(pings) {
        player.ping = *ping;
        player.hand = cards("r1 b2");
    }
    t.phase = Phase::Playing;
    t.discard = cards("r5");
    t.draw_pile = cards(&"g3 ".repeat(20));
    t.active_color = Some(Color::Red);
    t.turn_deadline = Some(t.now + 30_000);
    t.ok("a plays r1");
    t.open_window();
    t
}

/// Every press arrives after the way from its player, and the room ticks on time.
fn race(t: &mut Table, presses: [i64; 3]) -> String {
    let opens = t.now;
    let arrival = |(index, pressed): (usize, i64)| (opens + pressed + t.players[index].ping / 2, index);
    let mut arrivals: Vec<(i64, usize)> = presses.into_iter().enumerate().map(arrival).collect();
    arrivals.sort_unstable();
    arrivals.push((opens + 2_000, 9));
    for (time, index) in arrivals {
        while t.draw.is_none() && t.next_wake().is_some_and(|wake| wake <= time) {
            t.step();
        }
        t.now = t.now.max(time);
        // Whoever comes too late is told so; the outcome is what counts.
        _ = match index {
            0 => t.act("a calls"),
            1 | 2 => t.act(&format!("{} catches a", IDS[index])),
            _ => Ok(()),
        };
        t.sync();
    }
    assert!(t.one_catch.is_none());
    if t.player("a").called_one { "called".to_owned() } else { text_of(at(&t.event("catch"), "actorId")) }
}

#[test]
fn the_first_press_wins_whatever_the_ping() {
    for pings in [[0, 0, 0], [20, 20, 20], [300, 20, 20], [20, 300, 20], [400, 60, 250]] {
        for (presses, winner) in
            [([500, 520, 900], "called"), ([520, 500, 900], "b"), ([900, 620, 600], "c"), ([900, 600, 620], "b")]
        {
            assert_eq!(race(&mut race_table(&pings), presses), winner, "{pings:?} {presses:?}");
        }
    }
}

#[test]
fn of_two_equal_presses_the_first_to_arrive_counts() {
    for (first, second) in [("b", "c"), ("c", "b")] {
        let mut t = race_table(&[300, 20, 20]);
        t.now += 500;
        t.ok(&format!("{first} catches a; {second} catches a"));
        t.step();
        expect(&t.event("catch"), &format!("actorId={first}"));
    }
}

#[test]
fn a_window_waits_for_a_slow_owner() {
    assert!(race_table(&[400, 10]).now - START >= 300);
}

#[test]
fn a_false_ping_gains_little() {
    let mut t = race_table(&[20, 60_000]);
    t.now += 500;
    t.ok("a calls");
    t.now += 200;
    t.no("b catches a", "cannot be caught");
}

#[test]
fn the_turn_waits_for_a_catch() {
    let mut t = race_table(&[300, 20, 20]);
    t.now += 500;
    t.ok("b catches a");
    assert!(t.one_catch.is_some());
    t.no("b plays r1", "still being resolved");
    t.step();
    t.shows("pendingDraw: playerId=a reason=catch");
}
