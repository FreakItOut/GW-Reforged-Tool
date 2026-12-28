//! Minimal HTTP/1.1 request parsing + response writing (std TcpStream only).

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::TcpStream;

use crate::util::url_decode;

pub const MAX_HEADER_BYTES: usize = 64 * 1024;
pub const MAX_BODY_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: String,
    pub target: String,
    pub path: String,
    pub query: Vec<(String, String)>,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

impl HttpRequest {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(&name.to_ascii_lowercase()).map(|s| s.as_str())
    }

    pub fn query_param(&self, name: &str) -> Option<&str> {
        self.query
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    pub fn header_contains_token(&self, name: &str, token: &str) -> bool {
        self.header(name)
            .map(|value| {
                value
                    .split(',')
                    .any(|part| part.trim().eq_ignore_ascii_case(token))
            })
            .unwrap_or(false)
    }

    pub fn body_json(&self) -> Option<serde_json::Value> {
        if self.body.is_empty() {
            return None;
        }
        serde_json::from_slice(&self.body).ok()
    }
}

/// Parse a query string (`a=1&b=two+words`) preserving order.
pub fn parse_query(raw: &str) -> Vec<(String, String)> {
    if raw.is_empty() {
        return Vec::new();
    }
    raw.split('&')
        .filter(|p| !p.is_empty())
        .map(|pair| {
            let mut it = pair.splitn(2, '=');
            let key = url_decode(it.next().unwrap_or(""));
            let value = url_decode(it.next().unwrap_or(""));
            (key, value)
        })
        .collect()
}

/// Parse just the head (method, target, path, query, headers) from bytes; returns the offset where
/// the body begins. Used by both the socket reader and tests.
pub fn parse_request_head(buf: &[u8]) -> Result<(HttpRequest, usize, Option<usize>), String> {
    let header_end = find_header_end(buf).ok_or_else(|| "incomplete headers".to_string())?;
    let head = std::str::from_utf8(&buf[..header_end]).map_err(|_| "headers are not valid UTF-8".to_string())?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next().ok_or_else(|| "missing request line".to_string())?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or_else(|| "missing method".to_string())?.to_ascii_uppercase();
    let target = parts.next().ok_or_else(|| "missing target".to_string())?.to_string();
    let version = parts.next().unwrap_or("HTTP/1.1");
    if !version.starts_with("HTTP/1.") {
        return Err("unsupported HTTP version".to_string());
    }
    let (path, query_raw) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (target.clone(), String::new()),
    };
    let query = parse_query(&query_raw);
    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        } else {
            return Err("malformed header".to_string());
        }
    }
    let content_length = match headers.get("content-length") {
        Some(v) => Some(v.parse::<usize>().map_err(|_| "invalid content-length".to_string())?),
        None => None,
    };
    if let Some(len) = content_length {
        if len > MAX_BODY_BYTES {
            return Err("body too large".to_string());
        }
    }
    let req = HttpRequest {
        method,
        target,
        path,
        query,
        headers,
        body: Vec::new(),
    };
    Ok((req, header_end + 4, content_length))
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

/// Read one HTTP request from a TcpStream. The stream should have a read timeout configured.
pub fn read_request(stream: &mut TcpStream) -> io::Result<HttpRequest> {
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let (mut req, mut body_start, content_length) = loop {
        if let Some(pos) = find_header_end(&buf) {
            if pos > MAX_HEADER_BYTES {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "headers too large"));
            }
            break parse_request_head(&buf[..pos + 4])
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "headers too large"));
        }
        let n = stream.read(&mut tmp)?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "connection closed"));
        }
        buf.extend_from_slice(&tmp[..n]);
    };

    let body_len = content_length.unwrap_or(0);
    if body_len > 0 {
        if buf.len() > body_start {
            let available = &buf[body_start..];
            let take = available.len().min(body_len);
            req.body.extend_from_slice(&available[..take]);
        }
        while req.body.len() < body_len {
            let remaining = body_len - req.body.len();
            let to_read = remaining.min(tmp.len());
            let n = stream.read(&mut tmp[..to_read])?;
            if n == 0 {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated body"));
            }
            req.body.extend_from_slice(&tmp[..n]);
        }
        body_start = body_start.min(req.body.len());
        let _ = body_start;
    }
    Ok(req)
}

pub fn status_text(status: u16) -> &'static str {
    match status {
        101 => "Switching Protocols",
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        426 => "Upgrade Required",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "OK",
    }
}

/// Write a standard JSON response and flush. Always `Content-Type: application/json; charset=utf-8`
/// and `Cache-Control: no-store`; `Connection: close`.
pub fn write_json_response(stream: &mut TcpStream, status: u16, body: &[u8], extra_headers: &[(&str, &str)]) -> io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n",
        status,
        status_text(status),
        body.len()
    );
    for (k, v) in extra_headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

pub fn write_empty_response(stream: &mut TcpStream, status: u16, extra_headers: &[(&str, &str)]) -> io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Length: 0\r\nConnection: close\r\n",
        status,
        status_text(status)
    );
    for (k, v) in extra_headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    stream.flush()
}

pub fn json_bytes(value: &serde_json::Value) -> Vec<u8> {
    serde_json::to_vec(value).unwrap_or_else(|_| b"{\"ok\":false,\"error\":\"serialize_failed\"}".to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_request_line_headers_query_and_body() {
        let raw = b"POST /api/v1/player/build?code=OgNDw%2Fabc&x=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Reforged-Token: abc\r\nContent-Length: 5\r\n\r\nhello";
        let (req, body_start, cl) = parse_request_head(raw).unwrap();
        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/api/v1/player/build");
        assert_eq!(req.query_param("code"), Some("OgNDw/abc"));
        assert_eq!(req.query_param("x"), Some("1"));
        assert_eq!(req.header("x-reforged-token"), Some("abc"));
        assert_eq!(req.header("missing"), None);
        assert_eq!(cl, Some(5));
        assert_eq!(&raw[body_start..body_start + 5], b"hello");
    }

    #[test]
    fn rejects_malformed_or_oversized_requests() {
        assert!(parse_request_head(b"GET / HTTP/1.1\r\nbadheader\r\n\r\n").is_err());
        assert!(parse_request_head(b"GET / HTTP/1.1\r\nContent-Length: nope\r\n\r\n").is_err());
        let too_big = format!("POST / HTTP/1.1\r\nContent-Length: {}\r\n\r\n", MAX_BODY_BYTES + 1);
        assert!(parse_request_head(too_big.as_bytes()).is_err());
        assert!(parse_request_head(b"GET / HTTP/1.1\r\nHost: x\r\n").is_err());
    }

    #[test]
    fn parses_connection_header_tokens() {
        let raw = b"GET /api/v1/ws HTTP/1.1\r\nConnection: keep-alive, Upgrade\r\nUpgrade: websocket\r\n\r\n";
        let (req, _, _) = parse_request_head(raw).unwrap();
        assert!(req.header_contains_token("connection", "upgrade"));
        assert!(!req.header_contains_token("connection", "close"));
        assert_eq!(req.header("upgrade"), Some("websocket"));
    }
}
