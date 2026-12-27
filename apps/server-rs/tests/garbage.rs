//! Whatever a client sends, reading it ends with a value or a refusal.

use congcard::actions::perform;
use congcard::engine::Game;
use congcard::http::read_request;
use congcard::settings::{Input, Settings};
use congcard::types::{Avatar, Id};
use congcard::wire::{Dec, Enc, Value, Wire, parse_json};
use congcard::ws::read_frame;

struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, bound: usize) -> usize {
        (self.next() % bound as u64) as usize
    }

    /// A valid input with a few bytes changed, removed or repeated.
    fn damage(&mut self, input: &[u8]) -> Vec<u8> {
        let mut bytes = input.to_vec();
        for _ in 0..=self.below(4) {
            if bytes.is_empty() {
                break;
            }
            let at = self.below(bytes.len());
            match self.below(4) {
                0 => bytes[at] = self.next() as u8,
                1 => drop(bytes.remove(at)),
                2 => bytes.truncate(at),
                _ => bytes.insert(at, bytes[at]),
            }
        }
        bytes
    }

    fn value(&mut self, depth: usize) -> Value {
        match self.below(if depth > 3 { 6 } else { 8 }) {
            0 => Value::Nil,
            1 => Value::Bool(self.next() & 1 == 0),
            2 => Value::Num([0.0, 1.0, -1.0, 0.5, f64::NAN, f64::INFINITY, 1e300][self.below(7)]),
            3 => Value::Num(self.next() as i32 as f64),
            4 => Value::Str(["", "red", "manual", "x", "0-red-0-0", "p0", "p1", "é😀"][self.below(8)].to_owned()),
            5 => Value::Bytes(vec![7; self.below(5)]),
            6 => Value::List((0..self.below(4)).map(|_| self.value(depth + 1)).collect()),
            _ => Value::Map(
                (0..self.below(6)).map(|_| (FIELDS[self.below(FIELDS.len())].into(), self.value(depth + 1))).collect(),
            ),
        }
    }
}

const FIELDS: [&str; 14] = [
    "ready",
    "away",
    "team",
    "playerId",
    "targetPlayerId",
    "cardId",
    "cardIds",
    "declaredColor",
    "targetId",
    "mode",
    "play",
    "accept",
    "modeId",
    "modeOptions",
];
const KINDS: [&str; 24] = [
    "room.ready",
    "room.updateSettings",
    "room.setAway",
    "room.setTeam",
    "room.addBot",
    "room.kick",
    "game.start",
    "game.reshuffleDeck",
    "game.beginDeal",
    "game.dealCard",
    "game.autoDeal",
    "game.playCard",
    "game.playBatch",
    "game.chooseChaosTarget",
    "game.chooseChaosCard",
    "game.chooseSwapTarget",
    "game.drawCard",
    "game.chooseColorDraw",
    "game.drawColorCard",
    "game.playDrawn",
    "game.callOne",
    "game.catchOne",
    "game.challenge",
    "nonsense",
];

#[test]
fn damaged_input_is_read_or_refused() {
    let mut random = Random(0x9e37_79b9_7f4a_7c15);
    let mut e = Enc::default();
    for round in 0..200_000 {
        if round % 8 == 0 {
            e.clear();
            random.value(0).put(&mut e);
        }
        let bytes = random.damage(&e.buf);
        let mut reader = Dec::new(&bytes);
        while !reader.rest.is_empty() && reader.value().is_some() {}
    }

    let json = br#"{"settings":{"modeId":"flip","n":[1,-2.5e3,true,null,"\u00e9\n\ud83d\ude00"]},"a":""}"#;
    let request = b"POST /rooms?x=%20 HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\nOrigin: b\r\n\r\n5\r\nhello\r\n0\r\n\r\n";
    let frame = [0x82, 0xfe, 0, 5, 1, 2, 3, 4, 9, 9, 9, 9, 9];
    for _ in 0..200_000 {
        let _ = parse_json(&String::from_utf8_lossy(&random.damage(json)));
        let _ = read_request(&random.damage(request));
        let _ = read_frame(&mut random.damage(&frame));
    }
}

#[test]
fn nested_input_does_not_exhaust_the_stack() {
    assert!(Dec::new(&[0x91; 60_000]).value().is_none());
    assert!(parse_json(&"[".repeat(16_000)).is_none());
}

/// One client must not be able to stop the server with a few messages.
#[test]
fn the_largest_messages_are_read_quickly() {
    let list = |items: Vec<u8>, count: usize| [&[0xdd][..], &(count as u32).to_be_bytes(), &items].concat();
    let definitions = list([[0xd4, 0x72, 0x40, 0x90].repeat(8_000), vec![0x41; 32_000]].concat(), 40_000);
    let many_names = [&[0xd4, 0x72, 0x40][..], &list(vec![1; 60_000], 60_000), &[0x40; 5_000]].concat();
    let long_name = [&[0xdd, 0, 0, 0x75, 0x30, 0xd4, 0x72, 0x40, 0x91, 0xda, 0x75, 0x30][..], &[b'a'; 30_000]].concat();
    let long_name = [long_name, vec![1], [0x40, 1].repeat(15_000)].concat();
    for bytes in [definitions, many_names, long_name, list(vec![0xdd; 60_000], 60_000)] {
        let start = std::time::Instant::now();
        let _ = Dec::new(&bytes).value();
        assert!(start.elapsed().as_millis() < 200, "{:?}", start.elapsed());
    }
}

#[test]
fn messages_with_wrong_bodies_never_break_a_game() {
    let mut random = Random(42);
    for round in 0..400 {
        let mode = Value::Map(vec![(
            "modeId".into(),
            Value::Str(["standard", "zeroSeven", "flip", "chaos"][round % 4].to_owned()),
        )]);
        let mut game = Game::new("ABCDEF".to_owned(), Settings::merge(Input::parse(&mode).unwrap()), true);
        game.now = 1_000_000;
        for id in ["p0", "p1", "p2"] {
            assert!(game.add_player(Id::new(id), id.into(), Avatar::Sun, None).is_ok());
            assert!(game.set_ready(Id::new(id), true).is_ok());
        }
        assert!(game.start_round().is_ok());
        for _ in 0..300 {
            game.now += random.below(2_000) as i64;
            let _ = game.tick();
            let id = Id::new(["p0", "p1", "p2", "stranger"][random.below(4)]);
            let _ = perform(&mut game, id, KINDS[random.below(KINDS.len())], &random.value(0));
        }
    }
}
