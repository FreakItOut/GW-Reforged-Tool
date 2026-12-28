//! HTTP/1.1 + WebSocket server engine for ReforgedBridge protocol v1.

use std::collections::{HashMap, VecDeque};
use std::io::{self, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::actions::{ActionDispatcher, ActionReply, ActionRequest};
use crate::discovery::{remove_discovery, write_discovery};
use crate::http::{json_bytes, read_request, write_empty_response, write_json_response, HttpRequest};
use crate::model::{validate_party_loadout, DiscoveryInfo, ErrorBody, OkBody, PartyLoadout};
use crate::port::{local_port, select_listener};
use crate::state::{build_tick_data, lock_state, SharedState};
use crate::util::{constant_time_eq, iso8601, now_ms, ws_accept_key};
use crate::ws::{encode_close, encode_client_frame, encode_pong, encode_text, read_frame_buffered, WsMessage, OP_PING};

const MAX_WS_QUEUE: usize = 128;

struct ClientOut {
    queue: Mutex<VecDeque<Vec<u8>>>,
    cv: Condvar,
    closed: AtomicBool,
}

impl ClientOut {
    fn new() -> Self {
        Self {
            queue: Mutex::new(VecDeque::new()),
            cv: Condvar::new(),
            closed: AtomicBool::new(false),
        }
    }

    /// Bounded per-client queue: drop the oldest frame on backpressure.
    fn push(&self, frame: Vec<u8>) {
        if self.closed.load(Ordering::SeqCst) {
            return;
        }
        let mut q = match self.queue.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        while q.len() >= MAX_WS_QUEUE {
            q.pop_front();
        }
        q.push_back(frame);
        self.cv.notify_one();
    }

    fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.cv.notify_all();
    }
}

struct WsRegistry {
    next_id: AtomicU64,
    clients: Mutex<HashMap<u64, Arc<ClientOut>>>,
}

impl WsRegistry {
    fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            clients: Mutex::new(HashMap::new()),
        }
    }

    fn add(&self, out: Arc<ClientOut>) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let mut map = match self.clients.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        map.insert(id, out);
        id
    }

    fn remove(&self, id: u64) {
        let mut map = match self.clients.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        map.remove(&id);
    }

    /// Cheap idle check: true when at least one connected WS client is still open. The broadcast
    /// loop skips cloning/serializing frames entirely while this returns false.
    fn has_clients(&self) -> bool {
        let map = match self.clients.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        map.values().any(|c| !c.closed.load(Ordering::SeqCst))
    }

    fn broadcast(&self, frame: &[u8]) {
        let clients: Vec<Arc<ClientOut>> = {
            let mut map = match self.clients.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            map.retain(|_, c| !c.closed.load(Ordering::SeqCst));
            map.values().cloned().collect()
        };
        for client in clients {
            client.push(frame.to_vec());
        }
    }

    fn close_all(&self) {
        let clients: Vec<Arc<ClientOut>> = {
            let map = match self.clients.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            map.values().cloned().collect()
        };
        for c in clients {
            c.close();
        }
    }
}

struct ServerContext {
    state: SharedState,
    actions: Arc<dyn ActionDispatcher>,
    token: String,
    ws: Arc<WsRegistry>,
    shutdown: Arc<AtomicBool>,
}

pub struct ServerHandle {
    pub port: u16,
    pub token: String,
    pub discovery_path: PathBuf,
    dir: PathBuf,
    pid: u32,
    shutdown: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
    ws: Arc<WsRegistry>,
}

impl ServerHandle {
    /// Stop accepting connections, stop background workers, close WS clients and remove discovery.
    pub fn stop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        self.ws.close_all();
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
        let _ = remove_discovery(&self.dir, self.pid);
    }
}

