use super::*;

fn chaos_table(hands: &str, rules: &str) -> Table {
    table(hands, &format!("mode=chaos {rules}"))
}

fn detonate(t: &mut Table) {
    t.chaos.as_mut().unwrap().countdown_ends = Some(t.now);
    t.wait(0);
}

#[test]
fn colored_draw_ones_and_wild_twos_are_drawn_at_once() {
    let mut t = chaos_table("rdraw1 r9 | g1", "");
    t.ok("a plays rdraw1");
    t.shows("pendingDraw: playerId=b totalCount=1");
    t.settle();
    assert_eq!((t.counts(), t.phase), (vec![1, 2], Phase::Playing));

    let mut t = chaos_table("wild2 r9 | g1", "");
    t.ok("a plays wild2 blue");
    assert!(t.challenge.is_none() && t.active_color == Some(Color::Blue));
    t.shows("pendingDraw: playerId=b totalCount=2");
}

#[test]
fn special_cards_cannot_be_batched() {
    let mut t = chaos_table("rthrowup rthrowup flashbang flashbang | g1", "batch");
    t.no("a batches rthrowup rthrowup", "Chaos special cards cannot be batched.");
    t.no("a batches flashbang flashbang", "Chaos special cards cannot be batched.");
}

#[test]
fn any_color_follows_a_special_card() {
    let mut t = chaos_table("peek r9 | b7 b8", "");
    t.ok("a plays peek");
    assert_eq!((t.pile_top().as_str(), t.active_color), ("peek", None));
    t.shows("discardTop: color=nil value=peek");
    t.settle();
    t.ok("b plays b7");
    assert_eq!(t.active_color, Some(Color::Blue));
}

#[test]
fn a_special_card_can_jump_in_but_not_answer_a_stack() {
    let mut t = chaos_table("g1 g2 | flashbang b3", "jump stacking");
    t.put_on_top("flashbang");
    t.ok("b plays flashbang");
    t.shows("pendingChaos: kind=flashbang actorId=b");

    let mut t = chaos_table("g1 wild2 | flashbang b3", "jump stacking");
    t.put_on_top("flashbang");
    t.stack = Some(Stack {
        kind: WILD2,
        target: Id::new("a"),
        total: 2,
        color: None,
        challenge: None,
        answered: false,
        winner: None,
    });
    t.no("b plays flashbang", "It is not your turn.");
}

#[test]
fn a_flashbang_only_blocks_the_table() {
    let mut t = chaos_table("flashbang r9 | b3 b4", "");
    t.ok("a plays flashbang");
    t.shows("pendingChaos: phase=sequence");
    assert_eq!(t.lasts("pendingChaos"), 4_800.0);
    t.no("b plays b3", "Wait for the Chaos card to resolve.");
    t.step();
    assert!(t.chaos.is_none());
    assert_eq!([t.hand("a"), t.hand("b")], ["r9", "b3 b4"]);
}

#[test]
fn throw_up_gets_rid_of_a_color() {
    let mut t = chaos_table("rthrowup r0 r1 r2 r3 r4 r5 r6 r7 r8 r9 r0 r1 b7 | g1", "");
    t.ok("a plays rthrowup");
    t.shows("pendingChaos: kind=throwup phase=sequence");
    assert_eq!((t.lasts("pendingChaos"), t.counts()[0]), (2_180.0, 13));
    expect(&t.event("chaos"), "chaosKind=throwup amount=12 color=red");
    t.step();
    assert_eq!((t.hand("a").as_str(), t.turn().as_str()), ("b7", "b"));

    let mut nothing = chaos_table("rthrowup b7 | g1", "");
    nothing.ok("a plays rthrowup");
    assert_eq!(nothing.lasts("pendingChaos"), 1_900.0);
    nothing.step();
    assert!(nothing.chaos.is_none());
    assert_eq!((nothing.hand("a").as_str(), nothing.turn().as_str()), ("b7", "b"));
}

