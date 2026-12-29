//! Turns the messages clients send into moves of the game.

use crate::engine::Game;
use crate::settings::Input;
use crate::types::*;
use crate::wire::Value;

pub const INVALID: GameError = GameError { code: "invalid_action", message: "That action is not allowed." };

/// Runs one message, or returns nothing if there is no message of that kind.
pub fn perform(game: &mut Game, id: Id, kind: &str, body: &Value) -> Option<Res> {
    Some(match kind {
        "room.ready" => game.set_ready(id, matches!(body.get("ready"), None | Some(Value::Nil)) || flag(body, "ready")),
        "room.updateSettings" => settings(body).and_then(|input| game.update_settings(id, input)),
        "room.setAway" => boolean(body, "away").and_then(|away| game.set_away(id, away)),
        "room.updateProfile" => update_profile(game, id, body),
        "room.setTeam" => team(body).and_then(|team| game.set_team(id, team)),
        "room.addBot" => game.add_bot(id),
        "room.kick" => person(body, "playerId").and_then(|target| game.kick(id, target)),
        "game.start" => start(game, id),
        "game.reshuffleDeck" => game.reshuffle_deck(id),
        "game.beginDeal" => game.begin_deal(id),
        "game.dealCard" => person(body, "targetPlayerId").and_then(|target| game.deal_card(id, target)),
        "game.autoDeal" => game.auto_deal(id),
        "game.playCard" => play_card(game, id, body),
        "game.playBatch" => play_batch(game, id, body),
        "game.chooseChaosTarget" => person(body, "targetId").and_then(|target| game.choose_chaos_target(id, target)),
        "game.chooseChaosCard" => text(body, "cardId").and_then(|card| game.choose_chaos_card(id, card)),
        "game.chooseSwapTarget" => person(body, "targetId").and_then(|target| game.choose_swap_target(id, target)),
        "game.drawCard" => game.draw_card(id, false),
        "game.chooseColorDraw" => hunt_mode(body).and_then(|automatic| game.choose_hunt(id, automatic)),
        "game.drawColorCard" => game.draw_hunt_card(id),
        "game.playDrawn" => play_drawn(game, id, body),
        "game.callOne" => game.call_one(id, false),
        "game.catchOne" => person(body, "targetId").and_then(|target| game.catch_one(id, target)),
        "game.challenge" => boolean(body, "accept").and_then(|accept| game.resolve_challenge(id, accept, false)),
        _ => return None,
    })
}

fn flag(body: &Value, name: &str) -> bool {
    body.get(name).is_some_and(Value::truthy)
}

fn boolean(body: &Value, name: &str) -> Res<bool> {
    body.get(name).and_then(Value::as_bool).ok_or(INVALID)
}

fn text<'a>(body: &'a Value, name: &str) -> Res<&'a str> {
    body.get(name).and_then(Value::as_str).filter(|text| !text.is_empty()).ok_or(INVALID)
}

fn person(body: &Value, name: &str) -> Res<Id> {
    text(body, name).map(Id::new)
}

fn color(body: &Value) -> Res<Option<Color>> {
    let Some(value) = body.get("declaredColor") else { return Ok(None) };
    value.as_str().and_then(Color::parse).map(Some).ok_or(INVALID)
}

fn settings(body: &Value) -> Res<Input> {
    match body {
        Value::Undefined | Value::Nil => Ok(Input::default()),
        body => Input::parse(body).ok_or(INVALID),
    }
}

fn update_profile(game: &mut Game, id: Id, body: &Value) -> Res {
    let raw = body.get("nickname").and_then(Value::as_str).ok_or(INVALID)?;
    let nickname = crate::chat::trim(raw);
    if !(1..=20).contains(&crate::chat::utf16_len(nickname)) {
        return Err(INVALID);
    }
    let avatar = match body.get("avatarId") {
        None | Some(Value::Nil) => None,
        Some(value) => Some(value.as_str().and_then(Avatar::parse).ok_or(INVALID)?),
    };
    game.update_profile(id, nickname.into(), avatar)
}

fn team(body: &Value) -> Res<u32> {
    match body.get("team") {
        Some(Value::Num(0.0)) => Ok(0),
        Some(Value::Num(1.0)) => Ok(1),
        _ => Err(INVALID),
    }
}

fn hunt_mode(body: &Value) -> Res<bool> {
    match text(body, "mode")? {
        "manual" => Ok(false),
        "auto" => Ok(true),
        _ => Err(INVALID),
    }
}

fn start(game: &mut Game, id: Id) -> Res {
    if game.find(id).is_none_or(|player| !game.players[player].is_host) && game.waiting_starter() != Some(id) {
        return fail("not_host", "Only the host can start the game.");
    }
    game.start_round()
}

fn play_card(game: &mut Game, id: Id, body: &Value) -> Res {
    let (card, color) = (text(body, "cardId")?, color(body)?);
    game.play_card(id, card, color)
}

fn play_batch(game: &mut Game, id: Id, body: &Value) -> Res {
    let Some(Value::List(cards)) = body.get("cardIds") else { return Err(INVALID) };
    if !(2..=60).contains(&cards.len()) {
        return Err(INVALID);
    }
    let mut ids: Vec<&str> = Vec::with_capacity(cards.len());
    for card in cards {
        let id = card.as_str().filter(|id| !id.is_empty() && !ids.contains(id)).ok_or(INVALID)?;
        ids.push(id);
    }
    game.play_batch(id, &ids, color(body)?)
}

fn play_drawn(game: &mut Game, id: Id, body: &Value) -> Res {
    let (play, color) = (boolean(body, "play")?, color(body)?);
    game.play_drawn(id, play, color)
}
