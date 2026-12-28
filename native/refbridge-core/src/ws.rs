//! RFC6455 WebSocket framing (text frames, ping/pong, close) and handshake helpers.

use std::io::{self, Read};
use std::net::TcpStream;

pub const OP_TEXT: u8 = 0x1;
pub const OP_CLOSE: u8 = 0x8;
pub const OP_PING: u8 = 0x9;
pub const OP_PONG: u8 = 0xA;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsMessage {
    Text(String),
    Ping(Vec<u8>),
    Pong(Vec<u8>),
    Close,
    /// Protocol/UTF-8 malformed frame: caller ignores it (no crash).
    Ignored,
}

/// Build an unmasked server→client frame.
pub fn encode_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 10);
    out.push(0x80 | (opcode & 0x0f));
    let len = payload.len();
    if len < 126 {
        out.push(len as u8);
    } else if len <= u16::MAX as usize {
        out.push(126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    out.extend_from_slice(payload);
    out
}

pub fn encode_text(text: &str) -> Vec<u8> {
    encode_frame(OP_TEXT, text.as_bytes())
}

pub fn encode_pong(payload: &[u8]) -> Vec<u8> {
    encode_frame(OP_PONG, payload)
}

pub fn encode_ping(payload: &[u8]) -> Vec<u8> {
    encode_frame(OP_PING, payload)
}

pub fn encode_close() -> Vec<u8> {
    encode_frame(OP_CLOSE, &1000u16.to_be_bytes())
}

/// Parse one frame from `buf`; returns (message, consumed bytes) or None when more data is needed.
pub fn parse_frame(buf: &[u8]) -> Option<(WsMessage, usize)> {
    if buf.len() < 2 {
        return None;
    }
    let b0 = buf[0];
    let b1 = buf[1];
    let opcode = b0 & 0x0f;
    let masked = (b1 & 0x80) != 0;
    let mut len = (b1 & 0x7f) as usize;
    let mut offset = 2usize;
    if len == 126 {
        if buf.len() < offset + 2 {
            return None;
        }
        len = u16::from_be_bytes([buf[offset], buf[offset + 1]]) as usize;
        offset += 2;
    } else if len == 127 {
        if buf.len() < offset + 8 {
            return None;
        }
        let mut arr = [0u8; 8];
        arr.copy_from_slice(&buf[offset..offset + 8]);
        let big = u64::from_be_bytes(arr);
        if big > 16 * 1024 * 1024 {
            return Some((WsMessage::Close, buf.len()));
        }
        len = big as usize;
        offset += 8;
    }
    let mask = if masked {
        if buf.len() < offset + 4 {
            return None;
        }
        let key = [buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]];
        offset += 4;
        Some(key)
    } else {
        None
    };
    if buf.len() < offset + len {
        return None;
    }
    let mut payload = buf[offset..offset + len].to_vec();
    if let Some(key) = mask {
        for (i, byte) in payload.iter_mut().enumerate() {
            *byte ^= key[i % 4];
        }
    }
    let consumed = offset + len;
    // Control frames must not be fragmented; ignore malformed unexpectedly large control frames.
    let fin = (b0 & 0x80) != 0;
    let msg = match opcode {
        OP_TEXT => {
            if !fin {
                WsMessage::Ignored
            } else {
                match String::from_utf8(payload) {
                    Ok(text) => WsMessage::Text(text),
                    Err(_) => WsMessage::Ignored,
                }
            }
        }
        OP_CLOSE => WsMessage::Close,
        OP_PING => WsMessage::Ping(payload),
        OP_PONG => WsMessage::Pong(payload),
        _ => WsMessage::Ignored,
    };
    Some((msg, consumed))
}

/// Maximum accepted client frame payload (16 MB) plus framing headroom.
pub const MAX_CLIENT_FRAME_BYTES: usize = 16 * 1024 * 1024;
const MAX_CLIENT_BUFFER_BYTES: usize = MAX_CLIENT_FRAME_BYTES + 64;

/// Incremental buffered WebSocket frame reader. Partial bytes stay in `buf` across read timeouts
/// (`WouldBlock`/`TimedOut`), so a frame split by the socket timeout is never desynchronised.
/// Returns `Ok(None)` when the timeout elapsed without a complete frame.
pub fn read_frame_buffered<R: Read>(reader: &mut R, buf: &mut Vec<u8>) -> io::Result<Option<WsMessage>> {
    loop {
        if let Some((msg, consumed)) = parse_frame(buf) {
            let used = consumed.min(buf.len());
            buf.drain(..used);
            return Ok(Some(msg));
        }
        if buf.len() > MAX_CLIENT_BUFFER_BYTES {
            buf.clear();
            return Ok(Some(WsMessage::Close));
        }
        let mut chunk = [0u8; 4096];
        match reader.read(&mut chunk) {
            Ok(0) => {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "websocket stream closed"));
            }
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > MAX_CLIENT_BUFFER_BYTES {
                    buf.clear();
                    return Ok(Some(WsMessage::Close));
                }
            }
            Err(err) if err.kind() == io::ErrorKind::WouldBlock || err.kind() == io::ErrorKind::TimedOut => {
                return Ok(None);
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        }
    }
}

