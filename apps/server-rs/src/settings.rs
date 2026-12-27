//! Room settings: what a host may send, and the complete settings of a room.

use crate::types::{Absent, Mode};
use crate::wire::{Enc, Value, Wire};

pub const TEAM_PLAYERS: usize = 4;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Target {
    Rounds,
    Points,
    LastStand,
}

impl Wire for Target {
    fn put(&self, e: &mut Enc) {
        match self {
            Self::Rounds => e.int(0),
            Self::Points => e.int(500),
            Self::LastStand => e.str("lastStand"),
        }
    }
}

fn int(value: &Value, min: u32, max: u32) -> Option<u32> {
    let number = value.as_num()?;
    (number.fract() == 0.0 && (f64::from(min)..=f64::from(max)).contains(&number)).then_some(number as u32)
}

fn target(value: &Value) -> Option<Target> {
    match value {
        Value::Num(0.0) => Some(Target::Rounds),
        Value::Num(500.0) => Some(Target::Points),
        Value::Str(text) if text == "lastStand" => Some(Target::LastStand),
        _ => None,
    }
}

fn options(value: &Value) -> Option<Value> {
    matches!(value, Value::Map(_)).then(|| value.clone())
}

/// One list of settings gives the struct, the partial input, its validation and its encoding.
macro_rules! settings {
    ($($field:ident $key:literal: $type:ty = $parse:expr;)+) => {
        #[derive(Clone, Debug)]
        pub struct Settings { $(pub $field: $type),+ }

        #[derive(Clone, Debug, Default)]
        pub struct Input { $(pub $field: Option<$type>),+ }

        impl Input {
            /// Unknown fields are ignored; a known field with a wrong value refuses the whole input.
            pub fn parse(value: &Value) -> Option<Self> {
                if !matches!(value, Value::Map(_)) {
                    return None;
                }
                Some(Self {
                    $($field: match value.get($key) {
                        None => None,
                        Some(field) => Some(($parse)(field)?),
                    }),+
                })
            }

            pub fn or(self, other: Self) -> Self {
                Self { $($field: self.$field.or(other.$field)),+ }
            }

            pub fn given(&self) -> usize {
                0 $(+ usize::from(self.$field.is_some()))+
            }
        }

        impl From<Settings> for Input {
            fn from(settings: Settings) -> Self {
                Self { $($field: Some(settings.$field)),+ }
            }
        }

        impl Wire for Settings {
            fn put(&self, e: &mut Enc) {
                e.map(|e| { $(e.field($key, &self.$field);)+ });
            }
        }
    };
}

settings! {
    mode "modeId": Mode = |value: &Value| Mode::parse(value.as_str()?);
    max_players "maxPlayers": u32 = |value| int(value, 2, 10);
    turn_timeout "turnTimeoutSec": u32 = |value| int(value, 15, 60);
    target "scoreTarget": Target = target;
    mid_game_join "allowMidGameJoin": bool = Value::as_bool;
    jump_in "jumpInEnabled": bool = Value::as_bool;
    stacking "stackingEnabled": bool = Value::as_bool;
    deflect "deflectEnabled": bool = Value::as_bool;
    teams "teamsEnabled": bool = Value::as_bool;
    challenge "challengeEnabled": bool = Value::as_bool;
    call "callEnabled": bool = Value::as_bool;
    batch "batchEnabled": bool = Value::as_bool;
    shortcuts "keyboardShortcutsEnabled": bool = Value::as_bool;
    absent "absentPlayerAction": Absent = |value: &Value| Absent::parse(value.as_str()?);
    auto_call "autoPlayCallOne": bool = Value::as_bool;
    deck_boxes "deckBoxes": u32 = |value| int(value, 1, 6);
    mode_options "modeOptions": Value = options;
}

