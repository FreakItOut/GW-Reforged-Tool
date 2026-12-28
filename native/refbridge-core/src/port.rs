//! Port selection: `REFBRIDGE_PORT` preferred, default scan 5180–5200, then ephemeral.

use std::io;
use std::net::TcpListener;

pub const DEFAULT_SCAN_START: u16 = 5180;
pub const DEFAULT_SCAN_END: u16 = 5200;

fn bind_port(port: u16) -> io::Result<TcpListener> {
    TcpListener::bind(("127.0.0.1", port))
}

/// Parse `REFBRIDGE_PORT` (1..=65535) when set.
pub fn preferred_port_from_env() -> Option<u16> {
    std::env::var("REFBRIDGE_PORT")
        .ok()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .filter(|p| *p > 0)
}

/// Bind the first available port: preferred port if given & free, else scan 5180..=5200, else
/// ephemeral port. Always binds `127.0.0.1` only.
pub fn select_listener(preferred: Option<u16>) -> io::Result<TcpListener> {
    if let Some(port) = preferred {
        if let Ok(listener) = bind_port(port) {
            return Ok(listener);
        }
    }
    if preferred.is_none() {
        for port in DEFAULT_SCAN_START..=DEFAULT_SCAN_END {
            if let Ok(listener) = bind_port(port) {
                return Ok(listener);
            }
        }
    }
    bind_port(0)
}

/// Port selected for an already-bound listener.
pub fn local_port(listener: &TcpListener) -> io::Result<u16> {
    listener.local_addr().map(|a| a.port())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_preferred_when_free_and_falls_back_when_busy() {
        let first = bind_port(0).unwrap();
        let port = first.local_addr().unwrap().port();
        // Preferred port is busy → falls back to another listener (ephemeral, since Some was given).
        let second = select_listener(Some(port)).unwrap();
        assert_ne!(second.local_addr().unwrap().port(), port);
        drop(first);
        // Now the preferred port is free again → selected.
        let third = select_listener(Some(port)).unwrap();
        assert_eq!(third.local_addr().unwrap().port(), port);
    }

    #[test]
    fn scan_default_range_picks_free_port() {
        // Occupy a port inside the scan range if possible, then ask for no preferred port.
        let occupied = bind_port(DEFAULT_SCAN_START);
        let listener = select_listener(None).unwrap();
        let port = local_port(&listener).unwrap();
        assert!(port >= DEFAULT_SCAN_START);
        if let Ok(occ) = occupied {
            assert_ne!(occ.local_addr().unwrap().port(), port);
        }
    }
}
