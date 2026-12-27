//! Decks, and the rules that depend only on a card and the mode.

use crate::rng;
use crate::types::*;

const CHAOS_SPECIALS: [Special; 6] =
    [Special::Flashbang, Special::Steal, Special::Favor, Special::Peek, Special::Timeskip, Special::Nuke];

/// The text between deck index and copy number in a card id, the value, and the copy number.
pub fn slot_name(chaos: bool, slot: u8) -> (&'static str, Val, u8) {
    let actions: &[Val] = if chaos { &[SKIP, REVERSE, DRAW1, THROWUP] } else { &[SKIP, REVERSE, DRAW2] };
    let wilds = if chaos { [WILD, WILD2] } else { [WILD, WILD4] };
    let per_color = 19 + 2 * actions.len() as u8;
    let colored = per_color * 4;
    if slot < colored {
        let label = Color::LIGHT[(slot / per_color) as usize].name();
        return match slot % per_color {
            0 => (label, Val::Num(0), 0),
            number @ 1..=18 => (label, Val::Num(number.div_ceil(2)), (number + 1) % 2),
            action => (label, actions[((action - 19) / 2) as usize], (action - 19) % 2),
        };
    }
    match slot - colored {
        wild @ 0..=7 => ("wild", wilds[(wild / 4) as usize], wild % 4),
        special => ("special", Val::Is(CHAOS_SPECIALS[((special - 8) / 2) as usize]), special % 2),
    }
}

fn box_card(chaos: bool, deck: u16, slot: u8) -> Card {
    let (label, value, _) = slot_name(chaos, slot);
    Card {
        id: CardId { fresh: 0, origin: Origin::Box { chaos, deck, slot } },
        deck,
        face: Face { color: Color::parse(label), value },
        back: None,
    }
}

fn boxes(chaos: bool, count: u16) -> Vec<Card> {
    let size = if chaos { 128 } else { 108 };
    (0..count).flat_map(|deck| (0..size).map(move |slot| box_card(chaos, deck, slot))).collect()
}

pub struct DeckRules {
    pub mode: Mode,
    pub chaos_percent: Option<u32>,
    pub randomize_flip_pairs: bool,
}

pub fn build_deck(rules: &DeckRules, count: u32) -> Vec<Card> {
    let count = count as u16;
    let mut cards = match rules.mode {
        Mode::Standard | Mode::ZeroSeven => boxes(false, count),
        Mode::Flip => (0..count).flat_map(|deck| flip_box(deck, rules.randomize_flip_pairs)).collect(),
        Mode::Chaos => {
            let mut cards = boxes(true, count);
            if let Some(percent) = rules.chaos_percent {
                spread_specials(&mut cards, percent as usize);
            }
            cards
        }
    };
    rng::shuffle(&mut cards);
    cards
}

/// A box added while a round runs, when every card is in somebody's hand.
pub fn fresh_deck(rules: &DeckRules, deck: u16, side: Side) -> Vec<Card> {
    let mut cards = match rules.mode {
        Mode::Standard | Mode::ZeroSeven => (0..108).map(|slot| box_card(false, deck, slot)).collect(),
        Mode::Flip => flip_box(deck, rules.randomize_flip_pairs),
        Mode::Chaos => {
            let mut cards = build_deck(rules, 1);
            for card in &mut cards {
                card.deck = deck;
                card.id.fresh = deck;
            }
            cards
        }
    };
    for card in &mut cards {
        card.turn_to(side);
    }
    rng::shuffle(&mut cards);
    cards
}

/// Swaps cards so that `percent` of the deck are special ones.
fn spread_specials(cards: &mut [Card], percent: usize) {
    let is_special = |card: &Card| card.value() == THROWUP || card.value().chaos_effect().is_some();
    let (special, normal): (Vec<usize>, Vec<usize>) = (0..cards.len()).partition(|index| is_special(&cards[*index]));
    let wanted = (cards.len() * percent + 50) / 100;

    let slots = special.iter().chain(&normal).take(wanted.max(special.len()));
    for (serial, slot) in slots.enumerate() {
        let number = serial as u16;
        let (origin, face) = if serial < wanted {
            let value = if serial % 7 == 0 { THROWUP } else { Val::Is(CHAOS_SPECIALS[serial % 7 - 1]) };
            let color = (value == THROWUP).then(|| Color::LIGHT[serial % 4]);
            (Origin::ExtraSpecial { serial: number, value }, Face { color, value })
        } else {
            let source = cards[normal[serial - wanted]];
            let Origin::Box { deck, slot, .. } = source.id.origin else { unreachable!("only box cards are copied") };
            (Origin::ExtraNormal { serial: number, deck, slot }, source.face)
        };
        cards[*slot].id.origin = origin;
        cards[*slot].face = face;
    }
}

