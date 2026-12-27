//! WebSocket frames (RFC 6455) and the Colyseus messages inside them.

use crate::types::Id;
use crate::wire::{Enc, Wire};

pub const MAX_MESSAGE: usize = 64 * 1024;

const BINARY: u8 = 2;
pub const CLOSE: u8 = 8;
pub const PING: u8 = 9;
pub const PONG: u8 = 10;

/// First byte of a Colyseus message.
pub mod protocol {
    pub const JOIN_ROOM: u8 = 10;
    pub const ERROR: u8 = 11;
    pub const LEAVE_ROOM: u8 = 12;
    pub const ROOM_DATA: u8 = 13;
    pub const PING: u8 = 18;
    /// The upper bits carry modifiers that this server has no use for.
    pub const CODE_MASK: u8 = 0x1f;
}

/// Why a connection was closed.
pub mod close {
    pub const NORMAL: u16 = 1000;
    pub const PROTOCOL_ERROR: u16 = 1002;
    pub const TOO_BIG: u16 = 1009;
    pub const CONSENTED: u16 = 4000;
    pub const SERVER_SHUTDOWN: u16 = 4001;
    pub const WITH_ERROR: u16 = 4002;
    pub const FAILED_TO_RECONNECT: u16 = 4003;
}

pub struct Frame<'a> {
    pub is_last: bool,
    pub opcode: u8,
    pub payload: &'a [u8],
    /// Bytes the frame took up in the input.
    pub size: usize,
}

impl Frame<'_> {
    pub fn is_control(&self) -> bool {
        self.opcode >= CLOSE
    }
}

/// Reads and unmasks the first frame, or returns nothing until all of it has arrived.
pub fn read_frame(input: &mut [u8]) -> Result<Option<Frame<'_>>, u16> {
    let [first, second, ..] = *input else { return Ok(None) };
    let (is_last, opcode) = (first & 0x80 != 0, first & 0x0f);
    let is_control = opcode >= CLOSE;
    let known = matches!(opcode, 0..=2 | CLOSE..=PONG);
    if first & 0x70 != 0 || second & 0x80 == 0 || !known || (is_control && (!is_last || second & 0x7f > 125)) {
        return Err(close::PROTOCOL_ERROR);
    }
    let start = match second & 0x7f {
        126 => 4,
        127 => 10,
        _ => 2,
    };
    let Some(long) = input.get(2..start) else { return Ok(None) };
    let len = if long.is_empty() {
        usize::from(second & 0x7f)
    } else {
        long.iter().fold(0, |len, byte| len << 8 | usize::from(*byte))
    };
    if len > MAX_MESSAGE {
        return Err(close::TOO_BIG);
    }
    let size = start + 4 + len;
    let Some(frame) = input.get_mut(start..size) else { return Ok(None) };
    let (mask, payload) = frame.split_at_mut(4);
    for (index, byte) in payload.iter_mut().enumerate() {
        *byte ^= mask[index & 3];
    }
    Ok(Some(Frame { is_last, opcode, payload, size }))
}

/// The longest header of a frame that is not masked.
const HEAD: usize = 10;

/// One outgoing frame. The header goes in front once the length is known.
#[derive(Default)]
pub struct Message {
    e: Enc,
}

impl Message {
    fn build(&mut self, opcode: u8, fill: impl FnOnce(&mut Enc)) -> &[u8] {
        self.e.clear();
        self.e.buf.resize(HEAD, 0);
        fill(&mut self.e);
        let buf = &mut self.e.buf;
        let len = buf.len() - HEAD;
        let start = match len {
            0..126 => HEAD - 2,
            126..65_536 => HEAD - 4,
            _ => 0,
        };
        buf[start] = 0x80 | opcode;
        match HEAD - start {
            2 => buf[start + 1] = len as u8,
            4 => {
                buf[start + 1] = 126;
                buf[start + 2..HEAD].copy_from_slice(&(len as u16).to_be_bytes());
            }
            _ => {
                buf[start + 1] = 127;
                buf[start + 2..HEAD].copy_from_slice(&(len as u64).to_be_bytes());
            }
        }
        &buf[start..]
    }

    /// Room data of a named type.
    pub fn data(&mut self, kind: &str, fill: impl FnOnce(&mut Enc)) -> &[u8] {
        self.build(BINARY, |e| {
            e.buf.push(protocol::ROOM_DATA);
            e.str(kind);
            e.map(fill);
        })
    }