impl Drop for ServerHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Bind the listener, write the discovery file, spawn accept + broadcast threads.
pub fn start_server(
    dir: PathBuf,
    preferred_port: Option<u16>,
    token: String,
    state: SharedState,
    actions: Arc<dyn ActionDispatcher>,
) -> io::Result<ServerHandle> {
    let listener = select_listener(preferred_port)?;
    let port = local_port(&listener)?;
    listener.set_nonblocking(true)?;

    let (pid, bridge_version, gwca_version, started_at) = {
        let s = lock_state(&state);
        (
            s.pid,
            s.bridge_version.clone(),
            s.gwca_version.clone(),
            s.started_at.clone(),
        )
    };
    let discovery = DiscoveryInfo {
        pid,
        port,
        token: token.clone(),
        protocol: crate::PROTOCOL_VERSION,
        bridge_version,
        gwca_version,
        started_at,
    };
    let discovery_path = write_discovery(&dir, &discovery)?;

    let shutdown = Arc::new(AtomicBool::new(false));
    let ws = Arc::new(WsRegistry::new());
    let ctx = Arc::new(ServerContext {
        state: state.clone(),
        actions,
        token,
        ws: ws.clone(),
        shutdown: shutdown.clone(),
    });

    // Initialize broadcast cursors before the server starts accepting/returning so events pushed
    // immediately after startup are not skipped by the broadcast thread.
    let (initial_event_seq, initial_chat_seq) = {
        let s = lock_state(&state);
        (s.next_event_seq, s.next_chat_seq)
    };

    // Broadcast loop (ticks, entities, events, chat, heartbeat).
    {
        let state = state.clone();
        let ws = ws.clone();
        let shutdown = shutdown.clone();
        thread::spawn(move || broadcast_loop(state, ws, shutdown, initial_event_seq, initial_chat_seq));
    }

    // Accept loop (non-blocking poll so shutdown is responsive).
    let accept_ctx = ctx.clone();
    let accept_shutdown = shutdown.clone();
    let join = thread::spawn(move || {
        while !accept_shutdown.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _addr)) => {
                    let c = accept_ctx.clone();
                    thread::spawn(move || {
                        let _ = handle_connection(stream, c);
                    });
                }
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(_) => {
                    thread::sleep(Duration::from_millis(50));
                }
            }
        }
    });

    Ok(ServerHandle {
        port,
        token: discovery.token,
        discovery_path,
        dir,
        pid,
        shutdown,
        join: Some(join),
        ws,
    })
}

fn handle_connection(mut stream: TcpStream, ctx: Arc<ServerContext>) -> io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_nodelay(true);
    let req = match read_request(&mut stream) {
        Ok(r) => r,
        Err(_) => {
            let body = json_bytes(&serde_json::to_value(ErrorBody::new("bad_request", None)).unwrap_or(Value::Null));
            let _ = write_json_response(&mut stream, 400, &body, &[]);
            return Ok(());
        }
    };
    if req.method == "OPTIONS" {
        return write_empty_response(&mut stream, 204, &[]);
    }
    if !req.path.starts_with("/api/v1") {
        return write_json_response(
            &mut stream,
            404,
            &json_bytes(&serde_json::to_value(ErrorBody::new("not_found", None)).unwrap()),
            &[],
        );
    }

    // WebSocket endpoint: token comes from ?token=, missing/wrong → HTTP 401.
    if req.path == "/api/v1/ws" {
        return handle_ws_upgrade(stream, req, ctx);
    }

    let provided = req.header("x-reforged-token").unwrap_or("");
    if !constant_time_eq(provided.as_bytes(), ctx.token.as_bytes()) {
        return write_json_response(
            &mut stream,
            401,
            &json_bytes(&serde_json::to_value(ErrorBody::new("unauthorized", None)).unwrap()),
            &[],
        );
    }

    route_http(&mut stream, &req, &ctx)
}

fn unauthorized(stream: &mut TcpStream) -> io::Result<()> {
    write_json_response(
        stream,
        401,
        &json_bytes(&serde_json::to_value(ErrorBody::new("unauthorized", None)).unwrap()),
        &[],
    )
}

fn handle_ws_upgrade(mut stream: TcpStream, req: HttpRequest, ctx: Arc<ServerContext>) -> io::Result<()> {
    let token = req.query_param("token").unwrap_or("");
    if !constant_time_eq(token.as_bytes(), ctx.token.as_bytes()) {
        return unauthorized(&mut stream);
    }
    if req.method != "GET" {
        return write_json_response(
            &mut stream,
            405,
            &json_bytes(&serde_json::to_value(ErrorBody::new("method_not_allowed", None)).unwrap()),
            &[("Allow", "GET")],
        );
    }
    let upgrade_ok = req
        .header("upgrade")
        .map(|v| v.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false)
        && req.header_contains_token("connection", "upgrade");
    let key = match req.header("sec-websocket-key") {
        Some(k) if !k.trim().is_empty() => k.trim().to_string(),
        _ => String::new(),
    };
    if !upgrade_ok || key.is_empty() {
        return write_json_response(
            &mut stream,
            400,
            &json_bytes(&serde_json::to_value(ErrorBody::new("bad_request", Some("websocket upgrade required"))).unwrap()),
            &[],
        );
    }
    let accept = ws_accept_key(&key);
    let handshake = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
        accept
    );
    stream.write_all(handshake.as_bytes())?;
    stream.flush()?;

    let write_stream = stream.try_clone()?;
    let read_stream = stream;
    let _ = write_stream.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = read_stream.set_read_timeout(Some(Duration::from_millis(250)));

    let out = Arc::new(ClientOut::new());
    let client_id = ctx.ws.add(out.clone());

    // hello immediately on connect
    {
        let s = lock_state(&ctx.state);
        out.push(encode_text(&serde_json::to_string(&s.hello_frame()).unwrap_or_default()));
    }

    // Writer thread.
    {
        let out_w = out.clone();
        let shutdown = ctx.shutdown.clone();
        thread::spawn(move || ws_writer_loop(write_stream, out_w, shutdown));
    }

    // Reader loop on this thread.
    let result = ws_reader_loop(&read_stream, &out, &ctx);
    out.close();
    ctx.ws.remove(client_id);
    result
}

