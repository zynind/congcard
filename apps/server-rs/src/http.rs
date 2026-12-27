//! The little HTTP/1.1 the server needs: small JSON requests and the upgrade to WebSocket.

use std::borrow::Cow;
use std::fmt::Write;

pub const MAX_BODY: usize = 16 * 1024;
const MAX_HEAD: usize = 16 * 1024;

pub struct Request<'a> {
    pub method: &'a str,
    pub path: &'a str,
    pub query: &'a str,
    pub origin: Option<&'a str>,
    /// First hop of `X-Forwarded-For`.
    pub client: Option<&'a str>,
    /// `Sec-WebSocket-Key` of an upgrade.
    pub upgrade: Option<&'a str>,
    pub keep_alive: bool,
    /// Nothing if it is larger than the server accepts.
    pub body: Option<Cow<'a, [u8]>>,
    pub size: usize,
}

/// Reads the first request, or returns nothing until all of it has arrived. An error is an HTTP status.
pub fn read_request(input: &[u8]) -> Result<Option<Request<'_>>, u16> {
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut parsed = httparse::Request::new(&mut headers);
    let head = match parsed.parse(input) {
        Ok(httparse::Status::Complete(size)) => size,
        Ok(httparse::Status::Partial) if input.len() < MAX_HEAD => return Ok(None),
        Ok(_) | Err(httparse::Error::TooManyHeaders) => return Err(431),
        Err(_) => return Err(400),
    };
    let header = |name: &str| {
        let found = parsed.headers.iter().find(|header| header.name.eq_ignore_ascii_case(name))?;
        Some(std::str::from_utf8(found.value).ok()?.trim()).filter(|value| !value.is_empty())
    };
    let has = |name: &str, word: &str| {
        header(name).is_some_and(|value| value.split(',').any(|item| item.trim().eq_ignore_ascii_case(word)))
    };

    let input = &input[head..];
    let (body, size) = if has("transfer-encoding", "chunked") {
        match read_chunks(input)? {
            Some((body, size)) => (body.map(Cow::Owned), size),
            None => return Ok(None),
        }
    } else {
        match header("content-length").map_or(Ok(0), str::parse).map_err(|_| 400u16)? {
            size if size > MAX_BODY => (None, input.len()),
            size if size > input.len() => return Ok(None),
            size => (Some(Cow::Borrowed(&input[..size])), size),
        }
    };

    let target = parsed.path.unwrap_or("/");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let forwarded = header("x-forwarded-for").and_then(|hops| hops.split(',').next());
    Ok(Some(Request {
        method: parsed.method.unwrap_or(""),
        path,
        query,
        origin: header("origin"),
        client: forwarded.map(str::trim).filter(|client| !client.is_empty()),
        upgrade: if has("upgrade", "websocket") { header("sec-websocket-key") } else { None },
        keep_alive: body.is_some() && parsed.version == Some(1) && !has("connection", "close"),
        body,
        size: head + size,
    }))
}

/// A chunked body and its encoded size. The body is missing if it is too large.
#[allow(clippy::type_complexity)]
fn read_chunks(input: &[u8]) -> Result<Option<(Option<Vec<u8>>, usize)>, u16> {
    let mut body = Vec::new();
    let mut at = 0;
    loop {
        let (start, len) = match httparse::parse_chunk_size(&input[at..]) {
            Ok(httparse::Status::Complete(chunk)) => chunk,
            Ok(httparse::Status::Partial) => return Ok(None),
            Err(_) => return Err(400),
        };
        if len > (MAX_BODY - body.len()) as u64 {
            return Ok(Some((None, input.len())));
        }
        let start = at + start;
        let end = start + len as usize;
        if input.len() < end + 2 {
            return Ok(None);
        }
        body.extend_from_slice(&input[start..end]);
        at = end + 2;
        if len == 0 {
            return Ok(Some((Some(body), at)));
        }
    }
}

pub fn query<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query.split('&').find_map(|pair| pair.strip_prefix(name)?.strip_prefix('=')).filter(|value| !value.is_empty())
}

/// `decodeURIComponent`, which refuses broken escapes.
pub fn percent_decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let Some((byte, tail)) = rest.split_first() {
        rest = tail;
        if *byte != b'%' {
            bytes.push(*byte);
            continue;
        }
        let (code, tail) = rest.split_at_checked(2)?;
        let digit = |byte: u8| char::from(byte).to_digit(16);
        bytes.push((digit(code[0])? * 16 + digit(code[1])?) as u8);
        rest = tail;
    }
    String::from_utf8(bytes).ok()
}

pub const JSON: &str = "application/json;charset=utf-8";
pub const TEXT: &str = "text/plain;charset=utf-8";

pub struct Reply {
    pub status: u16,
    pub content_type: &'static str,
    pub body: String,
}

impl Reply {
    pub fn json(status: u16, body: String) -> Self {
        Self { status, content_type: JSON, body }
    }

    pub fn error(status: u16, code: &str, message: &str) -> Self {
        Self::json(status, format!("{{\"code\":\"{code}\",\"message\":\"{message}\"}}"))
    }

