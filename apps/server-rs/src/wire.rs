//! MessagePack and JSON, limited to what the CongCard protocol uses.

use std::fmt::Write;
use std::rc::Rc;

pub trait Wire {
    fn put(&self, e: &mut Enc);
}

/// Writes MessagePack. `map` counts its own fields.
#[derive(Default)]
pub struct Enc {
    pub buf: Vec<u8>,
    fields: u32,
}

impl Enc {
    pub fn clear(&mut self) {
        self.buf.clear();
        self.fields = 0;
    }

    pub fn fields(&self) -> u32 {
        self.fields
    }

    pub fn map(&mut self, fill: impl FnOnce(&mut Self)) {
        self.counted(0x80, 0xde, fill);
    }

    /// A list whose length is only known at the end. Every entry starts with `item`.
    pub fn items(&mut self, fill: impl FnOnce(&mut Self)) {
        self.counted(0x90, 0xdc, fill);
    }

    fn counted(&mut self, short: u8, long: u8, fill: impl FnOnce(&mut Self)) {
        let start = self.buf.len();
        self.buf.push(short);
        let outer = std::mem::take(&mut self.fields);
        fill(self);
        let count = std::mem::replace(&mut self.fields, outer);
        if count < 16 {
            self.buf[start] |= count as u8;
        } else {
            self.buf[start] = long;
            self.buf.splice(start + 1..start + 1, (count as u16).to_be_bytes());
        }
    }

    pub fn item(&mut self) {
        self.fields += 1;
    }

    /// Adds a field or an item that is encoded already.
    pub fn raw(&mut self, bytes: &[u8]) {
        self.fields += 1;
        self.buf.extend_from_slice(bytes);
    }

    /// Keeps what `fill` writes only if it returns true.
    pub fn attempt(&mut self, fill: impl FnOnce(&mut Self) -> bool) -> bool {
        let before = (self.buf.len(), self.fields);
        let keep = fill(self);
        if !keep {
            self.buf.truncate(before.0);
            self.fields = before.1;
        }
        keep
    }

    pub fn map_header(&mut self, count: u32) {
        self.buf.push(0xde);
        self.buf.extend_from_slice(&(count as u16).to_be_bytes());
    }

    pub fn list_header(&mut self, count: usize) {
        if count < 16 {
            self.buf.push(0x90 | count as u8);
        } else {
            self.buf.push(0xdc);
            self.buf.extend_from_slice(&(count as u16).to_be_bytes());
        }
    }

    pub fn list<T>(&mut self, items: &[T], mut put: impl FnMut(&mut Self, &T)) {
        self.list_header(items.len());
        for item in items {
            put(self, item);
        }
    }

    pub fn key(&mut self, name: &str) {
        self.fields += 1;
        self.str(name);
    }

    pub fn field(&mut self, name: &str, value: &(impl Wire + ?Sized)) {
        self.key(name);
        value.put(self);
    }

    pub fn opt(&mut self, name: &str, value: Option<impl Wire>) {
        if let Some(value) = value {
            self.field(name, &value);
        }
    }

    pub fn str(&mut self, text: &str) {
        let len = text.len();
        match len {
            0..=31 => self.buf.push(0xa0 | len as u8),
            32..=255 => self.buf.extend_from_slice(&[0xd9, len as u8]),
            256..=65_535 => {
                self.buf.push(0xda);
                self.buf.extend_from_slice(&(len as u16).to_be_bytes());
            }
            _ => {
                self.buf.push(0xdb);
                self.buf.extend_from_slice(&(len as u32).to_be_bytes());
            }
        }
        self.buf.extend_from_slice(text.as_bytes());
    }

    /// Browsers read 64-bit integers as BigInt, so larger numbers travel as doubles.
    pub fn int(&mut self, number: i64) {
        match number {
            -32..=127 => self.buf.push(number as u8),
            128..=255 => self.buf.extend_from_slice(&[0xcc, number as u8]),
            256..=65_535 => {
                self.buf.push(0xcd);
                self.buf.extend_from_slice(&(number as u16).to_be_bytes());
            }
            65_536..=0xffff_ffff => {
                self.buf.push(0xce);
                self.buf.extend_from_slice(&(number as u32).to_be_bytes());
            }
            _ => self.float(number as f64),
        }
    }

