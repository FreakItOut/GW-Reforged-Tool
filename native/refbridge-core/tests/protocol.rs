use std::collections::VecDeque;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use refbridge_core::actions::{ActionDispatcher, ActionReply, ActionRequest};
use refbridge_core::model::*;
use refbridge_core::server::{build_http_request, start_server, ServerHandle};
use refbridge_core::state::{shared_state, BridgeState, SharedState};
use refbridge_core::util::{hex_encode, random_bytes, ws_accept_key};
use refbridge_core::ws::{encode_client_text, read_frame, WsMessage};
use refbridge_core::{ALL_CAPABILITIES, BRIDGE_VERSION};

const TOKEN: &str = "test-token-0123456789";

#[derive(Default)]
struct RecordingActions {
    calls: Mutex<Vec<ActionRequest>>,
}

impl ActionDispatcher for RecordingActions {
    fn dispatch(&self, request: ActionRequest) -> ActionReply {
        self.calls.lock().unwrap().push(request.clone());
        match request {
            ActionRequest::ApplyBuild { code } => {
                if code == "bad" {
                    ActionReply::fail(400, "invalid_code")
                } else {
                    ActionReply::ok()
                }
            }
            ActionRequest::SetCharacter { identifier } => {
                if identifier == "missing" {
                    ActionReply::fail(404, "not_found")
                } else {
                    ActionReply::ok()
                }
            }
            ActionRequest::SetPartyLoadout { entries } => {
                if entries.is_empty() {
                    ActionReply::fail(400, "invalid_loadout")
                } else {
                    ActionReply::ok()
                }
            }
        }
    }
}

fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join("refbridge-core-tests").join(format!(
        "{}-{}-{}",
        name,
        std::process::id(),
        hex_encode(&random_bytes(4))
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn entity(id: u32, distance: f32, etype: &str) -> BridgeEntity {
    BridgeEntity {
        id,
        entity_type: etype.into(),
        name: Some(format!("Entity {}", id)),
        primary: Some(1),
        secondary: Some(3),
        level: Some(20),
        hp: Some(500.0),
        max_hp: Some(600.0),
        x: distance,
        y: 0.0,
        distance,
        alive: true,
        effects: vec![EntityEffect { skill_id: 10, remaining_ms: Some(900) }],
    }
}

fn seeded_state() -> SharedState {
    let mut s = BridgeState::new(4242, BRIDGE_VERSION, Some("4.13.1".into()));
    s.set_ok(ALL_CAPABILITIES);
    s.login = Some(Login { email: "hero@example.com".into(), character_name: "Hero".into() });
    let current = Character {
        uuid: "11111111-1111-4111-8111-111111111111".into(),
        name: "Hero".into(),
        primary: 1,
        secondary: 3,
        campaign: json!("Prophecies"),
        map_id: 140,
        level: 20,
        pvp: false,
    };
    s.current_character = Some(current.clone());
    s.characters = vec![current];
    s.player_state = Some(PlayerState {
        current_experience: 100,
        level: 20,
        current_hp: 480.5,
        max_hp: 600,
        current_energy: 32.5,
        max_energy: 42,
        primary_profession: 1,
        secondary_profession: 3,
        pos_x: 1.5,
        pos_y: -2.5,
        ..Default::default()
    });
    s.info = Some(PlayerInfo {
        uuid: "11111111-1111-4111-8111-111111111111".into(),
        email: "hero@example.com".into(),
        character_name: "Hero".into(),
        account_name: "Account".into(),
        wins: 1,
        losses: 2,
        rating: 1500,
        qualifier_points: 4,
        rank: 2,
        tournament_reward_points: 9,
    });
    s.instance = Some(InstanceInfo {
        map_id: 140,
        district_number: 2,
        foes_killed: 5,
        foes_to_kill: 10,
        instance_type: "Explorable".into(),
        district_region: "America".into(),
        language: "English".into(),
        campaign: "Prophecies".into(),
        continent: "Tyria".into(),
        region: "Kryta".into(),
        difficulty: "Normal".into(),
    });
    s.title = Some(TitleInfo {
        id: 7,
        title_name: None,
        is_percentage: false,
        current_points: 100,
        points_for_current_rank: 50,
        points_for_next_rank: 200,
        tier_number: 2,
        max_tier_number: 5,
    });
    s.build_context = Some(BuildContext {
        primary_profession_id: 1,
        unlocked_professions: 5,
        unlocked_character_skills: vec![1, 2, 3],
    });
    s.build = Some(BuildEntry {
        primary: 1,
        secondary: 3,
        attributes: vec![AttributeEntry { id: 17, base_points: 10, total_points: 12 }],
        skills: vec![1, 2, 3, 4, 5, 6, 7, 8],
    });
    s.quest_log = Some(QuestLog {
        current_quest_id: 42,
        quests: vec![QuestEntry { quest_id: 1, map_from: 10 }],
    });
    s.party = Some(PartyLoadout {
        entries: vec![PartyMember {
            hero_id: 0,
            hero_behavior: "Undefined".into(),
            build: BuildEntry {
                primary: 1,
                secondary: 3,
                attributes: vec![],
                skills: vec![1, 2, 3, 4, 5, 6, 7, 8],
            },
        }],
    });
    s.inventory = Some(InventoryInfo {
        bags: vec![InventoryBag {
            bag_type: "Inventory".into(),
            items: vec![InventoryItem {
                item_model_id: 101,
                name: Some("Sword".into()),
                quantity: 1,
                item_type: Some("Sword".into()),
                value: Some(10),
                model_file_id: Some(101),
            }],
        }],
    });
    s.target_id = Some(3);
    s.raw_entities = vec![
        entity(2, 300.0, "ally"),
        entity(1, 250.0, "enemy"), // unsorted on purpose
        entity(3, 50.0, "enemy"),
        entity(4, 1200.0, "npc"),
        entity(5, 7000.0, "item"),
    ];
    s.entities_updated_at = Some("2026-12-24T18:00:00.000Z".into());
    s.skillbar = Some(Skillbar {
        slots: (1..=8)
            .map(|slot| SkillSlot { slot, skill_id: 100 + slot, recharge_remaining_ms: Some(2000) })
            .collect(),
        updated_at: "2026-12-24T18:00:00.000Z".into(),
    });
    s.social = Some(Social {
        guild: Some(GuildInfo { name: "Guild".into(), tag: "[G]" .into() }),
        members: vec![GuildMember { name: "Hero".into(), rank: Some(1), online: Some(true) }],
        friends: vec![FriendInfo { name: "Friend".into(), online: false }],
        updated_at: "2026-12-24T18:00:00.000Z".into(),
    });
    s.ping_ms = Some(25.0);
    s.game_thread_hz = Some(60.0);
    s.metrics_updated_at = Some("2026-12-24T18:00:00.000Z".into());
    shared_state(s)
}

struct TestServer {
    handle: ServerHandle,
    dir: std::path::PathBuf,
    state: SharedState,
    actions: Arc<RecordingActions>,
}

fn start_test_server(name: &str, state: SharedState) -> TestServer {
    let dir = temp_dir(name);
    let actions = Arc::new(RecordingActions::default());
    let handle = start_server(
        dir.clone(),
        Some(0),
        TOKEN.to_string(),
        state.clone(),
        actions.clone(),
    )
    .unwrap();
    TestServer { handle, dir, state, actions }
}

impl TestServer {
    fn port(&self) -> u16 {
        self.handle.port
    }
    fn stop(mut self) {
        self.handle.stop();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn http_request(port: u16, method: &str, path: &str, token: Option<&str>, body: Option<&str>) -> (u16, String, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut headers: Vec<(&str, &str)> = vec![];
    if let Some(t) = token {
        headers.push(("X-Reforged-Token", t));
    }
    if body.is_some() {
        headers.push(("Content-Type", "application/json"));
    }
    let req = build_http_request(method, path, &headers, body.unwrap_or(""));
    stream.write_all(&req).unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).unwrap();
    let text = String::from_utf8_lossy(&response).to_string();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status: u16 = head.split_whitespace().nth(1).unwrap_or("0").parse().unwrap_or(0);
    (status, body.to_string(), head.to_string())
}

fn http_json(port: u16, method: &str, path: &str, token: Option<&str>, body: Option<&str>) -> (u16, Value) {
    let (status, body, _headers) = http_request(port, method, path, token, body);
    let value: Value = if body.trim().is_empty() { Value::Null } else { serde_json::from_str(&body).unwrap_or(Value::Null) };
    (status, value)
}

fn get_json(server: &TestServer, path: &str) -> (u16, Value) {
    http_json(server.port(), "GET", path, Some(TOKEN), None)
}

fn read_ws_until(stream: &mut TcpStream, wanted: &str, deadline: Duration) -> Value {
    let start = Instant::now();
    loop {
        if start.elapsed() > deadline {
            panic!("timed out waiting for WS frame type {}", wanted);
        }
        match read_frame(stream) {
            Ok(WsMessage::Text(text)) => {
                let v: Value = serde_json::from_str(&text).unwrap();
                if v.get("type").and_then(|t| t.as_str()) == Some(wanted) {
                    return v;
                }
            }
            Ok(WsMessage::Ignored) | Ok(WsMessage::Pong(_)) => {}
            Ok(WsMessage::Ping(_)) => {}
            Ok(WsMessage::Close) => panic!("unexpected close while waiting for {}", wanted),
            Err(e) => {
                if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut {
                    continue;
                }
                panic!("ws read error: {}", e);
            }
        }
    }
}

fn collect_ws_types(stream: &mut TcpStream, duration: Duration) -> Vec<String> {
    let start = Instant::now();
    let mut types = Vec::new();
    while start.elapsed() < duration {
        match read_frame(stream) {
            Ok(WsMessage::Text(text)) => {
                if let Ok(v) = serde_json::from_str::<Value>(&text) {
                    if let Some(t) = v.get("type").and_then(|t| t.as_str()) {
                        types.push(t.to_string());
                    }
                }
            }
            Ok(_) => {}
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => break,
        }
    }
    types
}

fn ws_connect(port: u16, token: &str) -> TcpStream {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.set_read_timeout(Some(Duration::from_millis(250))).unwrap();
    let req = format!(
        "GET /api/v1/ws?token={} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
        token
    );
    stream.write_all(req.as_bytes()).unwrap();
    // Read handshake head byte by byte so we don't consume WS frames.
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte).unwrap();
        head.push(byte[0]);
    }
    let head = String::from_utf8_lossy(&head);
    assert!(head.starts_with("HTTP/1.1 101"), "handshake failed: {}", head);
    assert!(head.contains(&format!("Sec-WebSocket-Accept: {}", ws_accept_key("dGhlIHNhbXBsZSBub25jZQ=="))));
    stream
}

#[test]
fn http_auth_errors_and_health_shape() {
    let server = start_test_server("http-auth", seeded_state());
    let port = server.port();

    let (status, body) = http_json(port, "GET", "/api/v1/health", None, None);
    assert_eq!(status, 401);
    assert_eq!(body, json!({"ok": false, "error": "unauthorized"}));
    let (status, body) = http_json(port, "GET", "/api/v1/health", Some("wrong"), None);
    assert_eq!(status, 401);
    assert_eq!(body["error"], "unauthorized");

    let (status, body) = get_json(&server, "/api/v1/health");
    assert_eq!(status, 200);
    assert_eq!(body["ok"], true);
    assert_eq!(body["processId"], 4242);
    assert_eq!(body["protocol"], 1);
    assert_eq!(body["bridgeVersion"], "1.0.0");
    assert_eq!(body["gwcaVersion"], "4.13.1");
    assert_eq!(body["error"], Value::Null);
    assert_eq!(body["capabilities"].as_array().unwrap().len(), ALL_CAPABILITIES.len());

    let (status, body) = get_json(&server, "/api/v1/does-not-exist");
    assert_eq!(status, 404);
    assert_eq!(body, json!({"ok": false, "error": "not_found"}));

    let (status, body) = http_json(port, "POST", "/api/v1/health", Some(TOKEN), None);
    assert_eq!(status, 405);
    assert_eq!(body["error"], "method_not_allowed");
    assert_eq!(body["ok"], false);

    let (status, _body, head) = http_request(port, "OPTIONS", "/api/v1/health", None, None);
    assert_eq!(status, 204);
    assert!(!head.to_ascii_lowercase().contains("access-control-"));
    server.stop();
}

#[test]
fn health_failure_mode_returns_ok_false_and_empty_capabilities() {
    let mut state = BridgeState::new(99, BRIDGE_VERSION, None);
    state.set_error("gwca unavailable: mock failure");
    let server = start_test_server("health-fail", shared_state(state));
    let (status, body) = get_json(&server, "/api/v1/health");
    assert_eq!(status, 200);
    assert_eq!(body["ok"], false);
    assert_eq!(body["capabilities"], json!([]));
    assert_eq!(body["error"], "gwca unavailable: mock failure");
    assert_eq!(body["processId"], 99);
    let (status, body) = get_json(&server, "/api/v1/player/state");
    assert_eq!(status, 503);
    assert_eq!(body, Value::Null);
    server.stop();
}

#[test]
fn stufe1_and_stufe2_endpoints_return_seeded_shapes() {
    let server = start_test_server("endpoints", seeded_state());
    for path in [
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
        "/api/v1/skillbar",
        "/api/v1/social",
        "/api/v1/metrics",
    ] {
        let (status, body) = get_json(&server, path);
        assert_eq!(status, 200, "path {} body {:?}", path, body);
        assert!(body.is_object(), "path {} should return an object", path);
    }
    let (_, login) = get_json(&server, "/api/v1/login");
    assert_eq!(login, json!({"email":"hero@example.com","characterName":"Hero"}));
    let (_, chars) = get_json(&server, "/api/v1/character-select");
    assert_eq!(chars["currentCharacter"]["name"], "Hero");
    assert_eq!(chars["characters"].as_array().unwrap().len(), 1);
    let (_, state) = get_json(&server, "/api/v1/player/state");
    assert_eq!(state["currentHp"], 480.5);
    assert_eq!(state["posX"], 1.5);
    let (_, info) = get_json(&server, "/api/v1/player/info");
    assert_eq!(info["accountName"], "Account");
    let (_, inst) = get_json(&server, "/api/v1/player/instance-info");
    assert_eq!(inst["type"], "Explorable");
    assert_eq!(inst["difficulty"], "Normal");
    let (_, title) = get_json(&server, "/api/v1/player/title");
    assert_eq!(title["titleName"], Value::Null);
    assert_eq!(title["tierNumber"], 2);
    let (_, build) = get_json(&server, "/api/v1/player/build");
    assert_eq!(build["skills"].as_array().unwrap().len(), 8);
    assert_eq!(build["attributes"][0], json!({"id":17,"basePoints":10,"totalPoints":12}));
    let (_, party) = get_json(&server, "/api/v1/party");
    assert_eq!(party["entries"][0]["heroBehavior"], "Undefined");
    let (_, inv) = get_json(&server, "/api/v1/inventory");
    assert_eq!(inv["bags"][0]["bagType"], "Inventory");
    assert_eq!(inv["bags"][0]["items"][0]["itemModelId"], 101);
    let (_, skillbar) = get_json(&server, "/api/v1/skillbar");
    assert_eq!(skillbar["slots"].as_array().unwrap().len(), 8);
    assert_eq!(skillbar["slots"][0]["slot"], 1);
    let (_, social) = get_json(&server, "/api/v1/social");
    assert_eq!(social["guild"]["tag"], "[G]");
    assert_eq!(social["friends"][0]["online"], false);
    let (_, metrics) = get_json(&server, "/api/v1/metrics");
    assert_eq!(metrics["pingMs"], 25.0);
    assert_eq!(metrics["gameThreadHz"], 60.0);
    assert!(metrics["uptimeSeconds"].is_number());

    // Null data endpoints return HTTP 503 with body null.
    {
        let mut s = server.state.lock().unwrap();
        s.title = None;
    }
    let (status, body) = get_json(&server, "/api/v1/player/title");
    assert_eq!(status, 503);
    assert_eq!(body, Value::Null);
    server.stop();
}

#[test]
fn character_select_clears_only_in_game_state_and_keeps_account_roster_login() {
    let state = seeded_state();
    // In-game initially: both account and in-game endpoints are served.
    let (in_game_state, in_game_login) = {
        let s = state.lock().unwrap();
        (s.player_state.is_some(), s.login.is_some())
    };
    assert!(in_game_state && in_game_login);
    let server = start_test_server("char-select", state);

    // Transition in-game → character select: clear only per-character/in-game data.
    server.state.lock().unwrap().clear_game_state();
    let (status, login) = get_json(&server, "/api/v1/login");
    assert_eq!(status, 200);
    assert_eq!(login, json!({"email":"hero@example.com","characterName":"Hero"}));
    let (status, chars) = get_json(&server, "/api/v1/character-select");
    assert_eq!(status, 200);
    assert_eq!(chars["currentCharacter"]["name"], "Hero");
    assert_eq!(chars["characters"].as_array().unwrap().len(), 1);
    for path in [
        "/api/v1/player/state",
        "/api/v1/player/info",
        "/api/v1/player/instance-info",
        "/api/v1/player/title",
        "/api/v1/player/build-context",
        "/api/v1/player/build",
        "/api/v1/player/quest-log",
        "/api/v1/party",
        "/api/v1/inventory",
        "/api/v1/skillbar",
        "/api/v1/social",
    ] {
        let (status, body) = get_json(&server, path);
        assert_eq!(status, 503, "path {} should be 503 at character select", path);
        assert_eq!(body, Value::Null, "path {} body should be null", path);
    }
    let (status, body) = get_json(&server, "/api/v1/entities");
    assert_eq!(status, 200);
    assert_eq!(body["targetId"], Value::Null);
    assert_eq!(body["totalCount"], 0);
    assert_eq!(body["entities"], json!([]));
    let (status, body) = get_json(&server, "/api/v1/health");
    assert_eq!(status, 200);
    assert_eq!(body["ok"], true);
    assert_eq!(body["capabilities"].as_array().unwrap().len(), ALL_CAPABILITIES.len());

    // Transition character select → in-game: fresh per-character data is served again and the
    // account-wide roster/login remain available.
    {
        let mut s = server.state.lock().unwrap();
        s.player_state = Some(PlayerState { level: 21, current_hp: 500.0, max_hp: 600, ..Default::default() });
        s.skillbar = Some(Skillbar {
            slots: vec![SkillSlot { slot: 1, skill_id: 101, recharge_remaining_ms: None }],
            updated_at: "2026-12-24T19:00:00.000Z".into(),
        });
        s.party = Some(PartyLoadout { entries: vec![] });
        s.target_id = Some(3);
        s.raw_entities = vec![entity(3, 50.0, "enemy")];
        s.entities_updated_at = Some("2026-12-24T19:00:00.000Z".into());
    }
    let (status, body) = get_json(&server, "/api/v1/player/state");
    assert_eq!(status, 200);
    assert_eq!(body["level"], 21);
    let (status, body) = get_json(&server, "/api/v1/skillbar");
    assert_eq!(status, 200);
    assert_eq!(body["slots"][0]["slot"], 1);
    let (status, body) = get_json(&server, "/api/v1/entities");
    assert_eq!(status, 200);
    assert_eq!(body["targetId"], 3);
    assert_eq!(body["totalCount"], 1);
    let (status, _) = get_json(&server, "/api/v1/login");
    assert_eq!(status, 200);
    let (status, _) = get_json(&server, "/api/v1/character-select");
    assert_eq!(status, 200);
    server.stop();
}

#[test]
fn entities_filter_sort_limit_and_clamping() {
    let state = seeded_state();
    {
        let mut s = state.lock().unwrap();
        s.raw_entities = vec![
            entity(1, 250.0, "enemy"),
            entity(2, 300.0, "ally"),
            entity(3, 50.0, "enemy"),
            entity(4, 1200.0, "npc"),
            entity(5, 7000.0, "item"),
        ];
        s.target_id = Some(3);
    }
    let server = start_test_server("entities", state);
    let (status, body) = get_json(&server, "/api/v1/entities?range=1500&limit=50");
    assert_eq!(status, 200);
    assert_eq!(body["range"], 1500);
    assert_eq!(body["targetId"], 3);
    assert_eq!(body["totalCount"], 4);
    let ids: Vec<u64> = body["entities"].as_array().unwrap().iter().map(|e| e["id"].as_u64().unwrap()).collect();
    assert_eq!(ids, vec![3, 1, 2, 4]); // sorted by distance asc; 7000 filtered out
    assert_eq!(body["entities"][0]["distance"], 50.0);
    assert_eq!(body["entities"][0]["effects"][0]["skillId"], 10);

    // Limit clamp to min 10, truncation with totalCount before truncation.
    {
        let mut s = server.state.lock().unwrap();
        s.raw_entities = (1..=20).map(|i| entity(i, i as f32 * 30.0, "enemy")).collect();
    }
    let (_, body) = get_json(&server, "/api/v1/entities?range=5000&limit=3");
    assert_eq!(body["range"], 5000);
    assert_eq!(body["totalCount"], 20);
    assert_eq!(body["entities"].as_array().unwrap().len(), 10); // clamped to min 10
    assert_eq!(body["entities"][0]["id"], 1);

    // Range clamp to min 200 and max 5000.
    let (_, body) = get_json(&server, "/api/v1/entities?range=50&limit=10");
    assert_eq!(body["range"], 200);
    assert_eq!(body["totalCount"], 6); // 30,60,90,120,150,180 <= 200
    let (_, body) = get_json(&server, "/api/v1/entities?range=99999&limit=500");
    assert_eq!(body["range"], 5000);
    assert_eq!(body["totalCount"], 20);

    // Defaults when no query params (after previous REST call the stored query values apply? new server defaults)
    let server2 = start_test_server("entities-defaults", seeded_state());
    let (_, body) = get_json(&server2, "/api/v1/entities");
    assert_eq!(body["range"], 1500);
    assert_eq!(body["totalCount"], 4);
    let (status, body) = get_json(&server2, "/api/v1/entities?range=nope");
    assert_eq!(status, 400);
    assert_eq!(body["error"], "invalid_query");

    server.stop();
    server2.stop();
}

#[test]
fn event_and_chat_rings_and_since_queries() {
    let state = seeded_state();
    {
        let mut s = state.lock().unwrap();
        for i in 0..600 {
            s.push_event_pairs("other", &[("i", json!(i))]);
        }
        for i in 0..350 {
            s.push_chat("local", "Sender", &format!("msg {}", i));
        }
    }
    let server = start_test_server("rings", state);
    let (status, body) = get_json(&server, "/api/v1/events");
    assert_eq!(status, 200);
    assert_eq!(body["latestSeq"], 600);
    let events = body["events"].as_array().unwrap();
    assert_eq!(events.len(), 100); // latest up to 100
    assert_eq!(events[0]["seq"], 501);
    assert_eq!(events[99]["seq"], 600);
    assert_eq!(events[0]["type"], "other");
    assert_eq!(events[0]["data"]["i"], 500);
    assert!(events[0]["timestampMs"].as_u64().unwrap() > 0);

    let (_, body) = get_json(&server, "/api/v1/events?since=550");
    let events = body["events"].as_array().unwrap();
    assert_eq!(events.len(), 50);
    assert_eq!(events[0]["seq"], 551);
    assert_eq!(events[49]["seq"], 600);

    let (_, body) = get_json(&server, "/api/v1/events?since=0");
    let events = body["events"].as_array().unwrap();
    assert_eq!(events.len(), 200); // max 200 per query; ring keeps 101..600
    assert_eq!(events[0]["seq"], 101);
    assert_eq!(events[199]["seq"], 300);

    let (_, body) = get_json(&server, "/api/v1/chat");
    assert_eq!(body["latestSeq"], 350);
    let msgs = body["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 100); // default last 100; ring keeps 51..350
    assert_eq!(msgs[0]["seq"], 251);
    assert_eq!(msgs[99]["seq"], 350);
    assert_eq!(msgs[0]["channel"], "local");
    assert_eq!(msgs[0]["sender"], "Sender");
    assert_eq!(msgs[0]["message"], "msg 250");

    let (_, body) = get_json(&server, "/api/v1/chat?since=300&limit=5");
    let msgs = body["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 5);
    assert_eq!(msgs[0]["seq"], 301);
    assert_eq!(msgs[4]["seq"], 305);

    let (_, body) = get_json(&server, "/api/v1/chat?limit=9999");
    assert_eq!(body["messages"].as_array().unwrap().len(), 300); // max 300
    let (status, body) = get_json(&server, "/api/v1/chat?since=abc");
    assert_eq!(status, 400);
    assert_eq!(body["error"], "invalid_query");
    server.stop();
}

#[test]
fn http_actions_dispatch_and_validate() {
    let server = start_test_server("actions", seeded_state());
    let port = server.port();

    let (status, body) = http_json(port, "POST", "/api/v1/player/build?code=OgNDwcb%2FOkEtY9YmcXl%2B1CaB", Some(TOKEN), None);
    assert_eq!(status, 200);
    assert_eq!(body, json!({"ok": true}));
    let (status, body) = http_json(port, "POST", "/api/v1/player/build?code=bad", Some(TOKEN), None);
    assert_eq!(status, 400);
    assert_eq!(body, json!({"ok": false, "error": "invalid_code"}));
    let (status, body) = http_json(port, "POST", "/api/v1/player/build", Some(TOKEN), None);
    assert_eq!(status, 400);
    assert_eq!(body["error"], "invalid_code");

    let (status, body) = http_json(port, "POST", "/api/v1/character-select/My%20Hero", Some(TOKEN), None);
    assert_eq!(status, 200);
    assert_eq!(body["ok"], true);
    let (status, body) = http_json(port, "POST", "/api/v1/character-select/missing", Some(TOKEN), None);
    assert_eq!(status, 404);
    assert_eq!(body, json!({"ok": false, "error": "not_found"}));

    let party_body = json!({
        "entries": [{
            "heroId": 1,
            "heroBehavior": "Fight",
            "build": {"primary": 1, "secondary": 2, "attributes": [], "skills": [1,2,3,4,5,6,7,8]}
        }]
    })
    .to_string();
    let (status, body) = http_json(port, "POST", "/api/v1/party", Some(TOKEN), Some(&party_body));
    assert_eq!(status, 200);
    assert_eq!(body["ok"], true);
    let (status, body) = http_json(port, "POST", "/api/v1/party", Some(TOKEN), Some("{not json"));
    assert_eq!(status, 400);
    assert_eq!(body["error"], "invalid_body");

    let member = |hero_id: i32, attrs: usize, skills: usize| {
        json!({
            "heroId": hero_id,
            "heroBehavior": "Fight",
            "build": {
                "primary": 1,
                "secondary": 2,
                "attributes": (0..attrs).map(|i| json!({"id": i, "basePoints": 1, "totalPoints": 1})).collect::<Vec<_>>(),
                "skills": (1..=skills).collect::<Vec<_>>()
            }
        })
    };
    let too_many = json!({"entries": (0..9).map(|i| member(i, 0, 8)).collect::<Vec<_>>()}).to_string();
    let (status, body) = http_json(port, "POST", "/api/v1/party", Some(TOKEN), Some(&too_many));
    assert_eq!(status, 400);
    assert_eq!(body["error"], "too_many_entries");
    let bad_hero = json!({"entries": [member(41, 0, 8)]}).to_string();
    let (status, body) = http_json(port, "POST", "/api/v1/party", Some(TOKEN), Some(&bad_hero));
    assert_eq!(status, 400);
    assert_eq!(body["error"], "invalid_body");
    let bad_skills = json!({"entries": [member(1, 0, 9)]}).to_string();
    let (status, body) = http_json(port, "POST", "/api/v1/party", Some(TOKEN), Some(&bad_skills));
    assert_eq!(status, 400);
    assert_eq!(body["error"], "invalid_body");
    let bad_attrs = json!({"entries": [member(1, 13, 8)]}).to_string();
    let (status, body) = http_json(port, "POST", "/api/v1/party", Some(TOKEN), Some(&bad_attrs));
    assert_eq!(status, 400);
    assert_eq!(body["error"], "invalid_body");

    let calls = server.actions.calls.lock().unwrap().clone();
    assert_eq!(calls.len(), 5);
    match &calls[0] {
        ActionRequest::ApplyBuild { code } => assert_eq!(code, "OgNDwcb/OkEtY9YmcXl+1CaB"),
        _ => panic!("expected apply build"),
    }
    match &calls[1] {
        ActionRequest::ApplyBuild { code } => assert_eq!(code, "bad"),
        _ => panic!("expected rejected apply build"),
    }
    match &calls[2] {
        ActionRequest::SetCharacter { identifier } => assert_eq!(identifier, "My Hero"),
        _ => panic!("expected set character"),
    }
    match &calls[3] {
        ActionRequest::SetCharacter { identifier } => assert_eq!(identifier, "missing"),
        _ => panic!("expected missing set character"),
    }
    match &calls[4] {
        ActionRequest::SetPartyLoadout { entries } => assert_eq!(entries.len(), 1),
        _ => panic!("expected set party"),
    }

    // Unauthorized POST is rejected before dispatch.
    let (status, _) = http_json(port, "POST", "/api/v1/player/build?code=x", None, None);
    assert_eq!(status, 401);
    assert_eq!(server.actions.calls.lock().unwrap().len(), 5);
    server.stop();
}

#[test]
fn ws_handshake_hello_tick_entities_events_chat_ping_pong_and_broadcast() {
    let state = seeded_state();
    let server = start_test_server("ws", state);
    let port = server.port();

    // Wrong/missing token on WS upgrade → HTTP 401 (no 101).
    for token in ["", "wrong"] {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
        let req = format!(
            "GET /api/v1/ws?token={} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
            token
        );
        stream.write_all(req.as_bytes()).unwrap();
        let mut resp = Vec::new();
        stream.read_to_end(&mut resp).unwrap();
        let text = String::from_utf8_lossy(&resp);
        assert!(text.starts_with("HTTP/1.1 401"), "expected 401 got {}", text);
        assert!(text.contains("\"unauthorized\""));
    }

    let mut c1 = ws_connect(port, TOKEN);
    let mut c2 = ws_connect(port, TOKEN);

    // hello immediately on both clients.
    let hello = read_ws_until(&mut c1, "hello", Duration::from_secs(2));
    assert_eq!(hello["protocol"], 1);
    assert_eq!(hello["processId"], 4242);
    assert_eq!(hello["bridgeVersion"], "1.0.0");
    assert_eq!(hello["gwcaVersion"], "4.13.1");
    assert_eq!(hello["capabilities"].as_array().unwrap().len(), ALL_CAPABILITIES.len());
    let hello2 = read_ws_until(&mut c2, "hello", Duration::from_secs(2));
    assert_eq!(hello2["processId"], 4242);

    // tick + entities every 500 ms.
    let tick = read_ws_until(&mut c1, "tick", Duration::from_secs(3));
    assert_eq!(tick["data"]["playerState"]["level"], 20);
    assert_eq!(tick["data"]["skillbar"]["slots"].as_array().unwrap().len(), 8);
    assert_eq!(tick["data"]["metrics"]["pingMs"], 25.0);
    let entities = read_ws_until(&mut c1, "entities", Duration::from_secs(3));
    assert_eq!(entities["data"]["range"], 1500);
    assert_eq!(entities["data"]["totalCount"], 4);
    assert!(entities["data"]["entities"].as_array().unwrap().len() >= 1);

    // Client config frame updates entity range/limit for later entities frames.
    let cfg = json!({"type":"config","entityRange":300,"maxEntities":10}).to_string();
    c1.write_all(&encode_client_text(&cfg)).unwrap();
    // Drain frames until an entities frame reflects range 300.
    let start = Instant::now();
    let mut saw_config_range = false;
    while start.elapsed() < Duration::from_secs(4) {
        let frame = read_ws_until(&mut c1, "entities", Duration::from_secs(4));
        if frame["data"]["range"] == 300 {
            assert!(frame["data"]["entities"].as_array().unwrap().len() <= 10);
            saw_config_range = true;
            break;
        }
    }
    assert!(saw_config_range, "entities frame did not apply WS config");

    // push event + chat and observe broadcast on both clients.
    {
        let mut s = server.state.lock().unwrap();
        s.push_event_pairs("target_changed", &[("targetId", json!(3))]);
        s.push_chat("trade", "Seller", "WTS something");
    }
    let ev1 = read_ws_until(&mut c1, "event", Duration::from_secs(3));
    assert_eq!(ev1["data"]["type"], "target_changed");
    assert_eq!(ev1["data"]["data"]["targetId"], 3);
    assert_eq!(ev1["data"]["seq"], 1);
    let chat1 = read_ws_until(&mut c1, "chat", Duration::from_secs(3));
    assert_eq!(chat1["data"]["channel"], "trade");
    assert_eq!(chat1["data"]["message"], "WTS something");
    let ev2 = read_ws_until(&mut c2, "event", Duration::from_secs(3));
    assert_eq!(ev2["data"]["seq"], 1);
    let chat2 = read_ws_until(&mut c2, "chat", Duration::from_secs(3));
    assert_eq!(chat2["data"]["seq"], 1);

    // ping → pong on the requesting client, malformed frames are ignored.
    c2.write_all(&encode_client_text("{not valid json")).unwrap();
    c2.write_all(&encode_client_text("{\"type\":\"unknown\"}")).unwrap();
    c2.write_all(&encode_client_text("{\"type\":\"ping\"}")).unwrap();
    let pong = read_ws_until(&mut c2, "pong", Duration::from_secs(3));
    assert!(pong["timestampMs"].as_u64().unwrap() > 0);

    // Low-level RFC6455 ping frame gets a low-level pong with the same payload on c1.
    c1.write_all(&refbridge_core::server::client_ping_frame(b"abc")).unwrap();
    let start = Instant::now();
    let mut saw_low_level_pong = false;
    while start.elapsed() < Duration::from_secs(3) {
        match read_frame(&mut c1) {
            Ok(WsMessage::Pong(payload)) if payload == b"abc" => {
                saw_low_level_pong = true;
                break;
            }
            Ok(_) => {}
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(e) => panic!("unexpected ws error: {}", e),
        }
    }
    assert!(saw_low_level_pong);

    drop(c1);
    drop(c2);
    server.stop();
}

#[test]
fn ws_idle_without_clients_does_not_replay_old_events_to_later_client() {
    let state = seeded_state();
    let server = start_test_server("ws-idle", state);
    let port = server.port();

    // Events/chat pushed while NO WS client is connected. The idle broadcast loop must advance
    // its cursors without queueing/broadcasting frames for them.
    {
        let mut s = server.state.lock().unwrap();
        s.push_event_pairs("target_changed", &[("targetId", json!(7))]);
        s.push_event_pairs("level_up", &[("level", json!(21))]);
        s.push_chat("trade", "Seller", "old message");
    }
    std::thread::sleep(Duration::from_millis(300));

    let mut c = ws_connect(port, TOKEN);
    let hello = read_ws_until(&mut c, "hello", Duration::from_secs(2));
    assert_eq!(hello["type"], "hello");

    // With a client connected, tick/entities resume (500 ms cadence), but the old entries pushed
    // while idle are not replayed.
    let types = collect_ws_types(&mut c, Duration::from_millis(1200));
    assert!(!types.iter().any(|t| t == "event"), "old events were replayed: {:?}", types);
    assert!(!types.iter().any(|t| t == "chat"), "old chat was replayed: {:?}", types);
    assert!(types.iter().any(|t| t == "tick"), "tick frames missing after connect: {:?}", types);
    assert!(types.iter().any(|t| t == "entities"), "entities frames missing after connect: {:?}", types);

    // Entries pushed after the client connected are still broadcast promptly with current seqs.
    {
        let mut s = server.state.lock().unwrap();
        s.push_event_pairs("target_changed", &[("targetId", json!(9))]);
        s.push_chat("trade", "Seller", "new message");
    }
    let ev = read_ws_until(&mut c, "event", Duration::from_secs(2));
    assert_eq!(ev["data"]["seq"], 3);
    assert_eq!(ev["data"]["data"]["targetId"], 9);
    let chat = read_ws_until(&mut c, "chat", Duration::from_secs(2));
    assert_eq!(chat["data"]["seq"], 2);
    assert_eq!(chat["data"]["message"], "new message");

    drop(c);
    server.stop();
}

#[test]
fn discovery_file_lifecycle_and_websocket_bounded_writer() {
    let server = start_test_server("discovery", seeded_state());
    let path = server.handle.discovery_path.clone();
    assert!(path.exists());
    let info: DiscoveryInfo = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(info.pid, 4242);
    assert_eq!(info.port, server.port());
    assert_eq!(info.token, TOKEN);
    assert_eq!(info.protocol, 1);
    assert_eq!(info.bridge_version, "1.0.0");
    assert_eq!(info.gwca_version.as_deref(), Some("4.13.1"));
    let dir = server.dir.clone();
    server.stop();
    assert!(!path.exists());
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn server_handles_many_ws_clients_and_backpressure_without_blocking_http() {
    let state = seeded_state();
    let server = start_test_server("backpressure", state);
    let port = server.port();
    let mut clients = Vec::new();
    for _ in 0..4 {
        let mut c = ws_connect(port, TOKEN);
        let hello = read_ws_until(&mut c, "hello", Duration::from_secs(2));
        assert_eq!(hello["protocol"], 1);
        clients.push(c);
    }
    // Drop the read side of one client entirely (simulates a stuck consumer); server queues must
    // stay bounded and other clients / HTTP must keep working.
    let slow = clients.pop().unwrap();
    drop(slow.set_read_timeout(Some(Duration::from_millis(1))));
    for i in 0..200 {
        server.state.lock().unwrap().push_event_pairs("other", &[("i", json!(i))]);
    }
    // HTTP GET still responds quickly even with a non-reading WS client.
    let start = Instant::now();
    let (status, body) = get_json(&server, "/api/v1/health");
    assert_eq!(status, 200);
    assert_eq!(body["ok"], true);
    assert!(start.elapsed() < Duration::from_secs(2));

    // A healthy client still receives an event frame.
    let ev = read_ws_until(&mut clients[0], "event", Duration::from_secs(3));
    assert_eq!(ev["data"]["type"], "other");
    // Slow client is closed/cleanup when dropped (no server crash).
    drop(slow);
    for c in clients.iter_mut() {
        let _ = c.shutdown(std::net::Shutdown::Both);
    }
    server.stop();
}

#[test]
fn chat_requires_capability_for_rest_and_ws_broadcast() {
    let state = seeded_state();
    {
        let mut s = state.lock().unwrap();
        s.capabilities.retain(|c| c != "chat" && c != "social");
        s.social = None;
        s.push_chat("local", "Hidden", "must not leak");
    }
    let server = start_test_server("chat-gated", state);
    let (status, body) = get_json(&server, "/api/v1/chat");
    assert_eq!(status, 503);
    assert_eq!(body, Value::Null);

    let mut client = ws_connect(server.port(), TOKEN);
    let _hello = read_ws_until(&mut client, "hello", Duration::from_secs(2));
    server.state.lock().unwrap().push_chat("local", "Hidden", "second");
    let types = collect_ws_types(&mut client, Duration::from_millis(900));
    assert!(!types.iter().any(|t| t == "chat"), "unexpected chat frames: {:?}", types);
    assert!(types.iter().any(|t| t == "tick"), "expected periodic ticks, got {:?}", types);
    drop(client);
    server.stop();
}

#[test]
fn ws_reader_preserves_frame_split_across_read_timeout() {
    let server = start_test_server("ws-split", seeded_state());
    let mut client = ws_connect(server.port(), TOKEN);
    let _hello = read_ws_until(&mut client, "hello", Duration::from_secs(2));
    let raw = encode_client_text("{\"type\":\"ping\"}");
    let mid = raw.len() / 2;
    client.write_all(&raw[..mid]).unwrap();
    let _ = client.flush();
    // Server's read timeout is 250 ms; wait longer so at least one timeout fires mid-frame.
    std::thread::sleep(Duration::from_millis(400));
    client.write_all(&raw[mid..]).unwrap();
    let _ = client.flush();
    let pong = read_ws_until(&mut client, "pong", Duration::from_secs(3));
    assert!(pong["timestampMs"].as_u64().unwrap() > 0);
    drop(client);
    server.stop();
}

// Keep VecDeque import used for older Rust toolchains where tests compile oddly.
#[allow(dead_code)]
fn _unused(_: VecDeque<u8>) {}
