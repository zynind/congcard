use super::*;

fn teams(t: &Table) -> Vec<Option<u32>> {
    t.players.iter().map(|player| player.team).collect()
}

fn ready_all(t: &mut Table) {
    for id in t.seated().split(' ') {
        t.ok(&format!("{id} readies"));
    }
}

#[test]
fn new_players_join_the_smaller_team() {
    let mut t = lobby(3, "teams");
    assert_eq!(teams(&t), [Some(0), Some(1), Some(0)]);
    t.ok("b joins 0");
    t.join("d");
    assert_eq!(teams(&t), [Some(0), Some(0), Some(0), Some(1)]);
    let late = t.add_player(Id::new("e"), "Eve".into(), Avatar::Sun, None);
    assert!(late.is_err_and(|error| error.code == "room_full"));
}

#[test]
fn switching_the_rule_seats_and_clears_the_teams() {
    let mut t = lobby(3, "max=7");
    assert_eq!(teams(&t), [None; 3]);
    t.ok("a sets teams");
    assert_eq!((teams(&t), t.settings.max_players), (vec![Some(0), Some(1), Some(0)], 4));
    t.shows("players: 0.team=0 1.team=1");
    t.ok("a sets -teams");
    assert_eq!((teams(&t), t.settings.max_players), (vec![None; 3], 7));
    t.shows("players: 0.team=- 1.team=-");
    t.ok("a sets teams; a sets mode=chaos");
    assert_eq!((t.settings.teams, t.settings.max_players), (false, 7));

    let mut five = lobby(5, "");
    five.no("a sets teams", "max_players_too_low");
    assert_eq!((five.settings.teams, teams(&five)), (false, vec![None; 5]));
}

#[test]
fn teams_stay_unless_the_mode_forbids_them() {
    let mut t = lobby(4, "teams");
    t.ok("a joins 1; b joins 0; a sets stacking mode=flip");
    assert_eq!(teams(&t), [Some(1), Some(0), Some(0), Some(1)]);
    for (input, boxes) in [("mode=chaos", 2), ("target=lastStand", 1)] {
        let mut t = lobby(4, "teams");
        t.ok(&format!("a sets {input}"));
        assert_eq!((t.settings.teams, teams(&t), t.settings.deck_boxes), (false, vec![None; 4], boxes));
    }
}

#[test]
fn teams_change_only_in_the_lobby() {
    let mut t = lobby(4, "teams");
    t.ok("b joins 0");
    t.no("b joins 2", "invalid_action");
    t.phase = Phase::Playing;
    t.no("b joins 1", "settings_locked");
    lobby(2, "").no("b joins 1", "teams_disabled");
}

#[test]
fn a_round_needs_two_pairs() {
    let mut t = lobby(3, "teams");
    ready_all(&mut t);
    t.no("a starts", "teams_need_four");

    let mut dropped = lobby(4, "teams");
    ready_all(&mut dropped);
    dropped.ok("d drops");
    dropped.no("a starts", "teams_need_four");
    assert_eq!((dropped.phase, dropped.seated().as_str()), (Phase::Lobby, "a b c d"));

    let mut uneven = lobby(4, "teams");
    uneven.ok("b joins 0");
    ready_all(&mut uneven);
    uneven.no("a starts", "teams_unbalanced");
    uneven.ok("c joins 1; a starts");
    assert_eq!(uneven.phase, Phase::Dealing);
}

#[test]
fn partners_sit_opposite_each_other() {
    for (chosen, order) in
        [([0, 1, 0, 1], "a b c d"), ([1, 0, 1, 0], "a b c d"), ([0, 0, 1, 1], "a c b d"), ([1, 0, 0, 1], "a b d c")]
    {
        let mut t = lobby(4, "teams");
        for (id, team) in IDS.iter().zip(chosen) {
            t.ok(&format!("{id} joins {team}"));
        }
        t.players[3].seat = 7;
        ready_all(&mut t);
        t.ok("a starts");
        assert_eq!(t.seated(), order);
        assert_eq!(t.players.iter().map(|player| player.seat).collect::<Vec<_>>(), [0, 1, 2, 3]);
        assert!(t.players[0].team == t.players[2].team && t.players[1].team == t.players[3].team);
    }
}

