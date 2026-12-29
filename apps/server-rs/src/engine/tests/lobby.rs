use super::*;

#[test]
fn a_host_sets_up_the_room() {
    let mut t = lobby(3, "");
    assert_eq!(t.hosts(), "a");
    t.no("b sets jump", "not_host");
    t.no("b kicks c", "not_host");
    t.no("a kicks a", "invalid_kick");
    t.ok("a sets max=6 time=45 target=500; b readies; a kicks c");
    t.shows("settings: maxPlayers=6 turnTimeoutSec=45 scoreTarget=500");
    t.shows("players: 0.ready=false 1.ready=true 2=-");
    t.no("a sets max=1", "current room size");
}

#[test]
fn settings_change_one_by_one() {
    let mut t = lobby(2, "");
    t.ok("a sets jump; a sets stacking; a sets batch; a sets -shortcuts; a sets absent=autoplay autocall");
    t.shows("settings: jumpInEnabled=true stackingEnabled=true batchEnabled=true challengeEnabled=true");
    t.shows("settings: keyboardShortcutsEnabled=false absentPlayerAction=autoplay autoPlayCallOne=true");
    t.shows("settings: deflectEnabled=false teamsEnabled=false allowMidGameJoin=true modeId=standard");
    t.phase = Phase::Playing;
    t.no("a sets -jump", "settings_locked");
}

#[test]
fn the_call_rule_follows_the_mode_and_the_target() {
    let mut t = lobby(2, "");
    for (input, call) in [
        ("target=lastStand", "false"),
        ("target=0", "true"),
        ("mode=chaos", "false"),
        ("mode=standard", "true"),
        ("mode=chaos call", "true"),
    ] {
        t.ok(&format!("a sets {input}"));
        t.shows(&format!("settings: callEnabled={call}"));
    }
    t.shows("settings: modeId=chaos deckBoxes=2");
}

#[test]
fn a_round_starts_with_everybody_who_is_there() {
    let mut t = lobby(3, "");
    t.ok("b readies");
    t.no("a starts", "ready");
    t.ok("c drops; a starts");
    assert_eq!(t.seated(), "a b");
    t.deal_out();
    assert!(t.counts().iter().all(|count| *count >= 7));

    lobby(1, "").no("a starts", "not_enough_players");
}

#[test]
fn the_host_stays_until_the_round_starts_without_them() {
    let mut t = lobby(3, "");
    t.ok("b readies; c readies; a drops");
    assert_eq!(t.hosts(), "a");
    must(t.start_round());
    assert_eq!((t.seated().as_str(), t.hosts().as_str()), ("b c", "b"));
}

#[test]
fn the_room_is_handed_over_once_the_host_is_gone() {
    let mut t = table("g1 g2 | g3 g4 | g5 g6", "");
    t.phase = Phase::RoundEnd;
    let mut leaves = |id: &str| t.game.hand_over_host(Id::new(id));
    assert!(!leaves("a"));
    t.ok("a drops; b drops");
    let mut leaves = |id: &str| t.game.hand_over_host(Id::new(id));
    assert!(!leaves("b"));
    assert!(leaves("a"));
    assert_eq!(t.hosts(), "c");
    t.ok("a reconnects");
    assert_eq!(t.hosts(), "c");
}

#[test]
fn only_the_first_waiting_player_can_restart_an_abandoned_bot_table() {
    let mut t = lobby(1, "");
    t.ok("a adds; a adds; a starts");
    t.phase = Phase::RoundEnd;
    t.ok("a drops");
    assert_eq!(t.join("b"), Role::Waiting);
    assert_eq!(t.join("c"), Role::Waiting);
    t.no("b starts", "not_host");
    assert!(t.hand_over_host(Id::new("a")));
    t.sync();
    t.sees("b", "viewers.0: canStartNextRound=true");
    t.no("c starts", "not_host");
    t.ok("b starts");
    assert_eq!(t.hosts(), "b");
    t.sees("b", "self: role=player");
}

