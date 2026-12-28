//! Small copyable building blocks of the game: ids, colors, card values and cards.

use crate::wire::{Enc, Wire};
use std::fmt;

/// Text of at most `N` bytes stored in place, so ids are copied instead of allocated.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Inline<const N: usize> {
    len: u8,
    bytes: [u8; N],
}

/// Session ids have 9 characters and bot ids 20.
pub type Id = Inline<23>;

impl<const N: usize> Inline<N> {
    const EMPTY: Self = Self { len: 0, bytes: [0; N] };

    /// Text that is too long becomes empty, which matches no id that exists.
    pub fn new(text: &str) -> Self {
        let mut out = Self::EMPTY;
        if text.len() <= N {
            out.push(text);
        }
        out
    }

    pub fn as_str(&self) -> &str {
        std::str::from_utf8(&self.bytes[..self.len as usize]).unwrap_or("")
    }

    fn push(&mut self, text: &str) {
        let start = self.len as usize;
        self.bytes[start..start + text.len()].copy_from_slice(text.as_bytes());
        self.len += text.len() as u8;
    }

    fn push_number(&mut self, number: u16) {
        if number >= 10 {
            self.push_number(number / 10);
        }
        self.push(DIGITS[(number % 10) as usize]);
    }
}

const DIGITS: [&str; 10] = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

impl<const N: usize> Default for Inline<N> {
    fn default() -> Self {
        Self::EMPTY
    }
}

impl<const N: usize> fmt::Display for Inline<N> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl<const N: usize> fmt::Debug for Inline<N> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}", self.as_str())
    }
}

impl<const N: usize> Wire for Inline<N> {
    fn put(&self, e: &mut Enc) {
        e.str(self.as_str());
    }
}

/// Declares an enum whose variants have a fixed name in the protocol.
macro_rules! names {
    ($(#[$meta:meta])* $name:ident { $($variant:ident = $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, PartialEq, Eq, Debug)]
        #[repr(u8)]
        pub enum $name { $($variant),+ }

        #[allow(dead_code)]
        impl $name {
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            pub const fn name(self) -> &'static str {
                const NAMES: &[&str] = &[$($text),+];
                NAMES[self as usize]
            }

            pub fn parse(text: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|item| item.name() == text)
            }
        }

        impl Wire for $name {
            fn put(&self, e: &mut Enc) {
                e.str(self.name());
            }
        }
    };
}

pub(crate) use names;

names!(Color {
    Red = "red", Yellow = "yellow", Green = "green", Blue = "blue",
    Orange = "orange", Cyan = "cyan", Purple = "purple", Pink = "pink",
});

impl Color {
    pub const LIGHT: [Self; 4] = [Self::Red, Self::Yellow, Self::Green, Self::Blue];
    pub const DARK: [Self; 4] = [Self::Orange, Self::Cyan, Self::Purple, Self::Pink];
}

names!(Side { Light = "light", Dark = "dark" });

impl Side {
    pub const fn other(self) -> Self {
        match self {
            Self::Light => Self::Dark,
            Self::Dark => Self::Light,
        }
    }
}

names!(Mode { Standard = "standard", ZeroSeven = "zeroSeven", Flip = "flip", Chaos = "chaos" });
names!(Avatar {
    Sun = "sun", Moon = "moon", Star = "star", Bolt = "bolt", Leaf = "leaf", Wave = "wave",
    Flame = "flame", Stone = "stone", Comet = "comet", Spark = "spark", Cloud = "cloud", Gem = "gem",
    Crown = "crown", Joker = "joker", Cat = "cat", Fox = "fox", Frog = "frog", Ghost = "ghost",
    Alien = "alien", Dino = "dino", Owl = "owl", Octopus = "octopus", Penguin = "penguin", Panda = "panda",
    Ninja = "ninja", Pirate = "pirate", Wizard = "wizard", Robot = "robot", Dragon = "dragon", Boba = "boba",
});
names!(Emote { Hello = "hello", Nice = "nice", Oops = "oops", Close = "close", Gg = "gg" });
names!(Phase { Lobby = "lobby", Dealing = "dealing", Playing = "playing", RoundEnd = "roundEnd", GameEnd = "gameEnd" });
names!(Role { Player = "player", Waiting = "waiting", Spectator = "spectator" });
names!(Absent { None = "none", Draw = "draw", Autoplay = "autoplay" });
names!(
    /// Cards whose value is a word; numbers are `Val::Num`.
    Special {
        Skip = "skip", Reverse = "reverse", Draw1 = "draw1", Draw2 = "draw2", Draw5 = "draw5", Flip = "flip",
        Wild = "wild", Wild2 = "wild2", Wild3 = "wild3", Wild4 = "wild4", WildColor = "wildColor",
        Flashbang = "flashbang", Throwup = "throwup", Steal = "steal", Favor = "favor", Peek = "peek",
        Timeskip = "timeskip", Nuke = "nuke",
    }
);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Val {
    Num(u8),
    Is(Special),
}