const HANDS: &str = "r1 | b9 bskip | g8 wild | y4";

#[test]
fn a_pair_wins_and_scores_together() {
    let mut t = table(HANDS, "teams target=500");
    t.ok("a plays r1");
    assert_eq!((t.phase, t.scores()), (Phase::RoundEnd, vec![33, 0, 33, 0]));
    t.shows("roundScore: winnerId=a winnerTeam=0 total=33 isGameEnd=false players.0.playerId=b players.1.playerId=d");
    expect(&t.event("roundEnd"), "targetIds=b,d amount=33");

    let mut end = table(HANDS, "teams target=500");
    end.players[0].score = 480;
    end.players[2].score = 480;
    end.ok("a plays r1");
    assert_eq!((end.phase, end.scores()), (Phase::GameEnd, vec![513, 0, 513, 0]));
    end.shows("gameWinnerId: -=-");

    let mut alone = table(HANDS, "");
    alone.ok("a plays r1");
    assert_eq!(alone.scores(), [91, 0, 0, 0]);
    alone.shows("roundScore: total=91 winnerTeam=-");
}

#[test]
fn partners_do_not_catch_each_other() {
    let mut t = table("r1 r2 | b9 b1 | g8 | y4", "teams");
    t.one_window = Some(OneWindow { player: Id::new("c"), opens: START, deadline: START + 4_000 });
    t.no("a catches c", "cannot_catch_partner");
    assert_eq!(t.window(), "c");
    t.ok("b catches c");
    t.shows("pendingDraw: playerId=c reason=catch totalCount=2");
}

#[test]
fn nobody_is_kicked_during_a_team_round() {
    let mut t = lobby(4, "teams");
    ready_all(&mut t);
    t.ok("a starts");
    t.no("a kicks b", "kick_locked_teams");
    t.phase = Phase::Playing;
    t.no("a kicks b", "kick_locked_teams");
    t.phase = Phase::RoundEnd;
    t.ok("a kicks b");
    assert_eq!(t.seated(), "a c d");
    t.no("a starts", "teams_need_four");
}

#[test]
fn partners_can_swap_hands() {
    let mut t = table("r7 r1 r2 | b9 | g8 g7 g6 | y4", "teams mode=zeroSeven");
    t.ok("a plays r7; a swaps c");
    t.step();
    assert_eq!(t.counts(), [3, 1, 2, 1]);
}

// ----- Between rounds -----

fn after_a_round() -> Table {
    let mut t = table("g1 | g2 | g3 | g4", "teams target=500");
    t.phase = Phase::RoundEnd;
    for player in &mut t.players {
        player.score = if player.team == Some(0) { 480 } else { 100 };
    }
    t
}

#[test]
fn a_replacement_gets_the_team_and_score_of_the_pair() {
    let mut t = after_a_round();
    assert_eq!(t.join("e"), Role::Waiting);
    t.ok("c drops; a starts");
    assert_eq!(t.seated(), "a b e d");
    assert_eq!((teams(&t), t.scores()), (vec![Some(0), Some(1), Some(0), Some(1)], vec![480, 100, 480, 100]));

    t.deal_out();
    t.settle();
    t.clear_pending();
    t.current_seat = 2;
    t.active_color = Some(Color::Red);
    for (player, hand) in t.players.iter_mut().zip(["wild", "wild", "r1", "wild"]) {
        player.hand = cards(hand);
    }
    t.ok("e plays r1");
    assert_eq!((t.phase, t.scores()), (Phase::GameEnd, vec![580, 100, 580, 100]));
}

#[test]
fn the_host_can_go_on_without_teams() {
    let mut t = after_a_round();
    t.ok("d drops");
    t.no("a starts", "teams_need_four");
    t.no("a sets -teams jump", "settings_locked");
    t.no("b sets -teams", "not_host");
    t.ok("a sets -teams");
    assert_eq!((t.settings.teams, t.settings.max_players), (false, 10));
    t.ok("a starts");
    assert_eq!((teams(&t), t.scores()), (vec![None; 3], vec![480, 100, 480]));
    t.no("a sets -teams", "settings_locked");
}