fn flip_box(deck: u16, randomize_pairs: bool) -> Vec<Card> {
    let colored = |colors: [Color; 4], draw: Val| {
        colors.into_iter().flat_map(move |color| {
            let numbers = (0..19u8).map(|slot| Val::Num(slot.div_ceil(2)));
            let actions = [SKIP, SKIP, REVERSE, REVERSE, draw, draw, FLIP, FLIP];
            numbers.chain(actions).map(move |value| Face { color: Some(color), value })
        })
    };
    let wilds = |other: Val| [WILD, other].repeat(4).into_iter().map(|value| Face { color: None, value });
    let light: Vec<Face> = colored(Color::LIGHT, DRAW2).chain(wilds(WILD3)).collect();
    let mut dark: Vec<Face> = colored(Color::DARK, DRAW5).chain(wilds(WILD_COLOR)).collect();

    if randomize_pairs {
        // A light Flip never hides a dark Flip or Wild; everything else pairs up freely.
        let is_safe = |face: &Face| face.color.is_some() && face.value != FLIP;
        let (mut safe, unsafe_faces): (Vec<Face>, Vec<Face>) = dark.iter().partition(|face| is_safe(face));
        rng::shuffle(&mut safe);
        let mut rest = safe.split_off(8);
        rest.extend(unsafe_faces);
        rng::shuffle(&mut rest);
        let (mut safe, mut rest) = (safe.into_iter(), rest.into_iter());
        dark = light.iter().filter_map(|face| if face.value == FLIP { safe.next() } else { rest.next() }).collect();
    }

    light
        .into_iter()
        .zip(dark)
        .map(|(face, hidden)| Card {
            id: CardId { fresh: 0, origin: Origin::Flip(rng::card_id()) },
            deck,
            face,
            back: Some(Back { side: Side::Light, hidden, tracking: rng::card_id() }),
        })
        .collect()
}

pub fn hand_size(mode: Mode) -> usize {
    if mode == Mode::Chaos { 10 } else { 7 }
}

pub fn is_playable(mode: Mode, card: &Card, active: Color, top: &Card) -> bool {
    let after_chaos_card = mode == Mode::Chaos && top.color().is_none() && top.value().chaos_effect().is_some();
    card.color().is_none() || after_chaos_card || card.color() == Some(active) || card.value() == top.value()
}

pub enum Points {
    Number(u32),
    Action(u32),
    Wild(u32),
}

pub fn points(mode: Mode, value: Val) -> Points {
    match (mode, value) {
        (_, Val::Num(number)) => Points::Number(u32::from(number)),
        (Mode::Flip, WILD) => Points::Wild(40),
        (Mode::Flip, WILD3) => Points::Wild(50),
        (Mode::Flip, WILD_COLOR) => Points::Wild(60),
        (Mode::Flip, DRAW1) => Points::Action(10),
        (Mode::Standard | Mode::ZeroSeven, WILD | WILD4) => Points::Wild(50),
        (Mode::Chaos, WILD | WILD2) => Points::Wild(50),
        (Mode::Chaos, value) if value.chaos_effect().is_some() => Points::Wild(50),
        _ => Points::Action(20),
    }
}

