//! ReforgedBridge injected DLL (`refbridge.dll`, x86).
//!
//! DLL entry spawns one worker thread that loads `refbridge_gwca.dll` from its own directory by full path,
//! validates/initializes GWCA, starts the protocol core server and runs the collector/action loop.
//! All GWCA calls are serialized on that single worker thread; HTTP/WS handlers only read cached
//! state or enqueue actions with a reply channel + 3 s timeout.

mod gwca;

use std::ffi::{c_char, c_void};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use refbridge_core::actions::{ActionDispatcher, ActionReply, ActionRequest};
use refbridge_core::discovery::{bridge_dir, remove_discovery};
use refbridge_core::logging::{
    log_error as core_log_error, log_info as core_log_info, log_warn as core_log_warn,
};
use refbridge_core::port::preferred_port_from_env;
use refbridge_core::server::start_server;
use refbridge_core::state::{lock_state, shared_state, BridgeState};
use refbridge_core::util::random_token;
use refbridge_core::BRIDGE_VERSION;

use gwca::{load_gwca, GwcaCollector};

static SHUTDOWN: AtomicBool = AtomicBool::new(false);
static STARTED: AtomicBool = AtomicBool::new(false);
static WORKER: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

fn log_info(msg: &str) {
    core_log_info(&bridge_dir(), msg);
}

fn log_warn(msg: &str) {
    core_log_warn(&bridge_dir(), msg);
}

fn log_error(msg: &str) {
    core_log_error(&bridge_dir(), msg);
}

struct ActionJob {
    request: ActionRequest,
    reply: Sender<ActionReply>,
}

struct WorkerActions {
    tx: Mutex<Sender<ActionJob>>,
}

impl ActionDispatcher for WorkerActions {
    fn dispatch(&self, request: ActionRequest) -> ActionReply {
        let tx = match self.tx.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let (reply_tx, reply_rx) = mpsc::channel();
        if tx.send(ActionJob { request, reply: reply_tx }).is_err() {
            return ActionReply::fail(503, "unsupported");
        }
        match reply_rx.recv_timeout(Duration::from_secs(3)) {
            Ok(reply) => reply,
            Err(mpsc::RecvTimeoutError::Timeout) => ActionReply::fail(503, "timeout"),
            Err(mpsc::RecvTimeoutError::Disconnected) => ActionReply::fail(503, "unsupported"),
        }
    }
}