#[test]
fn a_returning_seat_takes_precedence_over_the_waiting_queue() {
    let mut t = table("g1 | g2", "");
    t.ok("a drops; b drops");
    assert!(t.hand_over_host(Id::new("a")));
    t.phase = Phase::RoundEnd;
    t.join("c");
    t.join("d");
    assert_eq!(t.waiting_starter(), Some(Id::new("c")));
    t.resume("a", "a2");
    assert_eq!(t.hosts(), "a2");
    t.no("c starts", "not_host");
}

#[test]
fn a_seat_is_taken_back_with_its_token() {
    let mut t = table("wild4 g1 g2 | b1 b2", "");
    t.ok("a plays wild4 blue");
    let id = Id::new("a");
    t.one_window = Some(OneWindow { player: id, opens: START, deadline: START + 1_000 });
    t.one_call = Some(OneCall { player: id, effective: START, resolves: START + 100 });
    t.round_winner = Some(id);
    t.game_winner = Some(id);
    let token = t.player("a").token;
    t.ok("a drops");
    t.resume("a", "a2");
    assert_eq!(t.seated(), "a2 b");
    t.shows("players.0: id=a2 connected=true");
    t.shows("pendingChallenge: offenderId=a2 challengerId=b");
    t.shows("oneWindow: playerId=a2 callPending=true");
    let view = t.view("a2");
    assert_eq!([text_of(at(&view, "roundWinnerId")), text_of(at(&view, "gameWinnerId"))], ["a2", "a2"]);
    t.sees("a2", &format!("self: role=player resumeToken={token}"));

    // A token nobody has does not open a seat.
    let role = must(t.add_player(Id::new("x"), "X".into(), Avatar::Sun, Some("bad-token")));
    assert_eq!((role, t.seated().as_str()), (Role::Waiting, "a2 b"));
}

#[test]
fn late_players_wait_or_watch() {
    let mut t = table("g1 | g2", "");
    assert_eq!(t.join("c"), Role::Waiting);
    t.sees("c", "self: role=waiting hand=");
    t.no("c readies", "Player was not found");
    t.no("c draws", "not");
    t.phase = Phase::RoundEnd;
    t.ok("a starts");
    t.sees("c", "self: role=player");
    t.deal_out();
    assert!(t.seated() == "a b c" && t.viewers.is_empty());

    let mut closed = table("g1 | g2", "-join");
    assert_eq!(closed.join("c"), Role::Spectator);
    closed.phase = Phase::RoundEnd;
    closed.ok("a starts");
    closed.sees("c", "self: role=spectator");
    assert_eq!(closed.seated(), "a b");
    assert!(closed.remove_viewer(Id::new("c")) && !closed.remove_viewer(Id::new("a")));
    closed.sync();
}

#[test]
fn a_new_round_frees_the_seats_of_lost_players() {
    let mut t = table("g1 | g2 | g3", "");
    t.phase = Phase::RoundEnd;
    t.ok("b drops");
    t.join("d");
    t.ok("a starts");
    t.deal_out();
    assert_eq!(t.players.iter().filter(|player| player.id == Id::new("b")).count(), 0);
    assert!(t.seated().contains('d') && t.viewers.is_empty());
}

#[test]
fn a_kick_in_a_round_hands_the_cards_back() {
    let mut t = table("g1 g2 | b1 b2 b3 | y1 y2", "");
    let before = t.draw_pile.len() + t.discard.len();
    t.current_seat = 1;
    t.ok("a kicks b");
    assert_eq!((t.draw_pile.len() + t.discard.len(), t.pile_top().as_str()), (before + 3, "r5"));
    assert_eq!((t.turn().as_str(), t.turn_deadline), ("c", Some(t.now + 30_000)));
}

