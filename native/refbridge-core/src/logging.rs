//! Small rotated internal log (`bridge.log`, rotate > 1 MB). Callers must never pass the token.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use crate::util::{iso8601, now_ms};

const MAX_LOG_BYTES: u64 = 1024 * 1024;

fn log_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn sanitize_line(message: &str) -> String {
    // Single-line log entries; strip CR/LF control characters.
    message
        .chars()
        .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
        .collect()
}

/// Append a log line to `<dir>/bridge.log`. Failures are silently ignored (logging must never
/// break the bridge).
pub fn log_line(dir: &Path, level: &str, message: &str) {
    let _guard = match log_lock().lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    let _ = fs::create_dir_all(dir);
    let path = dir.join("bridge.log");
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() > MAX_LOG_BYTES {
            let rotated = dir.join("bridge.log.1");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(&path, &rotated);
        }
    }
    let line = format!("{} [{}] {}\n", iso8601(now_ms()), level, sanitize_line(message));
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = file.write_all(line.as_bytes());
    }
}

pub fn log_info(dir: &Path, message: &str) {
    log_line(dir, "INFO", message);
}

pub fn log_warn(dir: &Path, message: &str) {
    log_line(dir, "WARN", message);
}

pub fn log_error(dir: &Path, message: &str) {
    log_line(dir, "ERROR", message);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::{hex_encode, random_bytes};

    #[test]
    fn log_appends_and_rotates_over_one_mb() {
        let dir = std::env::temp_dir()
            .join("refbridge-core-tests")
            .join(format!("log-{}-{}", std::process::id(), hex_encode(&random_bytes(4))));
        fs::create_dir_all(&dir).unwrap();
        log_info(&dir, "first line");
        log_warn(&dir, "second\nline");
        let text = fs::read_to_string(dir.join("bridge.log")).unwrap();
        assert!(text.contains("[INFO] first line"));
        assert!(text.contains("[WARN] second line"));
        assert_eq!(text.lines().count(), 2);

        // Force rotation by writing a >1 MB file directly.
        let big = "x".repeat(1024 * 1024 + 10);
        fs::write(dir.join("bridge.log"), &big).unwrap();
        log_info(&dir, "after rotation");
        assert!(dir.join("bridge.log.1").exists());
        let fresh = fs::read_to_string(dir.join("bridge.log")).unwrap();
        assert!(fresh.contains("after rotation"));
        assert!(fresh.len() < 1024);
        fs::remove_dir_all(&dir).ok();
    }
}