fn ws_writer_loop(mut stream: TcpStream, out: Arc<ClientOut>, shutdown: Arc<AtomicBool>) {
    loop {
        let frame = {
            let mut q = match out.queue.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            loop {
                if let Some(f) = q.pop_front() {
                    break Some(f);
                }
                if out.closed.load(Ordering::SeqCst) || shutdown.load(Ordering::SeqCst) {
                    break None;
                }
                let (guard, _timeout) = match out.cv.wait_timeout(q, Duration::from_millis(200)) {
                    Ok(r) => r,
                    Err(p) => p.into_inner(),
                };
                q = guard;
            }
        };
        match frame {
            Some(bytes) => {
                if stream.write_all(&bytes).is_err() {
                    out.close();
                    break;
                }
                let _ = stream.flush();
            }
            None => {
                let _ = stream.write_all(&encode_close());
                let _ = stream.flush();
                break;
            }
        }
    }
}

fn ws_reader_loop(stream: &TcpStream, out: &Arc<ClientOut>, ctx: &Arc<ServerContext>) -> io::Result<()> {
    let mut owned = stream.try_clone()?;
    let mut buf: Vec<u8> = Vec::new();
    loop {
        if out.closed.load(Ordering::SeqCst) || ctx.shutdown.load(Ordering::SeqCst) {
            return Ok(());
        }
        match read_frame_buffered(&mut owned, &mut buf) {
            Ok(Some(WsMessage::Text(text))) => {
                handle_client_text(&text, out, ctx);
            }
            Ok(Some(WsMessage::Ping(payload))) => {
                out.push(encode_pong(&payload));
            }
            Ok(Some(WsMessage::Pong(_))) => {}
            Ok(Some(WsMessage::Close)) => return Ok(()),
            Ok(Some(WsMessage::Ignored)) => {}
            Ok(None) => continue, // read timeout: keep partial bytes in `buf`
            Err(_) => return Ok(()),
        }
    }
}

fn handle_client_text(text: &str, out: &Arc<ClientOut>, ctx: &Arc<ServerContext>) {
    let value: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => return, // malformed client frames are ignored
    };
    let obj = match value.as_object() {
        Some(o) => o,
        None => return,
    };
    match obj.get("type").and_then(|v| v.as_str()) {
        Some("ping") => {
            let pong = json!({"type":"pong","timestampMs": now_ms()});
            out.push(encode_text(&pong.to_string()));
        }
        Some("config") => {
            let range = obj.get("entityRange").and_then(|v| v.as_u64()).map(|v| v.min(u32::MAX as u64) as u32);
            let max = obj.get("maxEntities").and_then(|v| v.as_u64()).map(|v| v.min(u32::MAX as u64) as u32);
            let mut state = lock_state(&ctx.state);
            state.set_entity_query(range, max);
        }
        _ => {}
    }
}