/// Resolve the directory containing this DLL (for loading the sibling vendored refbridge_gwca.dll).
fn own_dll_dir() -> PathBuf {
    #[cfg(windows)]
    unsafe {
        // The address of a function inside this DLL identifies our module.
        let addr = RefBridge_GetVersion as *const u16 as *const u16;
        let mut hmod = std::ptr::null_mut();
        // GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS (0x4) | UNCHANGED_REFCOUNT (0x2)
        if win::GetModuleHandleExW(0x6, addr, &mut hmod) != 0 && !hmod.is_null() {
            if let Some(path) = win::module_file_name(hmod) {
                if let Some(parent) = std::path::Path::new(&path).parent() {
                    return parent.to_path_buf();
                }
            }
        }
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    pub type Handle = *mut c_void;

    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetModuleHandleExW(dwFlags: u32, lpModuleName: *const u16, phModule: *mut Handle) -> i32;
        pub fn GetModuleFileNameW(hModule: Handle, lpFilename: *mut u16, nSize: u32) -> u32;
        pub fn GetModuleHandleW(lpModuleName: *const u16) -> Handle;
    }

    pub unsafe fn module_file_name(module: Handle) -> Option<String> {
        let mut buf = vec![0u16; 1024];
        let len = GetModuleFileNameW(module, buf.as_mut_ptr(), buf.len() as u32);
        if len == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

/// Cheap stack-only module-presence check (no heap allocation, safe before/after startup).
#[cfg(windows)]
fn module_loaded(name: &str) -> bool {
    let mut buf = [0u16; 64];
    let mut len = 0usize;
    for ch in name.encode_utf16() {
        if len + 1 >= buf.len() {
            return false;
        }
        buf[len] = ch;
        len += 1;
    }
    buf[len] = 0;
    unsafe { !win::GetModuleHandleW(buf.as_ptr()).is_null() }
}

#[cfg(not(windows))]
fn module_loaded(_name: &str) -> bool {
    false
}

/// Log coexistence state once per module. GWToolbox looks for a module named `gwca.dll`; our
/// vendored library has the unique base name `refbridge_gwca.dll`, so both can stay loaded.
/// This only observes module handles; it never terminates, unloads or modifies other modules.
fn log_coexistence_once(gwtoolbox_logged: &mut bool, foreign_gwca_logged: &mut bool) {
    if !*gwtoolbox_logged && module_loaded("GWToolboxdll.dll") {
        *gwtoolbox_logged = true;
        log_info("GWToolbox detected: using independent refbridge_gwca.dll (no module collision)");
    }
    if !*foreign_gwca_logged && module_loaded("gwca.dll") {
        *foreign_gwca_logged = true;
        log_info("foreign gwca.dll detected (GWToolbox): refbridge uses its own refbridge_gwca.dll independently (no module collision)");
    }
}

fn env_no_hooks_truthy(value: &str) -> bool {
    matches!(value.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes")
}

/// Decide whether to run GWCA hookless (direct-memory mode) for GWToolbox coexistence:
/// explicit `REFBRIDGE_NO_HOOKS=1|true|yes`, or GWToolbox/foreign `gwca.dll` already loaded
/// before bridge init (manual/external injection). An explicit "0" does not override modules loaded.
pub fn should_disable_hooks(env_value: Option<&str>, gwtoolbox_or_foreign_loaded: bool) -> bool {
    gwtoolbox_or_foreign_loaded || env_value.map(env_no_hooks_truthy).unwrap_or(false)
}

/// v1.2.7: explicit startup INFO line for hooks-enabled sessions (no GWToolbox coexistence).
const HOOKS_ENABLED_MODE_LOG: &str = "bridge mode: GWCA hooks enabled (no GWToolbox detected)";

/// Startup mode log line: hooks-enabled mode logs the explicit mode line; hookless mode keeps its
/// existing "GWToolbox compatibility" / "GWCA hooks disabled" lines and adds nothing here.
fn bridge_mode_log_line(no_hooks: bool) -> Option<&'static str> {
    if no_hooks {
        None
    } else {
        Some(HOOKS_ENABLED_MODE_LOG)
    }
}

// ── v1.2.6 perf diagnostics (bridge.log only, low volume) ─────────────────────────────────────

const PERF_SUMMARY_INTERVAL: Duration = Duration::from_secs(60);
const PERF_RATE_LIMIT: Duration = Duration::from_secs(5);
const PERF_FAST_SLOW_MS: f64 = 100.0;
const PERF_HEAVY_SLOW_MS: f64 = 250.0;
const PERF_PING_SPIKE_MS: f32 = 400.0;

/// Simple rate limiter: allows at most one event per `interval`.
struct RateLimit {
    interval: Duration,
    last: Option<Instant>,
}

impl RateLimit {
    fn new(interval: Duration) -> Self {
        Self { interval, last: None }
    }

    fn allow(&mut self, now: Instant) -> bool {
        let allowed = match self.last {
            None => true,
            Some(last) => now.saturating_duration_since(last) >= self.interval,
        };
        if allowed {
            self.last = Some(now);
        }
        allowed
    }
}

/// Rolling perf window (reset every 60 s) for the collector loop log summary.
#[derive(Default)]
struct PerfWindow {
    fast_count: u32,
    fast_total_ms: f64,
    fast_max_ms: f64,
    heavy_count: u32,
    heavy_total_ms: f64,
    heavy_max_ms: f64,
    latest_ping_ms: Option<f32>,
    max_ping_ms: Option<f32>,
    entities: usize,
}

impl PerfWindow {
    fn record_fast(&mut self, ms: f64, entities: usize, ping_ms: Option<f32>) {
        self.fast_count = self.fast_count.saturating_add(1);
        self.fast_total_ms += ms;
        if ms > self.fast_max_ms {
            self.fast_max_ms = ms;
        }
        self.entities = entities;
        self.latest_ping_ms = ping_ms;
        if let Some(p) = ping_ms.filter(|p| p.is_finite()) {
            self.max_ping_ms = Some(match self.max_ping_ms {
                Some(prev) if prev >= p => prev,
                _ => p,
            });
        }
    }

    fn record_heavy(&mut self, ms: f64) {
        self.heavy_count = self.heavy_count.saturating_add(1);
        self.heavy_total_ms += ms;
        if ms > self.heavy_max_ms {
            self.heavy_max_ms = ms;
        }
    }

    /// One-line 60 s INFO summary; ASCII only, prefixed `perf:`.
    fn summary_line(&self) -> String {
        let avg = |total: f64, count: u32| if count > 0 { total / count as f64 } else { 0.0 };
        let ping = match self.latest_ping_ms {
            Some(p) if p.is_finite() => match self.max_ping_ms {
                Some(m) if m > p => format!("{:.0} ms (max {:.0} ms)", p, m),
                _ => format!("{:.0} ms", p),
            },
            _ => "n/a".to_string(),
        };
        format!(
            "perf: 60s fast avg/max {:.1}/{:.1} ms, heavy avg/max {:.1}/{:.1} ms, entities {}, ping {}",
            avg(self.fast_total_ms, self.fast_count),
            self.fast_max_ms,
            avg(self.heavy_total_ms, self.heavy_count),
            self.heavy_max_ms,
            self.entities,
            ping
        )
    }
}

fn format_ping_spike(
    ping_ms: f32,
    last_fast_ms: f64,
    last_heavy_ms: f64,
    heavy_age_s: f64,
    entities: usize,
) -> String {
    format!(
        "perf: ping spike {:.0} ms (last fast {:.1} ms, heavy {:.1} ms {:.1} s ago, entities {})",
        ping_ms, last_fast_ms, last_heavy_ms, heavy_age_s, entities
    )
}

fn worker_main() {
    let dir = bridge_dir();
    let pid = std::process::id();
    log_info(&format!("refbridge starting (pid {}, version {})", pid, BRIDGE_VERSION));
    let dll_dir = own_dll_dir();
    // Unique module name so GWToolbox's GetModuleHandleW(L"gwca.dll") check never matches ours.
    let gwca_path = dll_dir.join("refbridge_gwca.dll");
    let mut gwtoolbox_logged = false;
    let mut foreign_gwca_logged = false;
    log_coexistence_once(&mut gwtoolbox_logged, &mut foreign_gwca_logged);
    // GWToolbox coexistence: initialise GWCA without hooks when requested by the launcher or
    // when GWToolbox/its gwca.dll is already loaded before our init (manual/external inject).
    let env_no_hooks = std::env::var("REFBRIDGE_NO_HOOKS").ok();
    let coexistence_present = module_loaded("GWToolboxdll.dll") || module_loaded("gwca.dll");
    let no_hooks = should_disable_hooks(env_no_hooks.as_deref(), coexistence_present);
    if no_hooks {
        let env_requested = should_disable_hooks(env_no_hooks.as_deref(), false);
        let reason = if env_requested {
            format!("REFBRIDGE_NO_HOOKS={}", env_no_hooks.as_deref().unwrap_or("").trim())
        } else {
            "GWToolbox/foreign gwca.dll already loaded".to_string()
        };
        log_info(&format!(
            "GWToolbox compatibility: initialising GWCA without hooks ({})",
            reason
        ));
    }
    let state = shared_state(BridgeState::new(pid, BRIDGE_VERSION, None));

    let mut collector: Option<GwcaCollector> = None;
    // True only when our own GW_DisableHooks() call succeeded; passed to the collector so build
    // actions delegate template loads to GWToolbox's gwca.dll in hookless mode.
    let mut hooks_disabled = false;
    match load_gwca(&gwca_path) {
        Ok(api) => {
            let version = api.abi_version_string();
            let caps = api.capabilities();
            log_info(&format!(
                "loaded refbridge_gwca.dll from {} (ABI {}, capabilities: {})",
                gwca_path.display(),
                version,
                caps.join(",")
            ));
            // Validation/init order: validate the API (in load_gwca) → GW_Initialize.
            let init_ok = api.init_gwca();
            if init_ok {
                if no_hooks {
                    match api.disable_hooks() {
                        Ok(()) => {
                            hooks_disabled = true;
                            log_info("GWCA hooks disabled for GWToolbox compatibility (direct-memory mode)");
                        }
                        Err(err) => {
                            log_error(&format!(
                                "GWToolbox compatibility: could not disable GWCA hooks: {}",
                                err
                            ));
                        }
                    }
                }
                if let Some(line) = bridge_mode_log_line(no_hooks) {
                    log_info(line);
                }
                let mut st = lock_state(&state);
                st.gwca_version = Some(version);
                st.set_ok(&caps);
                drop(st);
                collector = Some(GwcaCollector::new(api, hooks_disabled));
            } else {
                let mut st = lock_state(&state);
                st.gwca_version = Some(version);
                st.set_error("GWCA initialization failed");
                drop(st);
                log_error("GW_Initialize returned false; serving health ok:false");
            }
        }
        Err(err) => {
            log_error(&format!("GWCA unavailable: {}", err));
            let mut st = lock_state(&state);
            st.set_error(err);
            drop(st);
        }
    }

    // Initial collection before serving clients so HTTP/WS have data immediately when possible.
    let mut last_heavy_ms = 0.0f64;
    let mut last_heavy_at: Option<Instant> = None;
    if let Some(c) = collector.as_mut() {
        {
            let mut st = lock_state(&state);
            c.collect_fast(&mut st);
        }
        {
            let t0 = Instant::now();
            let mut st = lock_state(&state);
            c.collect_heavy(&mut st);
            drop(st);
            last_heavy_ms = t0.elapsed().as_secs_f64() * 1000.0;
            last_heavy_at = Some(Instant::now());
        }
    }

    let (tx, rx): (Sender<ActionJob>, Receiver<ActionJob>) = mpsc::channel();
    let actions: Arc<dyn ActionDispatcher> = Arc::new(WorkerActions { tx: Mutex::new(tx) });
    let token = std::env::var("REFBRIDGE_TOKEN")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(random_token);
    let mut server = match start_server(
        dir.clone(),
        preferred_port_from_env(),
        token,
        state.clone(),
        actions,
    ) {
        Ok(s) => s,
        Err(err) => {
            log_error(&format!("failed to start bridge server: {}", err));
            SHUTDOWN.store(true, Ordering::SeqCst);
            // Do not leave STARTED=true after the worker exited: a later RefBridge_Start may retry.
            STARTED.store(false, Ordering::SeqCst);
            return;
        }
    };
    log_info(&format!(
        "bridge server listening on 127.0.0.1:{} discovery={}",
        server.port,
        server.discovery_path.display()
    ));
    // Never log the token; it is only written to the discovery file inside start_server.

    let mut last_fast = Instant::now() - Duration::from_secs(1);
    let mut last_heavy = Instant::now() - Duration::from_secs(2);
    let mut perf = PerfWindow::default();
    let mut perf_started = Instant::now();
    let mut ping_spike_limit = RateLimit::new(PERF_RATE_LIMIT);
    let mut slow_fast_limit = RateLimit::new(PERF_RATE_LIMIT);
    let mut slow_heavy_limit = RateLimit::new(PERF_RATE_LIMIT);
    while !SHUTDOWN.load(Ordering::SeqCst) {
        // Log once when GWToolboxdll.dll / a foreign gwca.dll appears after startup.
        log_coexistence_once(&mut gwtoolbox_logged, &mut foreign_gwca_logged);
        // Commands first (reply timeout 3 s on the HTTP thread; party action may sleep briefly).
        while let Ok(job) = rx.try_recv() {
            let reply = match collector.as_mut() {
                Some(c) => {
                    let ok = lock_state(&state).ok;
                    c.execute_action(ok, job.request)
                }
                None => ActionReply::fail(503, "unsupported"),
            };
            let _ = job.reply.send(reply);
        }

        let now = Instant::now();
        if now.duration_since(last_fast) >= Duration::from_millis(300) {
            last_fast = now;
            if let Some(c) = collector.as_mut() {
                let t0 = Instant::now();
                let mut st = lock_state(&state);
                c.collect_fast(&mut st);
                // Snapshot the few fields needed for perf logging, then drop the state lock
                // before any timing/log formatting or file I/O.
                let entities = st.raw_entities.len();
                let ping_ms = st.ping_ms;
                drop(st);
                let ms = t0.elapsed().as_secs_f64() * 1000.0;
                perf.record_fast(ms, entities, ping_ms);
                let done = Instant::now();
                if ms >= PERF_FAST_SLOW_MS && slow_fast_limit.allow(done) {
                    log_info(&format!("perf: collect_fast slow {:.1} ms (entities {})", ms, entities));
                }
                if let Some(p) = ping_ms {
                    if p >= PERF_PING_SPIKE_MS && ping_spike_limit.allow(done) {
                        let heavy_age_s = last_heavy_at
                            .map(|t| done.saturating_duration_since(t).as_secs_f64())
                            .unwrap_or(0.0);
                        log_info(&format_ping_spike(p, ms, last_heavy_ms, heavy_age_s, entities));
                    }
                }
            }
        }
        if now.duration_since(last_heavy) >= Duration::from_millis(1500) {
            last_heavy = now;
            if let Some(c) = collector.as_mut() {
                let t0 = Instant::now();
                let mut st = lock_state(&state);
                c.collect_heavy(&mut st);
                drop(st);
                let ms = t0.elapsed().as_secs_f64() * 1000.0;
                last_heavy_ms = ms;
                last_heavy_at = Some(Instant::now());
                perf.record_heavy(ms);
                let done = Instant::now();
                if ms >= PERF_HEAVY_SLOW_MS && slow_heavy_limit.allow(done) {
                    log_info(&format!("perf: collect_heavy slow {:.1} ms", ms));
                }
            }
        }
        if perf_started.elapsed() >= PERF_SUMMARY_INTERVAL {
            log_info(&perf.summary_line());
            perf = PerfWindow::default();
            perf_started = Instant::now();
        }
        thread::sleep(Duration::from_millis(20));
    }

    log_info("refbridge stopping; removing discovery file");
    server.stop();
    drop(server);
}

fn start_once() -> bool {
    if STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return true; // idempotent: already started/starting
    }
    SHUTDOWN.store(false, Ordering::SeqCst);
    match thread::Builder::new()
        .name("refbridge-worker".into())
        .spawn(worker_main)
    {
        Ok(handle) => {
            if let Ok(mut slot) = WORKER.lock() {
                *slot = Some(handle);
            }
            true
        }
        Err(_) => {
            STARTED.store(false, Ordering::SeqCst);
            false
        }
    }
}

fn stop_and_join() {
    SHUTDOWN.store(true, Ordering::SeqCst);
    let handle = WORKER.lock().ok().and_then(|mut slot| slot.take());
    if let Some(h) = handle {
        let _ = h.join();
    }
    // Best effort cleanup if the worker never ran (e.g. spawn failed).
    let _ = remove_discovery(&bridge_dir(), std::process::id());
    STARTED.store(false, Ordering::SeqCst);
}

/// Exported: start the bridge worker thread (idempotent). Returns 0 on success/already running.
#[no_mangle]
pub extern "C" fn RefBridge_Start() -> i32 {
    if start_once() { 0 } else { 1 }
}

/// Exported: stop the worker, close the server and remove the discovery file. Returns 0.
#[no_mangle]
pub extern "C" fn RefBridge_Stop() -> i32 {
    stop_and_join();
    0
}

/// Exported: bridge version as static NUL-terminated C string.
#[no_mangle]
pub extern "C" fn RefBridge_GetVersion() -> *const c_char {
    static VERSION: &[u8] = b"1.0.0\0";
    VERSION.as_ptr() as *const c_char
}

#[cfg(test)]
mod tests {
    use super::{bridge_mode_log_line, format_ping_spike, should_disable_hooks, PerfWindow, RateLimit};
    use std::time::{Duration, Instant};

    #[test]
    fn hooks_enabled_mode_logs_explicit_mode_line_and_hookless_does_not() {
        assert_eq!(
            bridge_mode_log_line(false),
            Some("bridge mode: GWCA hooks enabled (no GWToolbox detected)")
        );
        assert_eq!(bridge_mode_log_line(true), None);
    }

    #[test]
    fn rate_limiter_allows_first_then_enforces_interval() {
        let start = Instant::now();
        let mut limit = RateLimit::new(Duration::from_secs(5));
        assert!(limit.allow(start));
        assert!(!limit.allow(start + Duration::from_millis(4999)));
        assert!(limit.allow(start + Duration::from_secs(5)));
        // A denied call must not extend the window.
        assert!(!limit.allow(start + Duration::from_secs(9)));
        assert!(limit.allow(start + Duration::from_secs(10)));
    }

    #[test]
    fn perf_summary_and_spike_lines_are_ascii_and_formatted() {
        let mut window = PerfWindow::default();
        assert_eq!(
            window.summary_line(),
            "perf: 60s fast avg/max 0.0/0.0 ms, heavy avg/max 0.0/0.0 ms, entities 0, ping n/a"
        );
        window.record_fast(10.0, 42, None);
        window.record_fast(30.0, 40, Some(180.0));
        window.record_fast(20.0, 41, Some(55.0));
        window.record_heavy(40.0);
        window.record_heavy(60.0);
        let line = window.summary_line();
        assert_eq!(
            line,
            "perf: 60s fast avg/max 20.0/30.0 ms, heavy avg/max 50.0/60.0 ms, entities 41, ping 55 ms (max 180 ms)"
        );
        assert!(line.is_ascii());
        assert!(line.starts_with("perf:"));

        // Latest ping None -> n/a, even when an earlier ping existed in the window.
        let mut window2 = PerfWindow::default();
        window2.record_fast(1.0, 1, Some(500.0));
        window2.record_fast(1.0, 1, None);
        assert!(window2.summary_line().ends_with("entities 1, ping n/a"));
        assert!(window2.summary_line().is_ascii());

        let spike = format_ping_spike(2000.0, 1.2, 3.4, 2.5, 77);
        assert_eq!(
            spike,
            "perf: ping spike 2000 ms (last fast 1.2 ms, heavy 3.4 ms 2.5 s ago, entities 77)"
        );
        assert!(spike.is_ascii());
        assert!(spike.starts_with("perf:"));
    }

    #[test]
    fn no_hooks_env_accepts_truthy_values_case_insensitively() {
        for value in ["1", "true", "TRUE", "yes", " Yes "] {
            assert!(
                should_disable_hooks(Some(value), false),
                "expected no-hooks for {:?}",
                value
            );
        }
        for value in ["", "0", "false", "no", "off", "2"] {
            assert!(
                !should_disable_hooks(Some(value), false),
                "expected hooks for {:?}",
                value
            );
        }
        assert!(!should_disable_hooks(None, false));
    }

    #[test]
    fn gwtoolbox_or_foreign_gwca_loaded_forces_no_hooks_even_if_env_is_false() {
        assert!(should_disable_hooks(None, true));
        assert!(should_disable_hooks(Some("0"), true));
        assert!(should_disable_hooks(Some("false"), true));
        assert!(should_disable_hooks(Some("1"), true));
        assert!(!should_disable_hooks(Some("0"), false));
    }
}

#[cfg(windows)]
#[no_mangle]
pub extern "system" fn DllMain(_instance: *mut c_void, reason: u32, _reserved: *mut c_void) -> i32 {
    match reason {
        // DLL_PROCESS_ATTACH: spawn the worker thread only (no heavy work inside DllMain).
        1 => {
            let _ = start_once();
        }
        // DLL_PROCESS_DETACH: signal shutdown and remove discovery file best effort.
        0 => {
            SHUTDOWN.store(true, Ordering::SeqCst);
            if STARTED.load(Ordering::SeqCst) {
                let _ = remove_discovery(&bridge_dir(), std::process::id());
            }
        }
        _ => {}
    }
    1
}