#[cfg(all(test, not(feature = "replay")))]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn deck(mode: Mode, chaos_percent: Option<u32>, count: u32) -> Vec<Card> {
        build_deck(&DeckRules { mode, chaos_percent, randomize_flip_pairs: true }, count)
    }

    #[test]
    fn decks_have_the_printed_number_of_cards_and_unique_ids() {
        for (mode, size) in [(Mode::Standard, 108), (Mode::ZeroSeven, 108), (Mode::Flip, 116), (Mode::Chaos, 128)] {
            let cards = deck(mode, None, 3);
            assert_eq!(cards.len(), size * 3);
            let ids: HashSet<String> = cards.iter().map(|card| card.id.text().to_string()).collect();
            assert_eq!(ids.len(), cards.len());
        }
    }

    #[test]
    fn a_box_holds_the_printed_cards() {
        let count =
            |cards: &[Card], color, value| cards.iter().filter(|card| card.face == Face { color, value }).count();
        for mode in [Mode::Standard, Mode::ZeroSeven] {
            let cards = deck(mode, None, 1);
            for color in Color::LIGHT.map(Some) {
                assert_eq!(count(&cards, color, Val::Num(0)), 1);
                let pairs = (1..=9).map(Val::Num).chain([SKIP, REVERSE, DRAW2]);
                assert!(pairs.into_iter().all(|value| count(&cards, color, value) == 2));
            }
            assert_eq!((count(&cards, None, WILD), count(&cards, None, WILD4)), (4, 4));
        }

        let chaos = deck(Mode::Chaos, None, 1);
        for color in Color::LIGHT.map(Some) {
            assert_eq!(count(&chaos, color, Val::Num(0)), 1);
            let pairs = (1..=9).map(Val::Num).chain([SKIP, REVERSE, DRAW1, THROWUP]);
            assert!(pairs.into_iter().all(|value| count(&chaos, color, value) == 2));
        }
        assert_eq!((count(&chaos, None, WILD), count(&chaos, None, WILD2)), (4, 4));
        assert!(CHAOS_SPECIALS.iter().all(|special| count(&chaos, None, Val::Is(*special)) == 2));

        let mut flip = deck(Mode::Flip, None, 1);
        for (side, colors, draw, wild) in
            [(Side::Light, Color::LIGHT, DRAW2, WILD3), (Side::Dark, Color::DARK, DRAW5, WILD_COLOR)]
        {
            flip.iter_mut().for_each(|card| card.turn_to(side));
            for color in colors.map(Some) {
                assert_eq!(count(&flip, color, Val::Num(0)), 1);
                let pairs = (1..=9).map(Val::Num).chain([SKIP, REVERSE, draw, FLIP]);
                assert!(pairs.into_iter().all(|value| count(&flip, color, value) == 2));
            }
            assert_eq!((count(&flip, None, WILD), count(&flip, None, wild)), (4, 4));
        }
    }

    #[test]
    fn flip_sides_belong_together_unless_they_are_mixed() {
        let rules = DeckRules { mode: Mode::Flip, chaos_percent: None, randomize_flip_pairs: false };
        for card in build_deck(&rules, 1) {
            let hidden = card.back.unwrap().hidden;
            let position = |colors: [Color; 4], face: Face| colors.iter().position(|color| face.color == Some(*color));
            assert_eq!(position(Color::LIGHT, card.face), position(Color::DARK, hidden));
            let expected = match card.value() {
                DRAW2 => DRAW5,
                WILD3 => WILD_COLOR,
                value => value,
            };
            assert_eq!(hidden.value, expected);
        }
        let is_mixed = |card: &Card| card.back.unwrap().hidden.color.is_none() != card.color().is_none();
        assert!(deck(Mode::Flip, None, 1).iter().any(is_mixed));
    }

    #[test]
    fn a_fresh_box_has_its_own_ids_and_lies_on_the_side_in_play() {
        for mode in [Mode::Standard, Mode::ZeroSeven, Mode::Flip, Mode::Chaos] {
            let rules = DeckRules { mode, chaos_percent: Some(30), randomize_flip_pairs: false };
            let cards = [build_deck(&rules, 2), fresh_deck(&rules, 2, Side::Dark)].concat();
            let ids: HashSet<String> = cards.iter().map(|card| card.id.text().to_string()).collect();
            assert_eq!(ids.len(), cards.len(), "{}", mode.name());
            assert!(cards.iter().rev().take(100).all(|card| card.deck == 2));
            let side = (mode == Mode::Flip).then_some(Side::Dark);
            assert_eq!(cards.last().unwrap().side(), side);
        }
    }

    #[test]
    fn a_light_flip_never_hides_a_dark_flip_or_wild() {
        for _ in 0..50 {
            for card in deck(Mode::Flip, None, 1).iter().filter(|card| card.value() == FLIP) {
                let hidden = card.back.unwrap().hidden;
                assert!(hidden.color.is_some() && hidden.value != FLIP);
            }
        }
    }

    #[test]
    fn the_share_of_special_cards_is_exact() {
        for percent in [0, 1, 15, 16, 50, 100] {
            let cards = deck(Mode::Chaos, Some(percent), 2);
            let special = cards.iter().filter(|card| !card.value().is_batchable()).count();
            assert_eq!(special, (256 * percent as usize + 50) / 100, "{percent}%");
            let of_a_kind = |value| cards.iter().filter(|card| card.value() == value).count();
            let kinds = CHAOS_SPECIALS.map(|special| of_a_kind(Val::Is(special)));
            let (least, most) = (kinds.iter().min().unwrap(), kinds.iter().max().unwrap());
            assert!(most - least <= 1 && of_a_kind(THROWUP).abs_diff(*most) <= 1, "{percent}%");
        }
    }
}