    pub fn not_found() -> Self {
        Self { status: 404, content_type: TEXT, body: "Not Found".to_owned() }
    }

    /// `cors` is missing for a refused origin and holds the origin of a browser that is allowed.
    pub fn render(&self, now: i64, cors: Option<Option<&str>>, keep_alive: bool, with_body: bool) -> String {
        let mut out = String::with_capacity(512 + self.body.len());
        let _ = write!(out, "HTTP/1.1 {} {}\r\n", self.status, reason(self.status));
        if self.status != 204 {
            let _ = write!(out, "Content-Type: {}\r\nContent-Length: {}\r\n", self.content_type, self.body.len());
        }
        if let Some(origin) = cors {
            out.push_str(CORS);
            if let Some(origin) = origin {
                let _ = write!(
                    out,
                    "Access-Control-Allow-Origin: {origin}\r\nAccess-Control-Allow-Credentials: true\r\nVary: Origin\r\n"
                );
            }
        }
        let _ = write!(out, "Date: {}\r\n", http_date(now));
        out.push_str(if keep_alive { "\r\n" } else { "Connection: close\r\n\r\n" });
        if with_body {
            out.push_str(&self.body);
        }
        out
    }
}

const CORS: &str = "Access-Control-Allow-Methods: GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS\r\n\
Access-Control-Allow-Headers: Origin, X-Requested-With, Content-Type, Accept, Authorization\r\n\
Access-Control-Max-Age: 2592000\r\n";

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        // Matchmaking errors of Colyseus have statuses of their own.
        _ => "HM",
    }
}

fn http_date(now: i64) -> String {
    let seconds = now.div_euclid(1000);
    let days = seconds.div_euclid(86_400);
    // Counting from March makes the leap day the last day of a year.
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month + 2) / 5 + 1;
    let year = era * 400 + year_of_era + i64::from(month >= 10);
    const MONTHS: [&str; 12] = ["Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb"];
    const WEEKDAYS: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    let weekday = WEEKDAYS[days.rem_euclid(7) as usize];
    let (hour, minute, second) = (seconds / 3_600 % 24, seconds / 60 % 60, seconds % 60);
    format!("{weekday}, {day:02} {} {year} {hour:02}:{minute:02}:{second:02} GMT", MONTHS[month as usize])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_are_read_once_they_are_complete() {
        let text = b"POST /rooms?a=1&b=2 HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: 1.2.3.4, 5.6.7.8\r\ncontent-length: 2\r\n\r\n{}GET";
        for cut in [0, 10, text.len() - 5] {
            assert!(read_request(&text[..cut]).is_ok_and(|request| request.is_none()));
        }
        let request = read_request(text).unwrap().unwrap();
        assert_eq!((request.method, request.path, request.client), ("POST", "/rooms", Some("1.2.3.4")));
        assert_eq!((query(request.query, "b"), query(request.query, "c")), (Some("2"), None));
        assert_eq!(
            (request.body.as_deref(), request.size, request.keep_alive),
            (Some(&b"{}"[..]), text.len() - 3, true)
        );
    }

    #[test]
    fn chunked_bodies_are_joined() {
        let text = b"POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n";
        assert!(read_request(&text[..text.len() - 1]).is_ok_and(|request| request.is_none()));
        let request = read_request(text).unwrap().unwrap();
        assert_eq!(
            (request.body.as_deref(), request.size, request.keep_alive),
            (Some(&b"abcde"[..]), text.len(), false)
        );
    }

    #[test]
    fn large_and_broken_requests_are_refused() {
        let large = b"POST / HTTP/1.1\r\nContent-Length: 16385\r\n\r\n";
        assert!(read_request(large).unwrap().unwrap().body.is_none());
        let large = b"POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\nffffff\r\n";
        assert!(read_request(large).unwrap().unwrap().body.is_none());
        assert_eq!(read_request(b"nonsense\r\n\r\n").err(), Some(400));
        assert_eq!(read_request(b"POST / HTTP/1.1\r\nContent-Length: -1\r\n\r\n").err(), Some(400));
        let endless = [b"GET / HTTP/1.1\r\nA: ".to_vec(), vec![b'x'; MAX_HEAD]].concat();
        assert_eq!(read_request(&endless).err(), Some(431));
    }

    #[test]
    fn escapes_are_decoded() {
        assert_eq!(percent_decode("a%20%C3%A9").as_deref(), Some("a é"));
        for broken in ["%", "%2", "%zz", "%ff"] {
            assert_eq!(percent_decode(broken), None);
        }
    }

    #[test]
    fn dates_are_in_the_format_of_the_standard() {
        assert_eq!(http_date(784_111_777_000), "Sun, 06 Nov 1994 08:49:37 GMT");
        assert_eq!(http_date(951_782_400_000), "Tue, 29 Feb 2000 00:00:00 GMT");
        assert_eq!(http_date(1_798_336_751_000), "Sun, 27 Dec 2026 01:59:11 GMT");
    }
}