pub const SKIP: Val = Val::Is(Special::Skip);
pub const REVERSE: Val = Val::Is(Special::Reverse);
pub const DRAW1: Val = Val::Is(Special::Draw1);
pub const DRAW2: Val = Val::Is(Special::Draw2);
pub const DRAW5: Val = Val::Is(Special::Draw5);
pub const FLIP: Val = Val::Is(Special::Flip);
pub const WILD: Val = Val::Is(Special::Wild);
pub const WILD2: Val = Val::Is(Special::Wild2);
pub const WILD3: Val = Val::Is(Special::Wild3);
pub const WILD4: Val = Val::Is(Special::Wild4);
pub const WILD_COLOR: Val = Val::Is(Special::WildColor);
pub const THROWUP: Val = Val::Is(Special::Throwup);

impl Val {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Num(number) => DIGITS[number as usize],
            Self::Is(special) => special.name(),
        }
    }

    /// Chaos cards that open an effect; Throw Up is a colored card and not among them.
    pub fn chaos_effect(self) -> Option<Special> {
        use Special::*;
        match self {
            Self::Is(special @ (Flashbang | Steal | Favor | Peek | Timeskip | Nuke)) => Some(special),
            _ => None,
        }
    }

    pub fn needs_color(self) -> bool {
        matches!(self, WILD | WILD2 | WILD3 | WILD4 | WILD_COLOR)
    }

    pub fn is_batchable(self) -> bool {
        self != THROWUP && self.chaos_effect().is_none()
    }

    /// Cards a pending draw penalty can consist of.
    pub fn stack_amount(self) -> Option<u32> {
        match self {
            DRAW1 | WILD_COLOR => Some(1),
            DRAW2 | WILD2 => Some(2),
            WILD3 => Some(3),
            WILD4 => Some(4),
            DRAW5 => Some(5),
            _ => None,
        }
    }
}