#[test]
fn steal_takes_a_card_and_the_target_draws_two() {
    let mut t = chaos_table("steal r9 | b7 g8", "");
    t.pile("g3 y2 r1");
    t.ok("a plays steal");
    t.shows("pendingChaos: kind=steal phase=opening");
    assert_eq!((t.lasts("pendingChaos"), t.turn_deadline), (3_550.0, None));
    t.no("a targets b", "There is no Chaos target");
    t.step();
    t.shows("pendingChaos: phase=chooseTarget chooserId=a eligibleTargetIds=b");
    assert_eq!(t.lasts("pendingChaos"), 8_000.0);
    t.no("b targets a", "not_chaos_chooser");
    t.no("a targets a", "invalid_chaos_target");
    t.ok("a targets b");
    t.sees("a", "pendingChaos: phase=opening targetId=b selectableCards=-");
    assert_eq!(t.lasts("pendingChaos"), 850.0);
    t.no("a takes b7", "There is no Chaos card");
    t.step();
    t.sees("a", "pendingChaos.selectableCards: 0.color=blue 0.value=7 1.color=green 1.value=8");
    t.sees("b", "pendingChaos: phase=chooseCard selectableCards=-");
    t.no("b takes b7", "not_chaos_chooser");
    t.no("a takes r9", "invalid_chaos_card");
    t.ok("a takes b7");
    t.shows("pendingChaos: phase=sequence targetId=b");
    assert_eq!(t.lasts("pendingChaos"), 3_400.0);
    assert!(t.draw.is_none());
    t.step();
    assert!(t.chaos.is_none());
    t.shows("pendingDraw: playerId=b totalCount=2");
    t.settle();
    assert_eq!([t.hand("a"), t.hand("b"), t.turn()], ["r9 b7", "g8 g3 y2", "b"]);
}

#[test]
fn a_stolen_last_card_does_not_end_the_round() {
    let mut t = chaos_table("steal r9 | b7", "");
    t.ok("a plays steal");
    t.step();
    t.ok("a targets b");
    t.step();
    t.shows("pendingChaos: phase=sequence");
    assert_eq!((t.phase, t.counts()), (Phase::Playing, vec![2, 0]));
    t.settle();
    assert_eq!((t.phase, t.counts(), t.turn().as_str()), (Phase::Playing, vec![2, 2], "b"));
}

#[test]
fn favor_lets_the_target_choose() {
    let mut t = chaos_table("favor r9 | b7 g8", "");
    t.ok("a plays favor");
    assert_eq!(t.lasts("pendingChaos"), 2_250.0);
    t.step();
    t.ok("a targets b");
    t.shows("pendingChaos: phase=opening targetId=b");
    assert_eq!((t.lasts("pendingChaos"), t.turn_deadline), (2_100.0, None));
    t.step();
    t.shows("pendingChaos: phase=chooseCard chooserId=b");
    assert_eq!((t.turn().as_str(), t.turn_deadline), ("b", Some(t.chaos.as_ref().unwrap().resolves)));
    t.sees("b", "pendingChaos.selectableCards.0: color=blue value=7");
    t.sees("a", "pendingChaos: selectableCards=-");
    t.ok("b takes b7");
    assert_eq!(t.lasts("pendingChaos"), 2_150.0);
    assert_eq!([t.hand("a"), t.hand("b")], ["r9 b7", "g8"]);
    t.step();
    assert!(t.chaos.is_none());
}

#[test]
fn favor_takes_a_single_card_without_asking_and_that_wins() {
    let mut t = chaos_table("favor r9 | b7", "");
    t.ok("a plays favor");
    t.step();
    t.ok("a targets b");
    t.step();
    t.shows("pendingChaos: phase=sequence");
    assert_eq!((t.phase, t.hand("a").as_str()), (Phase::Playing, "r9 b7"));
    t.step();
    assert_eq!((t.phase, t.winner().as_str()), (Phase::RoundEnd, "b"));
}

#[test]
fn an_undecided_favor_is_settled_when_time_is_up() {
    let mut t = chaos_table("favor r9 | b7 g8", "");
    t.ok("a plays favor");
    t.step();
    t.step();
    t.shows("pendingChaos: phase=opening targetId=b");
    t.step();
    assert_eq!(t.turn(), "b");
    t.step();
    t.shows("pendingChaos: phase=sequence");
    t.step();
    assert!(t.chaos.is_none() && t.turn_deadline.is_some());
    assert_eq!((t.counts(), t.turn().as_str()), (vec![2, 1], "b"));
}