    pub fn float(&mut self, number: f64) {
        if number.fract() == 0.0 && (0.0..4_294_967_296.0).contains(&number) {
            return self.int(number as i64);
        }
        self.buf.push(0xcb);
        self.buf.extend_from_slice(&number.to_be_bytes());
    }

    pub fn nil(&mut self) {
        self.buf.push(0xc0);
    }
}

impl Wire for i64 {
    fn put(&self, e: &mut Enc) {
        e.int(*self);
    }
}

impl Wire for u32 {
    fn put(&self, e: &mut Enc) {
        e.int(i64::from(*self));
    }
}

impl Wire for usize {
    fn put(&self, e: &mut Enc) {
        e.int(*self as i64);
    }
}

impl Wire for bool {
    fn put(&self, e: &mut Enc) {
        e.buf.push(if *self { 0xc3 } else { 0xc2 });
    }
}

impl Wire for str {
    fn put(&self, e: &mut Enc) {
        e.str(self);
    }
}

impl<T: Wire + ?Sized> Wire for &T {
    fn put(&self, e: &mut Enc) {
        (**self).put(e);
    }
}

impl<T: Wire> Wire for [T] {
    fn put(&self, e: &mut Enc) {
        e.list(self, |e, item| item.put(e));
    }
}

impl<T: Wire> Wire for Option<T> {
    fn put(&self, e: &mut Enc) {
        match self {
            Some(value) => value.put(e),
            None => e.nil(),
        }
    }
}

/// Anything a client can send.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Undefined,
    Nil,
    Bool(bool),
    Num(f64),
    Str(String),
    Bytes(Vec<u8>),
    List(Vec<Value>),
    Map(Vec<(Rc<str>, Value)>),
}

impl Value {
    /// Fields that are missing and fields that are undefined look the same.
    pub fn get(&self, name: &str) -> Option<&Value> {
        let Self::Map(fields) = self else { return None };
        // The last duplicate wins, as in JavaScript.
        let (_, value) = fields.iter().rev().find(|(key, _)| **key == *name)?;
        (*value != Self::Undefined).then_some(value)
    }

    pub fn as_str(&self) -> Option<&str> {
        if let Self::Str(text) = self { Some(text) } else { None }
    }

    pub fn as_bool(&self) -> Option<bool> {
        if let Self::Bool(value) = self { Some(*value) } else { None }
    }

    pub fn as_num(&self) -> Option<f64> {
        if let Self::Num(number) = self { Some(*number) } else { None }
    }

    /// `Boolean(value)` in JavaScript.
    pub fn truthy(&self) -> bool {
        match self {
            Self::Undefined | Self::Nil => false,
            Self::Bool(value) => *value,
            Self::Num(number) => *number != 0.0 && !number.is_nan(),
            Self::Str(text) => !text.is_empty(),
            _ => true,
        }
    }
}

impl Wire for Value {
    fn put(&self, e: &mut Enc) {
        match self {
            Self::Undefined | Self::Nil => e.nil(),
            Self::Bool(value) => value.put(e),
            Self::Num(number) => e.float(*number),
            Self::Str(text) => e.str(text),
            Self::Bytes(bytes) => {
                e.buf.push(0xc6);
                e.buf.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
                e.buf.extend_from_slice(bytes);
            }
            Self::List(items) => items.as_slice().put(e),
            Self::Map(fields) => e.map(|e| {
                for (name, value) in fields {
                    if *value != Self::Undefined {
                        e.field(name, value);
                    }
                }
            }),
        }
    }
}

const MAX_DEPTH: u32 = 64;
/// Longer lists grow as they are read.
const MAX_RESERVED: usize = 16;

/// Reads MessagePack, including the record extension that msgpackr writes for objects.
pub struct Dec<'a> {
    pub rest: &'a [u8],
    /// The names in the records 0x40 to 0x7f.
    records: [Option<Rc<[Rc<str>]>>; 64],
}

