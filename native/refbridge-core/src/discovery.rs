//! Discovery file management (`bridge-<pid>.json`) with atomic tmp+rename writes.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::model::DiscoveryInfo;
use crate::util::random_bytes;
use crate::util::hex_encode;

/// Resolve the bridge runtime directory: `REFBRIDGE_DIR` override, else
/// `%LOCALAPPDATA%\GW Reforged Tool\bridge` on Windows, else `$HOME/.gw-reforged-tool/bridge`.
pub fn bridge_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("REFBRIDGE_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("GW Reforged Tool").join("bridge");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home).join(".gw-reforged-tool").join("bridge");
        }
    }
    std::env::temp_dir().join("gw-reforged-tool").join("bridge")
}

pub fn discovery_file_name(pid: u32) -> String {
    format!("bridge-{}.json", pid)
}

pub fn discovery_path(dir: &Path, pid: u32) -> PathBuf {
    dir.join(discovery_file_name(pid))
}

/// Best-effort cleanup of stale `.bridge-<pid>.<hex>.tmp` leftovers (crashed writers). They may
/// contain a discovery token, so they are removed without ever logging their content. Files newer
/// than `max_age` are kept so another instance's in-progress atomic write is not disturbed.
pub fn cleanup_stale_tmp_files(dir: &Path, max_age: Duration) -> usize {
    let now = SystemTime::now();
    let mut removed = 0usize;
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return 0,
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !(name.starts_with(".bridge-") && name.ends_with(".tmp")) {
            continue;
        }
        let metadata = match entry.metadata() {
            Ok(meta) => meta,
            Err(_) => continue,
        };
        let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let age = now.duration_since(modified).unwrap_or(Duration::ZERO);
        if age >= max_age && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Write the discovery JSON atomically (temp file + rename). Returns the final path.
pub fn write_discovery(dir: &Path, info: &DiscoveryInfo) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let _ = cleanup_stale_tmp_files(dir, Duration::from_secs(60));
    let final_path = discovery_path(dir, info.pid);
    let tmp_name = format!(
        ".{}.{}.tmp",
        discovery_file_name(info.pid),
        hex_encode(&random_bytes(4))
    );
    let tmp_path = dir.join(tmp_name);
    let mut json = serde_json::to_vec_pretty(info).map_err(io::Error::other)?;
    json.push(b'\n');
    {
        use std::io::Write;
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(&json)?;
        file.sync_all()?;
    }
    // Windows rename fails when the destination exists; remove stale first (best effort).
    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    match fs::rename(&tmp_path, &final_path) {
        Ok(()) => Ok(final_path),
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

/// Remove the discovery file for `pid` (best effort; missing file is not an error).
pub fn remove_discovery(dir: &Path, pid: u32) -> io::Result<()> {
    let path = discovery_path(dir, pid);
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::random_token;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join("refbridge-core-tests")
            .join(format!("{}-{}-{}", name, std::process::id(), hex_encode(&random_bytes(4))));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn discovery_written_atomically_and_removed() {
        let dir = temp_dir("disc");
        let info = DiscoveryInfo {
            pid: 4242,
            port: 5181,
            token: random_token(),
            protocol: 1,
            bridge_version: "1.0.0".into(),
            gwca_version: Some("4.13.1".into()),
            started_at: "2026-12-24T18:00:00.000Z".into(),
        };
        let path = write_discovery(&dir, &info).unwrap();
        assert_eq!(path, dir.join("bridge-4242.json"));
        assert!(path.exists());
        // No temp files left behind.
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let parsed: DiscoveryInfo = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(parsed.pid, 4242);
        assert_eq!(parsed.port, 5181);
        assert_eq!(parsed.token, info.token);
        assert_eq!(parsed.bridge_version, "1.0.0");

        // Overwrite existing file works.
        let mut updated = info.clone();
        updated.port = 5182;
        write_discovery(&dir, &updated).unwrap();
        let parsed2: DiscoveryInfo = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(parsed2.port, 5182);

        remove_discovery(&dir, 4242).unwrap();
        assert!(!path.exists());
        remove_discovery(&dir, 4242).unwrap(); // idempotent
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn stale_tmp_files_are_cleaned_without_touching_discovery_or_unrelated_files() {
        let dir = temp_dir("tmp-clean");
        let stale_tmp = dir.join(".bridge-4242.deadbeef.tmp");
        let unrelated_tmp = dir.join("notes.tmp");
        let active_discovery = dir.join("bridge-4242.json");
        fs::write(&stale_tmp, b"{\"token\":\"secret\"}").unwrap();
        fs::write(&unrelated_tmp, b"keep").unwrap();
        fs::write(&active_discovery, b"{}").unwrap();
        let removed = cleanup_stale_tmp_files(&dir, Duration::ZERO);
        assert_eq!(removed, 1);
        assert!(!stale_tmp.exists());
        assert!(unrelated_tmp.exists());
        assert!(active_discovery.exists());
        fs::remove_dir_all(&dir).ok();
    }
}