#[test]
fn peek_shows_every_hand_for_a_while() {
    let mut t = chaos_table("peek r9 | b7", "");
    t.join("watcher");
    t.ok("a plays peek");
    t.sees("a", "pendingChaos: phase=opening revealedHands=-");
    t.sees("a", "players.1: oppositeHand=-");
    t.step();
    t.shows("pendingChaos: phase=reveal");
    assert_eq!(t.lasts("pendingChaos"), 4_800.0);
    t.sees("a", "pendingChaos.revealedHands: b.0.color=blue b.0.value=7");
    t.sees("b", "pendingChaos.revealedHands: a.0.value=9");
    t.sees("a", "players.1.oppositeHand.0: color=blue value=7");
    t.sees("watcher", "players.0.oppositeHand.0: value=9");
    t.step();
    assert!(t.chaos.is_none());
    t.sees("a", "players.1: oppositeHand=-");
}

#[test]
fn a_last_special_card_wins_after_its_effect() {
    let mut t = chaos_table("peek | b7", "");
    t.ok("a plays peek");
    assert_eq!(t.phase, Phase::Playing);
    t.step();
    assert_eq!(t.phase, Phase::Playing);
    t.step();
    assert_eq!((t.phase, t.winner().as_str()), (Phase::RoundEnd, "a"));

    let mut nuke = chaos_table("nuke | r9 wild", "");
    nuke.ok("a plays nuke");
    assert_eq!(nuke.phase, Phase::Playing);
    nuke.step();
    // Nine points and fifty for the Wild, counted once.
    assert_eq!((nuke.phase, nuke.scores(), nuke.chaos.is_none()), (Phase::RoundEnd, vec![59, 0], true));
}

// ----- Nuke -----

#[test]
fn a_nuke_gives_the_played_cards_to_whoever_has_the_turn() {
    let mut t = chaos_table("nuke r9 b8 | r1 wild", "");
    t.ok("a plays nuke");
    let chain = t.chaos.as_ref().unwrap().id;
    t.shows("pendingChaos: kind=nuke phase=opening");
    assert_eq!((t.lasts("pendingChaos"), t.turn().as_str()), (3_200.0, "a"));
    t.no("b plays wild blue", "Wait for the Chaos card to resolve.");
    t.step();
    t.shows("pendingChaos: phase=countdown");
    let chaos = t.chaos.as_ref().unwrap();
    assert_eq!(chaos.countdown_ends, Some(chaos.starts + 40_000));
    assert_eq!(t.turn(), "b");
    t.no("b plays wild blue", "blocked during the Nuke countdown");
    t.ok("b plays r1");
    assert_eq!(t.turn(), "a");
    detonate(&mut t);
    t.shows("pendingChaos: phase=detonating punishedPlayerId=a");
    assert_eq!((t.lasts("pendingChaos"), t.hand("a").as_str()), (2_800.0, "r9 b8"));
    let chains: Vec<String> = t
        .all_events()
        .iter()
        .filter(|event| at(event, "chaosKind") == &Value::Str("nuke".into()))
        .map(|event| text_of(at(event, "chainId")))
        .collect();
    assert_eq!(chains, vec![chain.to_string(); 3]);
    t.step();
    assert!(t.chaos.is_none());
    assert_eq!(t.hand("a"), "r9 b8 r1");
}

#[test]
fn a_nuke_goes_off_without_any_cards() {
    let mut t = chaos_table("nuke r9 | b3 b4", "");
    t.ok("a plays nuke");
    t.step();
    detonate(&mut t);
    t.shows("pendingChaos: phase=detonating punishedPlayerId=b");
    expect(&t.event("chaos"), "chaosKind=nuke phase=detonating amount=0");
    t.step();
    assert!(t.chaos.is_none());
    assert_eq!(t.hand("b"), "b3 b4");
}

#[test]
fn a_nuke_can_make_a_hand_too_large_once_it_has_gone_off() {
    let mut t = chaos_table(&format!("nuke {} | r1 b3", "b1 ".repeat(25)), "");
    t.ok("a plays nuke");
    t.step();
    t.ok("b plays r1");
    detonate(&mut t);
    assert_eq!((t.phase, t.counts()[0], t.player("a").busted), (Phase::Playing, 25, false));
    t.step();
    assert!(t.phase == Phase::RoundEnd && t.player("a").busted);
    expect(&t.event("chaosBust"), "targetIds=a amount=26");
}