fn route_http(stream: &mut TcpStream, req: &HttpRequest, ctx: &Arc<ServerContext>) -> io::Result<()> {
    let path = req.path.as_str();
    let method = req.method.as_str();

    // Static route table.
    let get_routes: &[&str] = &[
        "/api/v1/health",
        "/api/v1/login",
        "/api/v1/character-select",
        "/api/v1/player/state",
        "/api/v1/player/info",
        "/api/v1/player/instance-info",
        "/api/v1/player/title",
        "/api/v1/player/build-context",
        "/api/v1/player/build",
        "/api/v1/player/quest-log",
        "/api/v1/party",
        "/api/v1/inventory",
        "/api/v1/entities",
        "/api/v1/skillbar",
        "/api/v1/events",
        "/api/v1/chat",
        "/api/v1/social",
        "/api/v1/metrics",
    ];
    if path == "/api/v1/player/build" {
        return match method {
            "GET" => handle_get(stream, req, ctx, path),
            "POST" => handle_post_build(stream, req, ctx),
            _ => method_not_allowed(stream, "GET, POST"),
        };
    }
    if path == "/api/v1/party" {
        return match method {
            "GET" => handle_get(stream, req, ctx, path),
            "POST" => handle_post_party(stream, req, ctx),
            _ => method_not_allowed(stream, "GET, POST"),
        };
    }
    if let Some(identifier_raw) = path.strip_prefix("/api/v1/character-select/") {
        if method != "POST" {
            return method_not_allowed(stream, "POST");
        }
        let identifier = crate::util::url_decode(identifier_raw).trim().to_string();
        if identifier.is_empty() || identifier.len() > 128 {
            return write_error(stream, 400, "invalid_identifier", None);
        }
        let reply = ctx.actions.dispatch(ActionRequest::SetCharacter { identifier });
        return write_action_reply(stream, reply);
    }
    if get_routes.contains(&path) {
        if method != "GET" {
            return method_not_allowed(stream, "GET");
        }
        return handle_get(stream, req, ctx, path);
    }
    write_error(stream, 404, "not_found", None)
}

fn method_not_allowed(stream: &mut TcpStream, allow: &str) -> io::Result<()> {
    let body = json_bytes(&serde_json::to_value(ErrorBody::new("method_not_allowed", None)).unwrap());
    write_json_response(stream, 405, &body, &[("Allow", allow)])
}

fn write_error(stream: &mut TcpStream, status: u16, code: &str, message: Option<&str>) -> io::Result<()> {
    let body = json_bytes(&serde_json::to_value(ErrorBody::new(code, message)).unwrap());
    write_json_response(stream, status, &body, &[])
}

fn write_value(stream: &mut TcpStream, status: u16, value: &Value) -> io::Result<()> {
    write_json_response(stream, status, &json_bytes(value), &[])
}

fn write_null_503(stream: &mut TcpStream) -> io::Result<()> {
    write_json_response(stream, 503, b"null", &[])
}

fn write_optional<T: serde::Serialize>(stream: &mut TcpStream, value: Option<T>) -> io::Result<()> {
    match value {
        Some(v) => write_value(stream, 200, &serde_json::to_value(v).unwrap()),
        None => write_null_503(stream),
    }
}

fn write_action_reply(stream: &mut TcpStream, reply: ActionReply) -> io::Result<()> {
    if reply.ok {
        return write_value(stream, 200, &serde_json::to_value(OkBody { ok: true }).unwrap());
    }
    let code = reply.error.unwrap_or_else(|| "failed".to_string());
    let status = if reply.status == 200 { 400 } else { reply.status };
    let body = serde_json::to_value(ErrorBody::new(&code, None)).unwrap();
    write_value(stream, status, &body)
}

fn parse_opt_u32(req: &HttpRequest, name: &str) -> Result<Option<u32>, ()> {
    match req.query_param(name) {
        None => Ok(None),
        Some(v) => v.parse::<u32>().map(Some).map_err(|_| ()),
    }
}

fn parse_opt_u64(req: &HttpRequest, name: &str) -> Result<Option<u64>, ()> {
    match req.query_param(name) {
        None => Ok(None),
        Some(v) => v.parse::<u64>().map(Some).map_err(|_| ()),
    }
}

