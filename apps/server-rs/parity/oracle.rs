//! Runs games on request of `mirror.ts` and shows what every client would receive.

use congcard::engine::Game;
use congcard::frame::Frame;
use congcard::settings::{Input, Settings};
use congcard::types::*;
use congcard::wire::{Dec, Enc, Value};
use congcard::{actions, chat, rng};
use std::cell::RefCell;
use std::panic::{AssertUnwindSafe, catch_unwind};

struct Session {
    game: Game,
    base: Frame,
    now: Frame,
}

thread_local! {
    static SESSIONS: RefCell<Vec<Session>> = const { RefCell::new(Vec::new()) };
}

/// Reads a MessagePack request, writes the reply to `out` and returns its length.
///
/// # Safety
/// `input` must hold `len` bytes and `out` must have room for `capacity` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn oracle(input: *const u8, len: u32, out: *mut u8, capacity: u32) -> u32 {
    let input = unsafe { std::slice::from_raw_parts(input, len as usize) };
    let out = unsafe { std::slice::from_raw_parts_mut(out, capacity as usize) };
    let request = Dec::new(input).value().expect("the request is MessagePack");
    let mut e = Enc::default();
    if catch_unwind(AssertUnwindSafe(|| e.map(|e| reply(&request, e)))).is_err() {
        e.clear();
        e.map(|e| e.field("panic", &true));
    }
    out[..e.buf.len()].copy_from_slice(&e.buf);
    e.buf.len() as u32
}

fn number(request: &Value, name: &str) -> i64 {
    request.get(name).and_then(Value::as_num).unwrap_or(0.0) as i64
}

fn reply(request: &Value, e: &mut Enc) {
    if let Some(Value::List(streams)) = request.get("random") {
        for (stream, bytes) in streams.iter().enumerate() {
            if let Value::Bytes(bytes) = bytes {
                rng::feed(stream, bytes);
            }
        }
    }
    let body = request.get("body").unwrap_or(&Value::Undefined);
    let kind = request.get("kind").and_then(Value::as_str).unwrap();
    let id = Id::new(request.get("id").and_then(Value::as_str).unwrap_or(""));

    if kind == "chat" {
        return e.opt("out", body.as_str().and_then(chat::normalize).as_deref());
    }
    SESSIONS.with_borrow_mut(|sessions| {
        if kind == "new" {
            let input = match body {
                Value::Undefined => Some(Input::default()),
                body => Input::parse(body),
            };
            let Some(input) = input else { return e.field("code", actions::INVALID.code) };
            let pairs = request.get("pairs").and_then(Value::as_bool).unwrap();
            let game = Game::new("SIM234".to_owned(), Settings::merge(input), pairs);
            e.field("game", &sessions.len());
            sessions.push(Session { game, base: Frame::default(), now: Frame::default() });
            return;
        }
        let session = &mut sessions[number(request, "game") as usize];
        session.game.now = number(request, "now");
        sync(&mut session.game, request);
        let result = run(&mut session.game, id, kind, body, e);
        if let Err(error) = result {
            e.field("code", error.code);
            e.field("message", error.message);
        }
        show(session, e);
    });
}

/// Copies what tests change directly.
fn sync(game: &mut Game, request: &Value) {
    if let Some(Value::List(pings)) = request.get("pings") {
        for (player, ping) in game.players.iter_mut().zip(pings) {
            player.ping = ping.as_num().unwrap() as i64;
        }
    }
    if let Some(size) = request.get("pile") {
        game.draw_pile.truncate(size.as_num().unwrap() as usize);
    }
}

fn run(game: &mut Game, id: Id, kind: &str, body: &Value, e: &mut Enc) -> Res {
    let text = |name| body.get(name).and_then(Value::as_str);
    let flag = |name| body.get(name).and_then(Value::as_bool).unwrap();
    match kind {
        "look" => {}
        "join" => {
            let avatar = Avatar::parse(text("avatarId").unwrap()).unwrap();
            let role = game.add_player(id, text("nickname").unwrap().into(), avatar, text("resumeToken"))?;
            e.field("out", &role);
        }
        "connected" => game.set_connected(id, flag("connected"))?,
        "remove" => assert!(game.remove_viewer(id)),
        "startRound" => game.start_round()?,
        "handOver" => {
            let changed = game.hand_over_host(id);
            e.field("out", &changed);
        }
        "tick" => {
            let changed = game.tick()?;
            e.field("out", &changed);
        }
        "canChat" => drop(game.ensure_can_chat(id)?),
        "canEmote" => drop(game.ensure_can_emote(id)?),
        kind => return actions::perform(game, id, kind, body).expect("a known message"),
    }
    Ok(())
}

fn show(session: &mut Session, e: &mut Enc) {
    let Session { game, base, now } = session;
    now.capture(game, base.id + 1);
    e.opt("wake", game.next_wake().map(|wake| wake.max(game.now)));
    let people = game.players.iter().map(|player| player.id).chain(game.viewers.iter().map(|viewer| viewer.id));
    let mut people: Vec<Id> = people.collect();
    people.push(Id::new("nobody"));
    e.key("views");
    e.list(&people, |e, id| {
        e.map(|e| {
            e.field("id", id);
            e.key("full");
            e.map(|e| now.put_full(e, game, *id));
            if base.id > 0 {
                let viewer = (!now.is_ordinary(base, *id)).then_some(*id);
                e.key("delta");
                e.map(|e| now.put_delta(e, base, game, viewer));
            }
        });
    });
    std::mem::swap(base, now);
}
