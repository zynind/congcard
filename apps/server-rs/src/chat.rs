//! Text that players type: names and chat.

use unicode_normalization::UnicodeNormalization;
use unicode_properties::{GeneralCategoryGroup as Group, UnicodeGeneralCategory};

const CHAT_MAX_LENGTH: usize = 100;

/// `\s` in JavaScript, which also decides what `trim` removes.
fn is_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// Control, bidi and zero-width characters, which can hide or reorder text.
fn is_hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

pub fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

pub fn normalize(raw: &str) -> Option<String> {
    let mut spaced = String::with_capacity(raw.len());
    let mut after_space = false;
    for c in raw.nfc() {
        let space = is_space(c);
        if !space {
            spaced.push(c);
        } else if !after_space {
            spaced.push(' ');
        }
        after_space = space;
    }

    let mut text = String::with_capacity(spaced.len());
    let mut marks = 0;
    for c in spaced.chars().filter(|c| !is_hidden(*c)) {
        marks = if c.general_category_group() == Group::Mark { marks + 1 } else { 0 };
        if marks <= 2 {
            text.push(c);
        }
    }

    let text = trim(&text);
    let visible = |c: char| {
        matches!(c.general_category_group(), Group::Letter | Group::Number | Group::Punctuation | Group::Symbol)
    };
    (text.chars().any(visible) && text.chars().count() <= CHAT_MAX_LENGTH).then(|| text.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_text_is_cleaned() {
        assert_eq!(normalize("  halo \n\t dunia  ").as_deref(), Some("halo dunia"));
        assert_eq!(normalize("a\u{202e}b\u{200b}c").as_deref(), Some("abc"));
        assert_eq!(normalize("e\u{301}\u{302}\u{303}\u{304}").as_deref(), Some("é\u{302}\u{303}"));
        assert_eq!(normalize(" \u{200b}\u{feff} "), None);
        assert_eq!(normalize(&"é".repeat(100)).map(|text| text.chars().count()), Some(100));
        assert_eq!(normalize(&"x".repeat(101)), None);
        assert_eq!(utf16_len("a😀"), 3);
    }
}