#[test]
fn messages_with_wrong_contents_are_refused() {
    let mut t = table("r1 r1 g1 | g2 g3", "batch");
    let list = |ids: &[&str]| Value::List(ids.iter().map(|id| Value::Str((*id).to_owned())).collect());
    let ids: Vec<String> = t.players[0].hand.iter().map(|card| card.id.text().to_string()).collect();
    let many: Vec<String> = (0..61).map(|index| index.to_string()).collect();
    for (kind, field, value) in [
        ("game.playCard", "cardId", Value::Num(1.0)),
        ("game.playCard", "cardId", Value::Str(String::new())),
        ("game.playBatch", "cardIds", list(&[&ids[0]])),
        ("game.playBatch", "cardIds", list(&[&ids[0], &ids[0]])),
        ("game.playBatch", "cardIds", list(&many.iter().map(String::as_str).collect::<Vec<_>>())),
        ("game.challenge", "accept", Value::Num(1.0)),
        ("game.chooseColorDraw", "mode", Value::Str("both".to_owned())),
        ("room.setAway", "away", Value::Nil),
        ("room.setTeam", "team", Value::Num(2.0)),
        ("room.updateSettings", "maxPlayers", Value::Num(99.0)),
    ] {
        let body = Value::Map(vec![(field.into(), value)]);
        let result = perform(&mut t.game, Id::new("a"), kind, &body).unwrap();
        assert!(result.is_err_and(|error| error.code == "invalid_action"), "{kind} {field}");
    }
    let color = Value::Map(vec![("cardId".into(), Value::Str(ids[0].clone())), ("declaredColor".into(), Value::Nil)]);
    assert!(perform(&mut t.game, Id::new("a"), "game.playCard", &color).unwrap().is_err());
    assert!(perform(&mut t.game, Id::new("a"), "game.unknown", &Value::Nil).is_none());
    t.ok("a batches r1 r1");
}

#[test]
fn chat_opens_during_and_after_a_round_for_seated_players() {
    let mut t = lobby(2, "");
    let id = Id::new;
    let code = |result: Res<usize>| result.map_or_else(|error| error.code, |_| "ok");
    assert_eq!(code(t.ensure_can_chat(id("a"))), "chat_closed");

    let mut t = table("g1 | g2", "");
    t.join("watcher");
    assert_eq!(code(t.ensure_can_chat(id("a"))), "ok");
    assert_eq!(code(t.ensure_can_emote(id("a"))), "ok");
    assert_eq!(code(t.ensure_can_emote(id("watcher"))), "player_not_found");
    assert_eq!(code(t.ensure_can_chat(id("watcher"))), "player_not_found");
    t.ok("b leaves");
    assert_eq!(code(t.ensure_can_emote(id("b"))), "player_away");
    assert_eq!(code(t.ensure_can_chat(id("b"))), "player_away");
    t.phase = Phase::RoundEnd;
    assert_eq!(code(t.ensure_can_chat(id("a"))), "ok");
    assert_eq!(code(t.ensure_can_chat(id("b"))), "player_away");
}

#[test]
fn players_and_viewers_can_rename_their_profile_anytime() {
    let mut t = table("g1 | g2", "");
    t.join("c");

    let body = |nickname: &str, avatar: Option<&str>| {
        let mut fields = vec![("nickname".into(), Value::Str(nickname.to_owned()))];
        if let Some(avatar) = avatar {
            fields.push(("avatarId".into(), Value::Str(avatar.to_owned())));
        }
        Value::Map(fields)
    };

    must(perform(&mut t.game, Id::new("a"), "room.updateProfile", &body("  Zainal  ", Some("dragon"))).unwrap());
    t.sync();
    t.shows("players.0: nickname=Zainal avatarId=dragon");

    must(perform(&mut t.game, Id::new("c"), "room.updateProfile", &body("ViewerBaru", Some("panda"))).unwrap());
    t.sync();
    t.shows("viewers.0: nickname=ViewerBaru avatarId=panda");

    // Reject empty, over-long, or unknown avatar payloads without mutating state.
    for bad in [body("   ", None), body("123456789012345678901", None), body("OkName", Some("not-an-avatar"))] {
        let res = perform(&mut t.game, Id::new("a"), "room.updateProfile", &bad).unwrap();
        assert!(res.is_err_and(|error| error.code == "invalid_action"));
    }
    t.shows("players.0: nickname=Zainal avatarId=dragon");
}