impl Wire for Val {
    fn put(&self, e: &mut Enc) {
        match self {
            Self::Num(number) => e.int(i64::from(*number)),
            Self::Is(special) => e.str(special.name()),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Face {
    pub color: Option<Color>,
    pub value: Val,
}

/// Where a card came from. The protocol's text id is derived from this only when it is sent.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct CardId {
    /// Deck index put in front of a Chaos box that was added during a round; 0 for the first boxes.
    pub fresh: u16,
    pub origin: Origin,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Origin {
    Box { chaos: bool, deck: u16, slot: u8 },
    ExtraSpecial { serial: u16, value: Val },
    ExtraNormal { serial: u16, deck: u16, slot: u8 },
    Flip([u8; 12]),
}

pub type CardText = Inline<64>;

pub const BASE64URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Whole groups of three bytes only, which is all that ids and tokens use.
pub fn base64url<const N: usize>(prefix: &str, bytes: &[u8]) -> Inline<N> {
    let mut out = Inline::EMPTY;
    out.push(prefix);
    for group in bytes.as_chunks::<3>().0 {
        let bits = u32::from_be_bytes([0, group[0], group[1], group[2]]);
        for shift in [18, 12, 6, 0] {
            out.bytes[out.len as usize] = BASE64URL[(bits >> shift & 63) as usize];
            out.len += 1;
        }
    }
    out
}

impl CardId {
    pub fn text(self) -> CardText {
        let mut out = CardText::EMPTY;
        if self.fresh > 0 {
            out.push_number(self.fresh);
            out.push("-");
        }
        let slot_text = |out: &mut CardText, chaos: bool, deck: u16, slot: u8| {
            let (label, value, copy) = crate::cards::slot_name(chaos, slot);
            out.push_number(deck);
            for part in ["-", label, "-", value.name(), "-", DIGITS[copy as usize]] {
                out.push(part);
            }
        };
        match self.origin {
            Origin::Box { chaos, deck, slot } => slot_text(&mut out, chaos, deck, slot),
            Origin::ExtraSpecial { serial, value } => {
                out.push("percentage-special-");
                out.push_number(serial);
                out.push("-");
                out.push(value.name());
            }
            Origin::ExtraNormal { serial, deck, slot } => {
                out.push("percentage-normal-");
                out.push_number(serial);
                out.push("-");
                slot_text(&mut out, true, deck, slot);
            }
            Origin::Flip(bytes) => return base64url("flip-", &bytes),
        }
        out
    }
}

impl Wire for CardId {
    fn put(&self, e: &mut Enc) {
        self.text().put(e);
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Card {
    pub id: CardId,
    pub deck: u16,
    pub face: Face,
    /// Only Flip cards have a second face, a visible side and an id for their back.
    pub back: Option<Back>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Back {
    pub side: Side,
    pub hidden: Face,
    pub tracking: [u8; 12],
}

impl Card {
    pub fn color(&self) -> Option<Color> {
        self.face.color
    }

    pub fn value(&self) -> Val {
        self.face.value
    }

    pub fn side(&self) -> Option<Side> {
        self.back.map(|back| back.side)
    }

    pub fn turn_to(&mut self, side: Side) {
        if let Some(back) = &mut self.back
            && back.side != side
        {
            back.side = side;
            std::mem::swap(&mut self.face, &mut back.hidden);
        }
    }

    /// Blocked while a Nuke counts down.
    pub fn is_nuke_blocked(&self) -> bool {
        self.color().is_none() || self.value() == THROWUP
    }

    pub fn label(&self) -> String {
        match self.color() {
            Some(color) => format!("{} {}", color.name(), self.value().name()),
            None => self.value().name().to_owned(),
        }
    }
}

impl Wire for Card {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.field("id", &self.id);
            put_face(e, self.face, self.side());
            e.field("deckIndex", &i64::from(self.deck));
        });
    }
}

pub fn put_face(e: &mut Enc, face: Face, side: Option<Side>) {
    e.field("color", &face.color);
    e.field("value", &face.value);
    e.opt("side", side);
}

pub struct GameError {
    pub code: &'static str,
    pub message: &'static str,
}

pub type Res<T = ()> = Result<T, GameError>;

pub fn fail<T>(code: &'static str, message: &'static str) -> Res<T> {
    Err(GameError { code, message })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn card_ids_read_like_the_protocol_expects() {
        let text = |fresh, origin| CardId { fresh, origin }.text().as_str().to_owned();
        assert_eq!(text(0, Origin::Box { chaos: false, deck: 0, slot: 0 }), "0-red-0-0");
        assert_eq!(text(0, Origin::Box { chaos: false, deck: 12, slot: 107 }), "12-wild-wild4-3");
        assert_eq!(text(3, Origin::Box { chaos: true, deck: 0, slot: 127 }), "3-0-special-nuke-1");
        assert_eq!(
            text(0, Origin::ExtraNormal { serial: 41, deck: 1, slot: 24 }),
            "percentage-normal-41-1-red-draw1-1"
        );
        assert_eq!(text(0, Origin::Flip([0xff; 12])), "flip-________________");
    }

    #[test]
    fn an_id_that_is_too_long_matches_nothing() {
        assert_eq!(Id::new(&"x".repeat(24)).as_str(), "");
        assert_eq!(Id::new("bot-0123456789abcdef").as_str(), "bot-0123456789abcdef");
    }
}