impl<'a> Dec<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self { rest: bytes, records: [const { None }; 64] }
    }

    pub fn value(&mut self) -> Option<Value> {
        self.read(0)
    }

    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (head, tail) = self.rest.split_at_checked(count)?;
        self.rest = tail;
        Some(head)
    }

    fn uint(&mut self, size: usize) -> Option<u64> {
        Some(self.take(size)?.iter().fold(0, |number, byte| number << 8 | u64::from(*byte)))
    }

    fn signed(&mut self, size: usize) -> Option<Value> {
        let unused = 64 - size as u32 * 8;
        Some(Value::Num(((self.uint(size)? << unused) as i64 >> unused) as f64))
    }

    fn text(&mut self, len: usize) -> Option<Value> {
        Some(Value::Str(String::from_utf8_lossy(self.take(len)?).into_owned()))
    }

    fn list(&mut self, count: usize, depth: u32) -> Option<Value> {
        // A false count must not reserve memory.
        let mut items = Vec::with_capacity(count.min(MAX_RESERVED));
        for _ in 0..count {
            items.push(self.read(depth + 1)?);
        }
        Some(Value::List(items))
    }

    fn map(&mut self, count: usize, depth: u32) -> Option<Value> {
        let mut fields = Vec::with_capacity(count.min(MAX_RESERVED));
        for _ in 0..count {
            let key = key_text(self.read(depth + 1)?)?;
            fields.push((key, self.read(depth + 1)?));
        }
        Some(Value::Map(fields))
    }

    fn record(&mut self, id: u8, depth: u32) -> Option<Value> {
        let keys = self.records[usize::from(id & 0x3f)].clone()?;
        let mut fields = Vec::with_capacity(keys.len().min(MAX_RESERVED));
        for key in &*keys {
            fields.push((key.clone(), self.read(depth + 1)?));
        }
        Some(Value::Map(fields))
    }

    fn define_record(&mut self, id: u8, depth: u32) -> Option<Value> {
        let Value::List(keys) = self.read(depth + 1)? else { return None };
        self.records[usize::from(id & 0x3f)] = Some(keys.into_iter().map(key_text).collect::<Option<_>>()?);
        self.record(id, depth)
    }

    fn read(&mut self, depth: u32) -> Option<Value> {
        if depth > MAX_DEPTH {
            return None;
        }
        let token = self.uint(1)? as u8;
        match token {
            0x40..=0x7f if self.records[usize::from(token & 0x3f)].is_some() => self.record(token, depth),
            0x00..=0x7f => Some(Value::Num(f64::from(token))),
            0x80..=0x8f => self.map(usize::from(token & 15), depth),
            0x90..=0x9f => self.list(usize::from(token & 15), depth),
            0xa0..=0xbf => self.text(usize::from(token & 31)),
            0xc0 => Some(Value::Nil),
            0xc2 | 0xc3 => Some(Value::Bool(token == 0xc3)),
            0xc4..=0xc6 => {
                let len = self.uint(1 << (token - 0xc4))? as usize;
                Some(Value::Bytes(self.take(len)?.to_vec()))
            }
            0xca => Some(Value::Num(f64::from(f32::from_bits(self.uint(4)? as u32)))),
            0xcb => Some(Value::Num(f64::from_bits(self.uint(8)?))),
            0xcc..=0xcf => Some(Value::Num(self.uint(1 << (token - 0xcc))? as f64)),
            0xd0..=0xd3 => self.signed(1 << (token - 0xd0)),
            0xd4 => match self.take(2)? {
                [0x72, id] => self.define_record(*id, depth),
                [0, 0] => Some(Value::Undefined),
                _ => None,
            },
            0xd9..=0xdb => {
                let len = self.uint(1 << (token - 0xd9))? as usize;
                self.text(len)
            }
            0xdc | 0xdd => {
                let count = self.uint(2 << (token - 0xdc))? as usize;
                self.list(count, depth)
            }
            0xde | 0xdf => {
                let count = self.uint(2 << (token - 0xde))? as usize;
                self.map(count, depth)
            }
            0xe0..=0xff => Some(Value::Num(f64::from(token as i8))),
            _ => None,
        }
    }
}