    /// Tells the client that it has a seat. There is no shared state, so no serializer and no handshake.
    pub fn joined(&mut self, token: Id) -> &[u8] {
        self.build(BINARY, |e| {
            e.buf.push(protocol::JOIN_ROOM);
            for text in [token.as_str(), "none"] {
                e.buf.push(text.len() as u8);
                e.buf.extend_from_slice(text.as_bytes());
            }
            e.buf.push(0);
        })
    }

    pub fn error(&mut self, code: u16, text: &str) -> &[u8] {
        self.build(BINARY, |e| {
            e.buf.push(protocol::ERROR);
            // Colyseus numbers look like MessagePack but are little-endian.
            match code {
                0..128 => e.buf.push(code as u8),
                _ => {
                    e.buf.push(0xcd);
                    e.buf.extend_from_slice(&code.to_le_bytes());
                }
            }
            text.put(e);
        })
    }

    pub fn byte(&mut self, byte: u8) -> &[u8] {
        self.build(BINARY, |e| e.buf.push(byte))
    }

    pub fn control(&mut self, opcode: u8, payload: &[u8]) -> &[u8] {
        self.build(opcode, |e| e.buf.extend_from_slice(payload))
    }
}

/// The answer to `Sec-WebSocket-Key`.
pub fn accept_key(key: &str) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut sha = sha1_smol::Sha1::from(key.as_bytes());
    sha.update(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    // 20 bytes leave a last group of two, padded to three.
    let mut bytes = [0; 21];
    bytes[..20].copy_from_slice(&sha.digest().bytes());
    let mut text = String::with_capacity(28);
    for group in bytes.chunks(3) {
        let bits = u32::from_be_bytes([0, group[0], group[1], group[2]]);
        text.extend([18, 12, 6, 0].map(|shift| char::from(LETTERS[(bits >> shift & 63) as usize])));
    }
    text.replace_range(27.., "=");
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn masked(first: u8, payload: &[u8]) -> Vec<u8> {
        let mut frame = vec![first];
        match payload.len() {
            len @ 0..126 => frame.push(0x80 | len as u8),
            len @ 126..=0xffff => {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(len as u16).to_be_bytes());
            }
            len => {
                frame.push(0x80 | 127);
                frame.extend_from_slice(&(len as u64).to_be_bytes());
            }
        }
        let mask = [1, 2, 3, 4];
        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().enumerate().map(|(index, byte)| byte ^ mask[index & 3]));
        frame
    }

    #[test]
    fn frames_are_read_once_they_are_complete() {
        for payload in [&b""[..], b"hello", &[7; 126], &[9; 5_000], &[1; MAX_MESSAGE]] {
            let mut bytes = masked(0x82, payload);
            for cut in [0, 1, 2, 5, bytes.len() - 1] {
                assert!(read_frame(&mut bytes[..cut].to_vec()).is_ok_and(|frame| frame.is_none()));
            }
            let size = bytes.len();
            bytes.extend_from_slice(b"next");
            let frame = read_frame(&mut bytes).unwrap().unwrap();
            assert_eq!((frame.is_last, frame.opcode, frame.payload, frame.size), (true, 2, payload, size));
        }
    }

    #[test]
    fn broken_frames_are_refused() {
        let unmasked = [0x82, 0x01, 0x00];
        let fragmented_ping = masked(0x09, b"");
        let unknown = masked(0x83, b"");
        let reserved = masked(0xc2, b"");
        for mut bytes in [unmasked.to_vec(), fragmented_ping, unknown, reserved] {
            assert_eq!(read_frame(&mut bytes).err(), Some(close::PROTOCOL_ERROR));
        }
        assert_eq!(read_frame(&mut [0x82, 0xff, 0, 0, 0, 0, 0, 1, 0, 1]).err(), Some(close::TOO_BIG));
    }

    #[test]
    fn headers_fit_the_length() {
        let mut message = Message::default();
        assert_eq!(message.byte(18), [0x82, 1, 18]);
        assert_eq!(message.control(CLOSE, &4000u16.to_be_bytes()), [0x88, 2, 0x0f, 0xa0]);
        assert_eq!(message.control(BINARY, &[0; 200])[..4], [0x82, 126, 0, 200]);
        assert_eq!(message.control(BINARY, &[0; 70_000])[..10], [0x82, 127, 0, 0, 0, 0, 0, 1, 0x11, 0x70]);
    }

    #[test]
    fn answers_the_handshake_of_the_standard() {
        assert_eq!(accept_key("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }
}
