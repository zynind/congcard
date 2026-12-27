//! Open connections and the bytes that wait for them.

use crate::types::Id;
use crate::ws::{self, Message, close};
use mio::net::TcpStream;
use slab::Slab;
use std::io::{ErrorKind, Read, Write};
use std::net::Shutdown;

/// A client this far behind has stopped reading.
const MAX_WAITING: usize = 1024 * 1024;
/// Time for the other side to finish a connection that this side has closed.
const CLOSE_MS: i64 = 3_000;
const HTTP_IDLE_MS: i64 = 10_000;
const SOCKET_IDLE_MS: i64 = 120_000;
/// A quiet client is asked for a sign of life well before it counts as gone.
const PING_AFTER_MS: i64 = 60_000;
const PROBE_MS: i64 = 1_000;

pub enum Kind {
    Http,
    /// A place in a room: the room and the session.
    Seat(Id, Id),
    /// Measures latency without joining a room.
    Probe,
    /// Closed by this side.
    Closing,
}

pub struct Conn {
    pub stream: TcpStream,
    pub kind: Kind,
    /// Start of a request or frame that is not complete.
    pub input: Vec<u8>,
    /// Parts of a fragmented message.
    pub parts: Option<Vec<u8>>,
    output: Vec<u8>,
    /// Keeps output back until the client says that it has joined.
    held: bool,
    /// Collects the answers to everything that arrived together, so that they leave together.
    corked: bool,
    /// The connection is broken and about to be removed.
    failed: bool,
    /// When the last bytes arrived, or when this side closed the connection.
    pub seen: i64,
    pinged: bool,
}

impl Conn {
    pub fn is_open(&self) -> bool {
        !self.failed && !matches!(self.kind, Kind::Closing)
    }

    pub fn read(&mut self, buffer: &mut [u8]) -> Received {
        loop {
            return match self.stream.read(buffer) {
                Ok(0) => Received::End,
                Ok(count) => Received::Bytes(count),
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) if error.kind() == ErrorKind::WouldBlock => Received::Nothing,
                Err(_) => Received::End,
            };
        }
    }

    /// Returns whether the connection still works.
    fn send(&mut self, mut bytes: &[u8]) -> bool {
        if self.output.is_empty() && !self.held && !self.corked {
            match write(&mut self.stream, bytes) {
                Some(count) => bytes = &bytes[count..],
                None => return false,
            }
        }
        self.output.extend_from_slice(bytes);
        self.output.len() <= MAX_WAITING
    }

    fn flush(&mut self) -> bool {
        if self.held || self.corked || self.failed || self.output.is_empty() {
            return true;
        }
        let Some(count) = write(&mut self.stream, &self.output) else { return false };
        self.output.drain(..count);
        if self.output.is_empty() {
            self.output = Vec::new();
            if !self.is_open() {
                let _ = self.stream.shutdown(Shutdown::Write);
            }
        }
        true
    }
}

pub enum Received {
    Bytes(usize),
    Nothing,
    End,
}

/// Writes as much as the socket takes; nothing if the connection is broken.
fn write(stream: &mut TcpStream, bytes: &[u8]) -> Option<usize> {
    let mut count = 0;
    while count < bytes.len() {
        match stream.write(&bytes[count..]) {
            Ok(0) => return None,
            Ok(written) => count += written,
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(error) if error.kind() == ErrorKind::WouldBlock => break,
            Err(_) => return None,
        }
    }
    Some(count)
}

#[derive(Default)]
pub struct Net {
    pub conns: Slab<Conn>,
    /// Connections that failed while something was sent to them.
    pub broken: Vec<usize>,
    message: Message,
}

impl Net {
    pub fn open(&mut self, stream: TcpStream, now: i64) -> usize {
        self.conns.insert(Conn {
            stream,
            kind: Kind::Http,
            input: Vec::new(),
            parts: None,
            output: Vec::new(),
            held: false,
            corked: false,
            failed: false,
            seen: now,
            pinged: false,
        })
    }

    pub fn send(&mut self, key: usize, bytes: &[u8]) {
        if let Some(conn) = self.conns.get_mut(key)
            && conn.is_open()
            && !conn.send(bytes)
        {
            self.fail(key);
        }
    }

    pub fn send_with(&mut self, key: usize, build: impl FnOnce(&mut Message) -> &[u8]) {
        let mut message = std::mem::take(&mut self.message);
        self.send(key, build(&mut message));
        self.message = message;
    }

    pub fn flush(&mut self, key: usize) {
        if self.conns.get_mut(key).is_some_and(|conn| !conn.flush()) {
            self.fail(key);
        }
    }

    /// Has a connection removed at the end of this turn; nothing is sent to it any more.
    pub fn fail(&mut self, key: usize) {
        if let Some(conn) = self.conns.get_mut(key)
            && !conn.failed
        {
            conn.failed = true;
            conn.output = Vec::new();
            self.broken.push(key);
        }
    }

    /// Sends what was collected since `cork(key, true)` when called with `false`.
    pub fn cork(&mut self, key: usize, corked: bool) {
        if let Some(conn) = self.conns.get_mut(key) {
            conn.corked = corked;
        }
        self.flush(key);
    }

    /// Everything sent from now on waits until `release`.
    pub fn hold(&mut self, key: usize) {
        self.cork(key, false);
        if let Some(conn) = self.conns.get_mut(key) {
            conn.held = true;
        }
    }

    pub fn release(&mut self, key: usize) {
        if let Some(conn) = self.conns.get_mut(key) {
            conn.held = false;
        }
        self.flush(key);
    }

    pub fn is_held(&self, key: usize) -> bool {
        self.conns.get(key).is_some_and(|conn| conn.held)
    }

    /// Says goodbye and leaves the rest to the other side. The room, if any, is not told.
    pub fn close(&mut self, key: usize, code: u16, now: i64) {
        self.release(key);
        self.send_with(key, |message| message.control(ws::CLOSE, &code.to_be_bytes()));
        self.finish(key, now);
    }

    /// Ends a connection once its output is gone.
    pub fn finish(&mut self, key: usize, now: i64) {
        if let Some(conn) = self.conns.get_mut(key) {
            conn.kind = Kind::Closing;
            conn.seen = now;
            if conn.output.is_empty() {
                let _ = conn.stream.shutdown(Shutdown::Write);
            }
        }
    }

    /// Checks for silence once a second.
    pub fn sweep(&mut self, now: i64) {
        for key in 0..self.conns.capacity() {
            let Some(conn) = self.conns.get_mut(key) else { continue };
            let silence = now - conn.seen;
            match conn.kind {
                Kind::Probe if silence >= PROBE_MS => self.close(key, close::NORMAL, now),
                Kind::Http if silence >= HTTP_IDLE_MS => self.fail(key),
                Kind::Closing if silence >= CLOSE_MS => self.fail(key),
                Kind::Seat(..) if silence >= SOCKET_IDLE_MS => self.fail(key),
                Kind::Seat(..) => {
                    let ask = silence >= PING_AFTER_MS;
                    let has_asked = std::mem::replace(&mut conn.pinged, ask);
                    if ask && !has_asked {
                        self.send_with(key, |message| message.control(ws::PING, b""));
                    }
                }
                _ => {}
            }
        }
    }
}