fn key_text(key: Value) -> Option<Rc<str>> {
    match key {
        Value::Str(text) => Some(text.into()),
        Value::Num(number) => Some(number.to_string().into()),
        Value::Bool(value) => Some(value.to_string().into()),
        _ => None,
    }
}

pub fn parse_json(text: &str) -> Option<Value> {
    let mut parser = Json { bytes: text.as_bytes(), at: 0 };
    let value = parser.value(0)?;
    parser.space();
    (parser.at == parser.bytes.len()).then_some(value)
}

struct Json<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Json<'_> {
    fn space(&mut self) {
        while matches!(self.bytes.get(self.at), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    fn eat(&mut self, token: &str) -> bool {
        let found = self.bytes[self.at..].starts_with(token.as_bytes());
        if found {
            self.at += token.len();
        }
        found
    }

    fn value(&mut self, depth: u32) -> Option<Value> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.space();
        match self.bytes.get(self.at)? {
            b'{' => {
                let mut fields = Vec::new();
                self.items("{", "}", |parser| {
                    parser.space();
                    let key = parser.string()?;
                    parser.space();
                    if !parser.eat(":") {
                        return None;
                    }
                    fields.push((key.into(), parser.value(depth + 1)?));
                    Some(())
                })?;
                Some(Value::Map(fields))
            }
            b'[' => {
                let mut items = Vec::new();
                self.items("[", "]", |parser| {
                    items.push(parser.value(depth + 1)?);
                    Some(())
                })?;
                Some(Value::List(items))
            }
            b'"' => self.string().map(Value::Str),
            b't' => self.eat("true").then_some(Value::Bool(true)),
            b'f' => self.eat("false").then_some(Value::Bool(false)),
            b'n' => self.eat("null").then_some(Value::Nil),
            _ => self.number(),
        }
    }

    fn items(&mut self, open: &str, close: &str, mut item: impl FnMut(&mut Self) -> Option<()>) -> Option<()> {
        self.eat(open);
        self.space();
        if self.eat(close) {
            return Some(());
        }
        loop {
            item(self)?;
            self.space();
            if self.eat(close) {
                return Some(());
            }
            if !self.eat(",") {
                return None;
            }
        }
    }

    fn number(&mut self) -> Option<Value> {
        let start = self.at;
        while matches!(self.bytes.get(self.at), Some(b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E')) {
            self.at += 1;
        }
        let text = std::str::from_utf8(&self.bytes[start..self.at]).ok()?;
        // Rust also reads "+1", "01", ".5" and "5."; JSON does not.
        let digits = text.strip_prefix('-').unwrap_or(text);
        let whole = digits.find(|c: char| !c.is_ascii_digit()).unwrap_or(digits.len());
        let leading_zero = whole > 1 && digits.starts_with('0');
        let bare_point =
            digits[whole..].strip_prefix('.').is_some_and(|tail| !tail.starts_with(|c: char| c.is_ascii_digit()));
        if whole == 0 || leading_zero || bare_point {
            return None;
        }
        text.parse().ok().map(Value::Num)
    }

    fn string(&mut self) -> Option<String> {
        if !self.eat("\"") {
            return None;
        }
        let mut units: Vec<u16> = Vec::new();
        let mut out = String::new();
        loop {
            let start = self.at;
            while !matches!(self.bytes.get(self.at)?, b'"' | b'\\' | 0..=0x1f) {
                self.at += 1;
            }
            if self.at > start {
                flush_units(&mut units, &mut out);
                out.push_str(std::str::from_utf8(&self.bytes[start..self.at]).ok()?);
            }
            if self.eat("\"") {
                flush_units(&mut units, &mut out);
                return Some(out);
            }
            if !self.eat("\\") {
                return None;
            }
            let escape = *self.bytes.get(self.at)?;
            self.at += 1;
            units.push(match escape {
                b'"' | b'\\' | b'/' => u16::from(escape),
                b'b' => 8,
                b'f' => 12,
                b'n' => 10,
                b'r' => 13,
                b't' => 9,
                b'u' => {
                    let digits = self.bytes.get(self.at..self.at + 4)?;
                    self.at += 4;
                    if !digits.iter().all(u8::is_ascii_hexdigit) {
                        return None;
                    }
                    u16::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()?
                }
                _ => return None,
            });
        }
    }
}

/// Escapes may spell one character as two halves, so they are joined before decoding.
fn flush_units(units: &mut Vec<u16>, out: &mut String) {
    out.extend(char::decode_utf16(units.drain(..)).map(|unit| unit.unwrap_or(char::REPLACEMENT_CHARACTER)));
}

/// A JSON string literal, quotes included.
pub fn json_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\u{0}'..='\u{1f}' => _ = write!(out, "\\u{:04x}", c as u32),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(fields: &[(&str, Value)]) -> Value {
        Value::Map(fields.iter().map(|(key, value)| ((*key).into(), value.clone())).collect())
    }

    #[test]
    fn what_is_written_reads_back() {
        let big = 1_798_336_631_033.0;
        let many =
            Value::Map((0..20).map(|index| (format!("k{index}").into(), Value::Num(f64::from(index)))).collect());
        let value = map(&[
            (
                "numbers",
                Value::List([0.0, 127.0, 128.0, 256.0, 65_536.0, big, -1.0, -33.0, 1.5].map(Value::Num).to_vec()),
            ),
            ("text", Value::Str("é".repeat(200))),
            ("many", many),
            ("none", Value::Nil),
            ("yes", Value::Bool(true)),
        ]);
        let mut e = Enc::default();
        value.put(&mut e);
        assert_eq!(Dec::new(&e.buf).value(), Some(value));
    }

    #[test]
    fn reads_the_records_that_msgpackr_writes() {
        // new Packr().pack({ settings: { a: 1 }, b: undefined })
        let bytes = b"\xd4\x72\x40\x92\xa8settings\xa1b\xd4\x72\x41\x91\xa1a\x01\xd4\x00\x00";
        let value = Dec::new(bytes).value().unwrap();
        assert_eq!(value.get("settings"), Some(&map(&[("a", Value::Num(1.0))])));
        assert_eq!(value.get("b"), None);
        // Without a definition the same byte is a plain number.
        assert_eq!(Dec::new(b"\x40").value(), Some(Value::Num(64.0)));
    }

    #[test]
    fn a_record_defined_again_has_the_new_names() {
        let bytes = b"\x93\xd4\x72\x40\x91\xa1a\x01\xd4\x72\x40\x91\xa1b\x02\x40\x03";
        let last = map(&[("b", Value::Num(3.0))]);
        assert!(matches!(Dec::new(bytes).value(), Some(Value::List(items)) if items[2] == last));
    }

    #[test]
    fn broken_input_is_refused() {
        for bytes in
            [&b""[..], b"\x92\x01", b"\xdd\xff\xff\xff\xff", b"\xa5ab", b"\xc1", b"\xd4\x72\x40\x01", &[0x91; 200]]
        {
            assert_eq!(Dec::new(bytes).value(), None);
        }
        for text in ["", "{bad", "01", "1.", "+1", "[1,]", "{\"a\"}", "\"\u{1}\"", "\"\\x\"", "1 2", "nul"] {
            assert_eq!(parse_json(text), None, "{text}");
        }
        assert_eq!(parse_json(&"[".repeat(10_000)), None);
    }

    #[test]
    fn reads_json() {
        let value = parse_json(" {\"a\": [1, -2.5e1, true, null], \"b\": \"\\ud83d\\ude00\\n\", \"a\": 7} ").unwrap();
        assert_eq!(value.get("a"), Some(&Value::Num(7.0)));
        assert_eq!(value.get("b").and_then(Value::as_str), Some("😀\n"));
        assert_eq!(json_string("a\"\\\n\u{1}"), "\"a\\\"\\\\\\n\\u0001\"");
    }
}