#[test]
fn a_drawn_card_that_the_nuke_blocks_is_kept() {
    let mut t = chaos_table("nuke b8 | r1 b3", "");
    t.pile("wild b2");
    t.ok("a plays nuke");
    t.step();
    t.ok("b plays r1; a draws");
    t.settle();
    assert_eq!((t.player("a").drawn, t.hand("a").as_str(), t.turn().as_str()), (None, "b8 wild", "b"));
}

#[test]
fn a_nuke_clears_the_stack_below_it() {
    let mut t = chaos_table("nuke gdraw1 b8 | rdraw1 b3 b4", "stacking");
    t.ok("a plays nuke");
    t.step();
    t.ok("b plays rdraw1");
    t.shows("pendingStack: kind=draw1 targetPlayerId=a");
    detonate(&mut t);
    assert!(t.stack.is_some());
    t.step();
    assert!(t.chaos.is_none() && t.stack.is_none());
    assert_eq!((t.hand("a").as_str(), t.turn().as_str()), ("gdraw1 b8 rdraw1", "b"));
    t.ok("b plays b3");
    assert_eq!(t.pile_top(), "b3");
}

#[test]
fn a_nuke_waits_for_moving_cards_without_waking_all_the_time() {
    let mut t = chaos_table("nuke b8 | b3 b4", "");
    t.ok("a plays nuke");
    t.step();
    t.ok("b draws");
    t.chaos.as_mut().unwrap().countdown_ends = Some(t.now - 5_000);
    assert!(t.next_wake().unwrap() > t.now);
    t.wait(0);
    t.shows("pendingChaos: phase=countdown");
    t.settle();
    t.step();
    t.shows("pendingChaos: phase=detonating");

    let mut batch = chaos_table("nuke b8 | r1 g1 b4", "batch");
    batch.ok("a plays nuke");
    batch.step();
    batch.ok("b batches r1 g1");
    batch.chaos.as_mut().unwrap().countdown_ends = Some(batch.now - 5_000);
    assert_eq!(batch.next_wake(), Some(batch.batch.as_ref().unwrap().resolves));
}

// ----- Too many cards -----

#[test]
fn more_than_25_cards_knock_a_player_out() {
    let mut t = chaos_table(&format!("rdraw1 r9 | {}", "b1 ".repeat(25)), "");
    t.ok("a plays rdraw1");
    t.settle();
    assert_eq!((t.phase, t.winner().as_str(), t.ranks()), (Phase::RoundEnd, "a", vec![0, 1]));
    assert_eq!(t.counts(), [1, 0]);
    t.shows("players.1: chaosBusted=true");
    let event = t.event("chaosBust");
    expect(&event, "targetIds=b amount=26");
    assert_eq!(at(&event, "resolvesAt").as_num().unwrap() - at(&event, "startsAt").as_num().unwrap(), 4_800.0);
    t.ok("a starts");
    assert!(!t.player("b").busted);
}

#[test]
fn a_player_who_is_out_draws_no_more() {
    let mut t = chaos_table(&format!("wild2 r9 | {} | g2", "b1 ".repeat(25)), "");
    t.ok("a plays wild2 blue");
    t.settle();
    assert_eq!((t.ranks(), t.counts()), (vec![0, 1, 0], vec![1, 0, 1]));
    assert!(t.phase == Phase::Playing && t.turn_deadline.is_some());
    assert_eq!(t.turn(), "c");
}

// ----- Time Skip -----

#[test]
fn time_skip_plays_for_everybody_else() {
    let mut t = chaos_table("timeskip r9 | r3", "");
    t.ok("a plays timeskip");
    t.shows("pendingChaos: kind=timeskip phase=opening autoTargetIds=b");
    assert_eq!(t.lasts("pendingChaos"), 4_900.0);
    t.step();
    t.shows("pendingChaos: phase=autoplay");
    assert_eq!(t.lasts("pendingChaos"), 1_000.0);
    t.step();
    assert_eq!((t.phase, t.winner().as_str(), t.counts()[1]), (Phase::RoundEnd, "b", 0));
    assert!(t.chaos.is_none());
}

#[test]
fn time_skip_plays_only_cards_that_fit() {
    let mut t = chaos_table("timeskip r9 | r3 g4 | b1 r5 | b8 g9", "");
    t.ok("a plays timeskip");
    t.settle();
    assert_eq!([t.hand("b"), t.hand("c"), t.hand("d")], ["g4", "b1", "b8 g9 y9"]);
    assert_eq!((t.pile_top().as_str(), t.active_color, t.turn().as_str()), ("r5", Some(Color::Red), "a"));
}