fn handle_get(stream: &mut TcpStream, req: &HttpRequest, ctx: &Arc<ServerContext>, path: &str) -> io::Result<()> {
    match path {
        "/api/v1/health" => {
            let value = {
                let state = lock_state(&ctx.state);
                serde_json::to_value(state.health()).unwrap()
            };
            write_value(stream, 200, &value)
        }
        "/api/v1/login" => {
            let value = lock_state(&ctx.state).login.clone();
            write_optional(stream, value)
        }
        "/api/v1/character-select" => {
            let value = {
                let state = lock_state(&ctx.state);
                if !state.has_capability("character-select")
                    || (state.current_character.is_none() && state.characters.is_empty())
                {
                    None
                } else {
                    Some(json!({
                        "currentCharacter": state.current_character,
                        "characters": state.characters,
                    }))
                }
            };
            match value {
                Some(v) => write_value(stream, 200, &v),
                None => write_null_503(stream),
            }
        }
        "/api/v1/player/state" => {
            let value = lock_state(&ctx.state).player_state.clone();
            write_optional(stream, value)
        }
        "/api/v1/player/info" => {
            let value = lock_state(&ctx.state).info.clone();
            write_optional(stream, value)
        }
        "/api/v1/player/instance-info" => {
            let value = lock_state(&ctx.state).instance.clone();
            write_optional(stream, value)
        }
        "/api/v1/player/title" => {
            let value = lock_state(&ctx.state).title.clone();
            write_optional(stream, value)
        }
        "/api/v1/player/build-context" => {
            let value = lock_state(&ctx.state).build_context.clone();
            write_optional(stream, value)
        }
        "/api/v1/player/build" => {
            let value = lock_state(&ctx.state).build.clone();
            write_optional(stream, value)
        }
        "/api/v1/player/quest-log" => {
            let value = lock_state(&ctx.state).quest_log.clone();
            write_optional(stream, value)
        }
        "/api/v1/party" => {
            let value = lock_state(&ctx.state).party.clone();
            write_optional(stream, value)
        }
        "/api/v1/inventory" => {
            let value = lock_state(&ctx.state).inventory.clone();
            write_optional(stream, value)
        }
        "/api/v1/entities" => {
            let range = match parse_opt_u32(req, "range") {
                Ok(v) => v,
                Err(_) => return write_error(stream, 400, "invalid_query", Some("range must be a number")),
            };
            let limit = match parse_opt_u32(req, "limit") {
                Ok(v) => v,
                Err(_) => return write_error(stream, 400, "invalid_query", Some("limit must be a number")),
            };
            let mut state = lock_state(&ctx.state);
            if !state.ok && !state.has_capability("entities") {
                drop(state);
                return write_null_503(stream);
            }
            state.set_entity_query(range, limit);
            let response = state.entities_response();
            drop(state);
            write_value(stream, 200, &serde_json::to_value(response).unwrap())
        }
        "/api/v1/skillbar" => {
            let value = lock_state(&ctx.state).skillbar.clone();
            write_optional(stream, value)
        }
        "/api/v1/events" => {
            let since = match parse_opt_u64(req, "since") {
                Ok(v) => v,
                Err(_) => return write_error(stream, 400, "invalid_query", Some("since must be a number")),
            };
            let state = lock_state(&ctx.state);
            if !state.has_capability("events") && state.next_event_seq == 0 {
                drop(state);
                return write_null_503(stream);
            }
            let response = state.events_query(since, 200);
            drop(state);
            write_value(stream, 200, &serde_json::to_value(response).unwrap())
        }
        "/api/v1/chat" => {
            let since = match parse_opt_u64(req, "since") {
                Ok(v) => v,
                Err(_) => return write_error(stream, 400, "invalid_query", Some("since must be a number")),
            };
            let limit = match parse_opt_u32(req, "limit") {
                Ok(v) => v,
                Err(_) => return write_error(stream, 400, "invalid_query", Some("limit must be a number")),
            };
            let response = {
                let state = lock_state(&ctx.state);
                if !state.has_capability("chat") {
                    None
                } else {
                    Some(state.chat_query(since, limit))
                }
            };
            match response {
                Some(r) => write_value(stream, 200, &serde_json::to_value(r).unwrap()),
                None => write_null_503(stream),
            }
        }
        "/api/v1/social" => {
            let value = lock_state(&ctx.state).social.clone();
            write_optional(stream, value)
        }
        "/api/v1/metrics" => {
            let state = lock_state(&ctx.state);
            if state.has_capability("metrics") || state.metrics_updated_at.is_some() {
                let metrics = state.metrics();
                drop(state);
                write_value(stream, 200, &serde_json::to_value(metrics).unwrap())
            } else {
                drop(state);
                write_null_503(stream)
            }
        }
        _ => write_error(stream, 404, "not_found", None),
    }
}

fn handle_post_build(stream: &mut TcpStream, req: &HttpRequest, ctx: &Arc<ServerContext>) -> io::Result<()> {
    let code = req.query_param("code").unwrap_or("").trim().to_string();
    if code.is_empty() || code.len() > 1024 {
        return write_error(stream, 400, "invalid_code", None);
    }
    let reply = ctx.actions.dispatch(ActionRequest::ApplyBuild { code });
    write_action_reply(stream, reply)
}