impl Settings {
    pub fn merge(input: Input) -> Self {
        let mode = input.mode.unwrap_or(Mode::Standard);
        let target = input.target.unwrap_or(Target::Rounds);
        let chaos = mode == Mode::Chaos;
        // Chaos and Last Stand knock players out one by one, which leaves no pair to win together.
        let teams = input.teams.unwrap_or(false) && !chaos && target != Target::LastStand;
        let mode_options = input.mode_options.unwrap_or(Value::Map(Vec::new()));
        Self {
            mode,
            max_players: if teams { TEAM_PLAYERS as u32 } else { input.max_players.unwrap_or(10) },
            turn_timeout: input.turn_timeout.unwrap_or(30),
            target,
            mid_game_join: input.mid_game_join.unwrap_or(true),
            jump_in: input.jump_in.unwrap_or(false),
            stacking: input.stacking.unwrap_or(false),
            deflect: input.deflect.unwrap_or(false),
            teams,
            challenge: input.challenge.unwrap_or(true),
            call: input.call.unwrap_or(target != Target::LastStand && !chaos),
            batch: input.batch.unwrap_or(false),
            shortcuts: input.shortcuts.unwrap_or(true),
            absent: input.absent.unwrap_or(Absent::Draw),
            auto_call: input.auto_call.unwrap_or(false),
            deck_boxes: input.deck_boxes.unwrap_or(if chaos { 2 } else { 1 }),
            mode_options: if chaos { with_spawn_options(mode_options) } else { mode_options },
        }
    }

    /// The share of Chaos cards the host asked for, or nothing for the fixed deck.
    pub fn chaos_percent(&self) -> Option<u32> {
        let mode = self.mode_options.get(SPAWN_MODE)?.as_str()?;
        (mode == "percentage").then(|| spawn_percent(&self.mode_options))
    }
}

const SPAWN_MODE: &str = "chaosSpecialSpawnMode";
const SPAWN_PERCENT: &str = "chaosSpecialSpawnPercent";

fn spawn_percent(options: &Value) -> u32 {
    let percent = options.get(SPAWN_PERCENT).and_then(Value::as_num).unwrap_or(16.0);
    (percent + 0.5).floor().clamp(0.0, 100.0) as u32
}

fn with_spawn_options(options: Value) -> Value {
    let by_percent = options.get(SPAWN_MODE).and_then(Value::as_str) == Some("percentage");
    let percent = spawn_percent(&options);
    let Value::Map(mut fields) = options else { return options };
    fields.retain(|(name, _)| name != SPAWN_MODE && name != SPAWN_PERCENT);
    fields.push((SPAWN_MODE.to_owned(), Value::Str(if by_percent { "percentage" } else { "fixed" }.to_owned())));
    fields.push((SPAWN_PERCENT.to_owned(), Value::Num(f64::from(percent))));
    Value::Map(fields)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::parse_json;

    fn input(json: &str) -> Option<Input> {
        Input::parse(&parse_json(json).unwrap())
    }

    #[test]
    fn wrong_values_refuse_the_input() {
        for json in [
            "[]",
            "{\"maxPlayers\":11}",
            "{\"maxPlayers\":2.5}",
            "{\"turnTimeoutSec\":14}",
            "{\"scoreTarget\":100}",
            "{\"modeId\":\"other\"}",
            "{\"teamsEnabled\":null}",
            "{\"deckBoxes\":0}",
            "{\"modeOptions\":[]}",
        ] {
            assert!(input(json).is_none(), "{json}");
        }
        assert_eq!(input("{\"unknown\":1,\"batchEnabled\":true}").unwrap().given(), 1);
    }

    #[test]
    fn defaults_follow_the_mode() {
        let chaos =
            Settings::merge(input("{\"modeId\":\"chaos\",\"teamsEnabled\":true,\"modeOptions\":{\"x\":1}}").unwrap());
        assert!(!chaos.call && !chaos.teams && chaos.deck_boxes == 2 && chaos.chaos_percent().is_none());
        assert_eq!(chaos.mode_options.get("x"), Some(&Value::Num(1.0)));
        let teams = Settings::merge(input("{\"teamsEnabled\":true}").unwrap());
        assert!(teams.call && teams.max_players == 4);
        let percent = input(
            "{\"modeId\":\"chaos\",\"modeOptions\":{\"chaosSpecialSpawnMode\":\"percentage\",\"chaosSpecialSpawnPercent\":250}}",
        );
        assert_eq!(Settings::merge(percent.unwrap()).chaos_percent(), Some(100));
    }
}
