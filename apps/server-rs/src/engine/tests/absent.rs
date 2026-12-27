//! Playing for people who are away or gone, pauses, and bots.

use super::*;

const AUTO: &str = "absent=autoplay";

#[test]
fn autoplay_prefers_colored_cards() {
    let mut t = table("wild r9 b2 | b8 b7 | g7 g6", AUTO);
    t.ok("a leaves");
    t.shows("players.0: away=true connected=true autoPlay=true");
    t.automate();
    assert_eq!((t.pile_top().as_str(), t.hand("a").as_str(), t.turn().as_str()), ("r9", "wild b2", "b"));
}

#[test]
fn autoplay_draws_and_then_plays_or_keeps_the_card() {
    for (card, top) in [("r7", "r7"), ("b9", "r5")] {
        let mut t = table("g8 y3 | b8 b7 | g7 g6", AUTO);
        t.pile(&format!("{card} b1"));
        t.ok("a leaves");
        t.automate();
        assert_eq!((t.pile_top().as_str(), t.turn().as_str()), ("r5", "a"));
        assert_eq!(t.player("a").drawn, t.player("a").hand.last().map(|card| card.id));
        t.automate();
        assert_eq!((t.pile_top().as_str(), t.turn().as_str()), (top, "b"));
    }
}

#[test]
fn draw_mode_never_plays_a_card() {
    for leave in ["a leaves", "a drops"] {
        let mut t = table("r9 | b8 | g7", "");
        t.pile("r7 b1");
        t.ok(leave);
        assert!(t.player("a").auto_play);
        t.automate();
        assert_eq!((t.hand("a").as_str(), t.turn().as_str()), ("r9 r7", "a"));
        t.automate();
        assert_eq!((t.pile_top().as_str(), t.counts()[0], t.turn().as_str()), ("r5", 2, "b"));
    }
    let mut back = table("r9 | b8 | g7", "");
    back.ok("a leaves; a returns");
    back.shows("players.0: away=false autoPlay=false missedDisconnectedTurns=0");
}

#[test]
fn without_automation_the_turn_runs_out() {
    let mut t = table("r9 | b8 | g7", "absent=none");
    t.ok("a leaves");
    assert!(!t.player("a").auto_play);
    assert_eq!(t.next_wake(), t.turn_deadline);
    assert!(!t.wait(2_000));
    assert_eq!(t.turn(), "a");
}

#[test]
fn autoplay_answers_a_stack() {
    let mut t = table("rdraw2 b1 g2 | bdraw2 y1 | g8", "stacking absent=autoplay");
    t.ok("b leaves; a plays rdraw2");
    t.shows("pendingStack: targetPlayerId=b totalDraw=2");
    t.wait(0);
    t.wait(1_400);
    assert_eq!((t.pile_top().as_str(), t.hand("b").as_str()), ("bdraw2", "y1"));
    t.shows("pendingStack: targetPlayerId=c totalDraw=4");
}

#[test]
fn autoplay_calls_one_if_the_room_wants_it() {
    for (rules, calls) in [("absent=autoplay autocall", true), (AUTO, false)] {
        let mut t = table("r9 b2 | b8 b7 | g7 g6", rules);
        t.ok("a leaves");
        t.automate();
        assert_eq!((t.window().as_str(), t.player("a").called_one), ("a", false));
        t.open_window();
        t.wait(0);
        assert_eq!((t.window().as_str(), t.player("a").called_one), (if calls { "-" } else { "a" }, calls));
        if calls {
            t.no("b catches a", "cannot be caught");
        }
    }
}

#[test]
fn a_challenge_is_declined_for_an_absent_player() {
    for leave in ["b leaves", "b drops"] {
        let mut t = table("wild4 g9 g8 | g7 | b7", AUTO);
        t.ok(leave);
        t.ok("a plays wild4 blue");
        t.automate();
        assert!(t.challenge.is_none());
        assert_eq!((t.counts()[1], t.turn().as_str()), (5, "c"));
    }
}

#[test]
fn a_game_pauses_with_fewer_than_two_players() {
    let mut t = table("r9 | b8 | g7", "");
    t.ok("b leaves");
    assert!(!t.paused);
    t.ok("c leaves");
    t.shows("pauseReason: -=-");
    assert_eq!(text_of(at(&t.view("a"), "pauseReason")), "notEnoughAvailablePlayers");
    assert_eq!((t.paused, t.turn_deadline, t.next_wake()), (true, None, None));
    assert!(!t.wait(60_000));
    t.no("a plays r9", "game_paused");
    t.ok("b returns");
    assert!(!t.paused && t.turn_deadline.is_some());
    assert_eq!(t.counts(), [1, 1, 1]);
}