fn handle_post_party(stream: &mut TcpStream, req: &HttpRequest, ctx: &Arc<ServerContext>) -> io::Result<()> {
    let loadout: PartyLoadout = match serde_json::from_slice(&req.body) {
        Ok(v) => v,
        Err(_) => return write_error(stream, 400, "invalid_body", Some("expected {entries:[...]}")),
    };
    if let Err((code, message)) = validate_party_loadout(&loadout.entries) {
        return write_error(stream, 400, code, Some(message));
    }
    let reply = ctx.actions.dispatch(ActionRequest::SetPartyLoadout { entries: loadout.entries });
    write_action_reply(stream, reply)
}

fn broadcast_loop(
    state: SharedState,
    ws: Arc<WsRegistry>,
    shutdown: Arc<AtomicBool>,
    mut last_event_seq: u64,
    mut last_chat_seq: u64,
) {
    let mut last_tick = Instant::now() - Duration::from_secs(1);
    let mut last_heartbeat = Instant::now();
    while !shutdown.load(Ordering::SeqCst) {
        thread::sleep(Duration::from_millis(40));
        if shutdown.load(Ordering::SeqCst) {
            break;
        }
        // Idle path (no WS clients): skip cloning events/chat and skip building/serializing
        // tick/entities/heartbeat frames, but keep both cursors at the current latest seq so a
        // client connecting later does not receive stale events/chat replayed by the loop.
        if !ws.has_clients() {
            let s = lock_state(&state);
            last_event_seq = last_event_seq.max(s.next_event_seq);
            last_chat_seq = last_chat_seq.max(s.next_chat_seq);
            continue;
        }
        // New events/chat. Chat frames are only broadcast when the bridge advertises `chat`.
        let (events, chat, chat_enabled, chat_next_seq) = {
            let s = lock_state(&state);
            let events: Vec<_> = s.events.iter().filter(|e| e.seq > last_event_seq).cloned().collect();
            let chat_enabled = s.has_capability("chat");
            let chat: Vec<_> = if chat_enabled {
                s.chat.iter().filter(|m| m.seq > last_chat_seq).cloned().collect()
            } else {
                Vec::new()
            };
            (events, chat, chat_enabled, s.next_chat_seq)
        };
        for ev in events {
            last_event_seq = last_event_seq.max(ev.seq);
            let frame = json!({"type":"event","data": ev});
            ws.broadcast(&encode_text(&frame.to_string()));
        }
        if !chat_enabled {
            last_chat_seq = last_chat_seq.max(chat_next_seq);
        }
        for msg in chat {
            last_chat_seq = last_chat_seq.max(msg.seq);
            let frame = json!({"type":"chat","data": msg});
            ws.broadcast(&encode_text(&frame.to_string()));
        }
        // Periodic tick + entities every 500 ms.
        if last_tick.elapsed() >= Duration::from_millis(500) {
            last_tick = Instant::now();
            let (tick, entities) = {
                let s = lock_state(&state);
                let tick = build_tick_data(&s);
                let entities = if s.has_capability("entities") || s.entities_updated_at.is_some() {
                    Some(json!({"type":"entities","data": s.entities_response()}))
                } else {
                    None
                };
                (tick, entities)
            };
            ws.broadcast(&encode_text(&tick.to_string()));
            if let Some(ent) = entities {
                ws.broadcast(&encode_text(&ent.to_string()));
            }
        }
        if last_heartbeat.elapsed() >= Duration::from_secs(5) {
            last_heartbeat = Instant::now();
            let hb = json!({"type":"heartbeat","timestampMs": now_ms()});
            ws.broadcast(&encode_text(&hb.to_string()));
        }
    }
}

/// Helper for tests/tools: build a tiny HTTP request head + body.
pub fn build_http_request(method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> Vec<u8> {
    let mut out = format!("{} {} HTTP/1.1\r\nHost: 127.0.0.1\r\n", method, path);
    for (k, v) in headers {
        out.push_str(&format!("{}: {}\r\n", k, v));
    }
    if !body.is_empty() {
        out.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    out.push_str("\r\n");
    out.push_str(body);
    out.into_bytes()
}

/// Unused re-export helper to keep `encode_client_frame`/`OP_PING` available to integration tests.
pub fn client_ping_frame(payload: &[u8]) -> Vec<u8> {
    encode_client_frame(OP_PING, payload)
}

/// Helper to format an ISO timestamp at server start (used by mock).
pub fn now_iso() -> String {
    iso8601(now_ms())
}