/// Read one client frame from a blocking stream (with timeout configured by caller).
/// Kept for tests/helpers; the server uses `read_frame_buffered` to preserve partial frames.
pub fn read_frame(stream: &mut TcpStream) -> io::Result<WsMessage> {
    let mut header = [0u8; 2];
    stream.read_exact(&mut header)?;
    let opcode = header[0] & 0x0f;
    let masked = (header[1] & 0x80) != 0;
    let mut len = (header[1] & 0x7f) as u64;
    if len == 126 {
        let mut ext = [0u8; 2];
        stream.read_exact(&mut ext)?;
        len = u16::from_be_bytes(ext) as u64;
    } else if len == 127 {
        let mut ext = [0u8; 8];
        stream.read_exact(&mut ext)?;
        len = u64::from_be_bytes(ext);
    }
    if len > 16 * 1024 * 1024 {
        return Ok(WsMessage::Close);
    }
    let mask = if masked {
        let mut key = [0u8; 4];
        stream.read_exact(&mut key)?;
        Some(key)
    } else {
        None
    };
    let mut payload = vec![0u8; len as usize];
    if len > 0 {
        stream.read_exact(&mut payload)?;
    }
    if let Some(key) = mask {
        for (i, byte) in payload.iter_mut().enumerate() {
            *byte ^= key[i % 4];
        }
    }
    let fin = (header[0] & 0x80) != 0;
    Ok(match opcode {
        OP_TEXT => {
            if !fin {
                WsMessage::Ignored
            } else {
                match String::from_utf8(payload) {
                    Ok(text) => WsMessage::Text(text),
                    Err(_) => WsMessage::Ignored,
                }
            }
        }
        OP_CLOSE => WsMessage::Close,
        OP_PING => WsMessage::Ping(payload),
        OP_PONG => WsMessage::Pong(payload),
        _ => WsMessage::Ignored,
    })
}

/// Encode a client→server masked text frame (used by tests and smoke helpers).
pub fn encode_client_text(text: &str) -> Vec<u8> {
    encode_client_frame(OP_TEXT, text.as_bytes())
}

pub fn encode_client_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mask = [0x12u8, 0x34, 0x56, 0x78];
    let mut out = Vec::with_capacity(payload.len() + 14);
    out.push(0x80 | (opcode & 0x0f));
    let len = payload.len();
    if len < 126 {
        out.push(0x80 | len as u8);
    } else if len <= u16::MAX as usize {
        out.push(0x80 | 126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(0x80 | 127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    out.extend_from_slice(&mask);
    for (i, b) in payload.iter().enumerate() {
        out.push(b ^ mask[i % 4]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    struct ChunkReader {
        steps: VecDeque<Result<Vec<u8>, io::ErrorKind>>,
    }

    impl Read for ChunkReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            match self.steps.pop_front() {
                Some(Ok(bytes)) => {
                    let n = bytes.len().min(buf.len());
                    buf[..n].copy_from_slice(&bytes[..n]);
                    Ok(n)
                }
                Some(Err(kind)) => Err(io::Error::new(kind, "simulated socket timeout")),
                None => Err(io::Error::new(io::ErrorKind::UnexpectedEof, "exhausted")),
            }
        }
    }

    #[test]
    fn buffered_reader_preserves_partial_frame_across_timeouts() {
        let raw = encode_client_text("{\"type\":\"ping\"}");
        let mut reader = ChunkReader {
            steps: VecDeque::from([
                Ok(raw[..3].to_vec()),
                Err(io::ErrorKind::WouldBlock),
                Ok(raw[3..9].to_vec()),
                Err(io::ErrorKind::TimedOut),
                Ok(raw[9..].to_vec()),
            ]),
        };
        let mut buf = Vec::new();
        assert_eq!(read_frame_buffered(&mut reader, &mut buf).unwrap(), None);
        assert_eq!(buf.len(), 3);
        assert_eq!(read_frame_buffered(&mut reader, &mut buf).unwrap(), None);
        assert_eq!(buf.len(), 9);
        let msg = read_frame_buffered(&mut reader, &mut buf).unwrap().unwrap();
        assert_eq!(msg, WsMessage::Text("{\"type\":\"ping\"}".into()));
        assert!(buf.is_empty());
    }

    #[test]
    fn encodes_and_parses_masked_client_frames() {
        let raw = encode_client_text("{\"type\":\"ping\"}");
        let (msg, used) = parse_frame(&raw).unwrap();
        assert_eq!(used, raw.len());
        assert_eq!(msg, WsMessage::Text("{\"type\":\"ping\"}".into()));
        let ping = encode_client_frame(OP_PING, b"hi");
        assert_eq!(parse_frame(&ping).unwrap().0, WsMessage::Ping(b"hi".to_vec()));
    }

    #[test]
    fn encodes_server_frames_with_lengths() {
        let small = encode_text("hello");
        assert_eq!(small[0], 0x81);
        assert_eq!(small[1], 5);
        assert_eq!(&small[2..], b"hello");

        let medium_payload = vec![b'a'; 126];
        let medium = encode_frame(OP_TEXT, &medium_payload);
        assert_eq!(medium[1], 126);
        assert_eq!(u16::from_be_bytes([medium[2], medium[3]]), 126);

        let large_payload = vec![b'b'; 70_000];
        let large = encode_frame(OP_TEXT, &large_payload);
        assert_eq!(large[1], 127);
        assert_eq!(u64::from_be_bytes(large[2..10].try_into().unwrap()), 70_000);
    }

    #[test]
    fn incomplete_and_malformed_frames_are_safe() {
        assert!(parse_frame(&[0x81]).is_none());
        assert!(parse_frame(&[0x81, 0x05, b'a']).is_none());
        let invalid_utf8 = encode_client_frame(OP_TEXT, &[0xff, 0xfe]);
        assert_eq!(parse_frame(&invalid_utf8).unwrap().0, WsMessage::Ignored);
    }
}