#[test]
fn the_turn_passes_a_player_who_finished_with_time_skip() {
    let mut t = chaos_table("timeskip | wild | wild", "target=lastStand");
    t.ok("a plays timeskip");
    assert_eq!(t.player("a").rank, 0);
    t.step();
    assert_eq!(t.lasts("pendingChaos"), 2_000.0);
    for index in 1..=2 {
        t.step();
        t.shows("pendingChaos: phase=autoplay");
        assert_eq!(t.chaos.as_ref().unwrap().auto_index, index);
    }
    t.step();
    t.shows("pendingChaos: phase=sequence");
    assert_eq!((t.lasts("pendingChaos"), t.turn_deadline), (1_000.0, None));
    t.step();
    assert!(t.chaos.is_none() && t.turn_deadline.is_some());
    assert_eq!((t.player("a").rank, t.turn().as_str()), (1, "b"));
}

#[test]
fn a_kick_during_an_effect_does_not_stop_the_table() {
    let mut t = chaos_table("g2 | favor r9 | b7 g8", "");
    t.current_seat = 1;
    t.ok("b plays favor");
    t.step();
    t.ok("b targets c");
    t.step();
    t.shows("pendingChaos: phase=chooseCard chooserId=c");
    t.ok("a kicks c");
    assert!(t.chaos.is_none() && t.turn_deadline.is_some());
    assert_eq!(t.turn(), "b");

    // During a Nuke somebody has the turn already, and their time runs on.
    let mut t = chaos_table("g1 g2 | nuke r9 | b7 g8", "");
    t.current_seat = 1;
    t.ok("b plays nuke");
    t.step();
    let deadline = t.turn_deadline;
    t.wait(5_000);
    t.ok("a kicks b");
    assert!(t.chaos.is_none() && deadline.is_some());
    assert_eq!((t.turn().as_str(), t.turn_deadline), ("c", deadline));

    let mut t = chaos_table("timeskip r1 | g1 g2 | b1 b2", "");
    t.ok("a plays timeskip; a kicks b");
    t.settle();
    assert!(t.chaos.is_none());
    assert_eq!(t.seated(), "a c");
}

#[test]
fn an_effect_survives_a_new_session_of_its_player() {
    let mut t = chaos_table("steal r2 | g5 b6", "");
    t.ok("a plays steal");
    t.step();
    t.ok("a targets b");
    t.step();
    t.ok("a takes g5");
    t.step();
    t.shows("pendingDraw: playerId=b");
    t.resume("a", "a2");
    t.settle();
    assert_eq!((t.phase, t.turn().as_str()), (Phase::Playing, "b"));
}

#[test]
fn a_seat_that_drifted_from_the_stack_comes_back() {
    let mut t = chaos_table("gdraw1 b8 | bdraw1 b3", "stacking");
    t.put_on_top("rdraw1");
    t.stack = Some(Stack {
        kind: DRAW1,
        target: Id::new("a"),
        total: 1,
        color: None,
        challenge: None,
        answered: false,
        winner: None,
    });
    t.current_seat = 1;
    assert!(t.wait(0));
    assert_eq!(t.turn(), "a");
    t.ok("a plays gdraw1");
    t.shows("pendingStack: kind=draw1 targetPlayerId=b totalDraw=2");
}

#[test]
fn special_cards_count_like_wilds() {
    let mut t = chaos_table("r1 | flashbang nuke wild2 rthrowup", "");
    t.ok("a plays r1");
    t.shows("roundScore: total=170 players.0.actionPoints=20 players.0.wildPoints=150 players.0.handValue=170");
}

#[test]
fn a_drawn_card_can_be_played_after_a_special_card() {
    let mut t = chaos_table("peek r3 | b7 g4 | g1 g2", "absent=autoplay");
    t.ok("a plays peek");
    t.settle();
    assert_eq!((t.active_color, t.turn().as_str()), (None, "b"));
    t.pile("y9 g1");
    t.ok("b draws");
    t.settle();
    assert!(t.player("b").drawn.is_some() && t.turn() == "b");
    t.ok("b leaves");
    t.automate();
    assert_eq!(t.pile_top(), "y9");
}