#[test]
fn the_next_wake_follows_who_is_there() {
    let mut t = table("r9 r8 | b8 b7 | g7 g6", AUTO);
    assert_eq!(t.next_wake(), t.turn_deadline);
    t.ok("a leaves");
    assert_eq!(t.next_wake(), Some(t.now));
    t.ok("b drops");
    assert_eq!((t.paused, t.next_wake()), (true, None));
    assert!(!t.wait(0));
    t.ok("b reconnects");
    assert!(!t.paused && t.next_wake().is_some());
    t.phase = Phase::RoundEnd;
    assert_eq!(t.next_wake(), None);
    assert!(!t.wait(60_000));
}

// ----- Bots -----

#[test]
fn bots_fill_the_seats_for_the_host() {
    let mut t = lobby(1, "max=4");
    t.ok("a adds; a adds");
    t.join("b");
    t.no("b adds", "Only the host");
    t.no("a adds", "full");
    let mut nicknames: Vec<_> = t.players.iter().map(|player| player.nickname.clone()).collect();
    nicknames.sort_unstable();
    nicknames.dedup();
    assert_eq!(nicknames.len(), 4);
    t.shows("players: 0.isBot=- 1.isBot=true 2.isBot=true 3.isBot=-");

    // A person takes the seat of a bot.
    t.join("c");
    let bots = |t: &Table| t.players.iter().filter(|player| player.is_bot).map(|player| player.id).collect::<Vec<_>>();
    assert_eq!((bots(&t).len(), t.players.len()), (1, 4));
    t.ok(&format!("a kicks {}", bots(&t)[0]));
    assert!(bots(&t).is_empty());
}

#[test]
fn a_bot_is_never_the_host() {
    let mut t = lobby(1, "");
    t.ok("a adds; a adds; a drops");
    assert!(!t.hand_over_host(Id::new("a")));
    t.join("b");
    assert_eq!(t.hosts(), "b");
}

#[test]
fn a_bot_calls_one_at_a_human_pace() {
    let mut t = table("g1 g2 | r1 b2 | g3 g4", "");
    t.players[1].is_bot = true;
    t.current_seat = 1;
    t.wait(0);
    t.wait(1_400);
    assert_eq!((t.pile_top().as_str(), t.window().as_str()), ("r1", "b"));
    let opens = t.one_window.as_ref().unwrap().opens;
    t.step();
    assert!(t.player("b").called_one && (1_100..=2_600).contains(&(t.now - opens)));
}

#[test]
fn bots_catch_only_some_of_the_people_who_forget() {
    let mut catches = 0;
    for seed in 0..60 {
        let mut t = table("r1 b2 | g1 g2 | g3 g4", "");
        t.players[1].is_bot = true;
        crate::rng::seed(seed);
        t.ok("a plays r1");
        let opens = t.one_window.as_ref().unwrap().opens;
        t.step();
        if t.draw.is_some() {
            t.shows("pendingDraw: playerId=a reason=catch");
            expect(&t.event("catch"), "actorId=b");
            assert!((2_200..=3_600).contains(&(t.now - opens)));
            catches += 1;
        } else {
            assert_eq!(t.window(), "-");
        }
    }
    assert!((20..=45).contains(&catches), "{catches} of 60");
}

/// The person only draws and passes, so every other move comes from the bots.
fn play_with_bots(rules: &str) {
    let mut t = lobby(1, rules);
    t.clients.samples = true;
    t.ok("a adds; a adds; a adds; a starts");
    assert!(t.deal.as_ref().unwrap().dealer.is_none_or(|dealer| dealer == Id::new("a")));
    for _ in 0..6_000 {
        if !matches!(t.phase, Phase::Dealing | Phase::Playing) {
            break;
        }
        if t.window() == "a" && t.act("a calls").is_ok() {
        } else if t.act("a keeps").is_err() {
            _ = t.act("a draws");
        }
        t.sync();
        let wake = t.next_wake().expect("bots go on");
        t.wait((wake - t.now).max(10));
    }
    assert_eq!(t.phase, Phase::RoundEnd, "{rules}");
}

fn play_every_target(mode: Mode) {
    for target in ["0", "lastStand"] {
        for absent in ["none", "draw", "autoplay"] {
            play_with_bots(&format!("mode={} target={target} absent={absent} stacking call", mode.name()));
        }
    }
}

#[test]
fn bots_finish_standard_rounds() {
    play_every_target(Mode::Standard);
}

#[test]
fn bots_finish_zero_seven_rounds() {
    play_every_target(Mode::ZeroSeven);
}

#[test]
fn bots_finish_flip_rounds() {
    play_every_target(Mode::Flip);
}

#[test]
fn bots_finish_chaos_rounds() {
    play_every_target(Mode::Chaos);
}

#[test]
fn bots_finish_team_rounds() {
    play_with_bots("teams");
}

#[test]
fn bots_do_not_play_on_alone() {
    let mut t = lobby(1, "");
    t.ok("a adds; a adds; a starts");
    t.deal_out();
    t.ok("a leaves");
    assert_eq!((t.paused, t.next_wake()), (true, None));
    t.ok("a returns");
    assert!(!t.paused);
}
