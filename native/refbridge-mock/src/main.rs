//! ReforgedBridge mock server: same protocol core as the injected DLL but with synthetic data,
//! simulated events/chat and local action handling. Used for local E2E, protocol demos and tests.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::json;

use refbridge_core::actions::{ActionDispatcher, ActionReply, ActionRequest};
use refbridge_core::discovery::bridge_dir;
use refbridge_core::logging::log_info;
use refbridge_core::model::*;
use refbridge_core::port::preferred_port_from_env;
use refbridge_core::server::start_server;
use refbridge_core::state::{lock_state, shared_state, BridgeState, SharedState};
use refbridge_core::util::{iso8601, now_ms, random_token};
use refbridge_core::{ALL_CAPABILITIES, BRIDGE_VERSION, DEFAULT_MAX_ENTITIES, DEFAULT_RANGE};

static STOP: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
unsafe extern "system" fn console_ctrl_handler(ctrl_type: u32) -> i32 {
    // CTRL_C_EVENT=0, CTRL_BREAK_EVENT=1, CTRL_CLOSE_EVENT=2, CTRL_LOGOFF_EVENT=5, CTRL_SHUTDOWN_EVENT=6
    match ctrl_type {
        0 | 1 | 2 | 5 | 6 => {
            STOP.store(true, Ordering::SeqCst);
            1
        }
        _ => 0,
    }
}

#[cfg(windows)]
fn install_ctrl_handler() {
    extern "system" {
        fn SetConsoleCtrlHandler(
            handler: Option<unsafe extern "system" fn(u32) -> i32>,
            add: i32,
        ) -> i32;
    }
    unsafe {
        let _ = SetConsoleCtrlHandler(Some(console_ctrl_handler), 1);
    }
}

#[cfg(not(windows))]
fn install_ctrl_handler() {}

struct MockActions {
    state: SharedState,
}

impl ActionDispatcher for MockActions {
    fn dispatch(&self, request: ActionRequest) -> ActionReply {
        let mut state = lock_state(&self.state);
        if !state.ok {
            return ActionReply::fail(503, "unsupported");
        }
        match request {
            ActionRequest::ApplyBuild { code } => {
                if code.trim().is_empty() {
                    return ActionReply::fail(400, "invalid_code");
                }
                ActionReply::ok()
            }
            ActionRequest::SetCharacter { identifier } => {
                let wanted = identifier.to_lowercase();
                let found = state
                    .characters
                    .iter()
                    .find(|c| c.uuid.to_lowercase() == wanted || c.name.to_lowercase() == wanted)
                    .cloned();
                match found {
                    Some(ch) => {
                        if let Some(login) = state.login.as_mut() {
                            login.character_name = ch.name.clone();
                        }
                        state.current_character = Some(ch);
                        ActionReply::ok()
                    }
                    None => ActionReply::fail(404, "not_found"),
                }
            }
            ActionRequest::SetPartyLoadout { entries } => {
                if let Err((code, _)) = validate_party_loadout(&entries) {
                    return ActionReply::fail(400, code);
                }
                state.party = Some(PartyLoadout { entries });
                ActionReply::ok()
            }
        }
    }
}

fn initial_characters() -> Vec<Character> {
    vec![
        Character {
            uuid: "11111111-1111-4111-8111-111111111111".into(),
            name: "Mock Hero".into(),
            primary: 1,
            secondary: 3,
            campaign: json!("Prophecies"),
            map_id: 140,
            level: 20,
            pvp: false,
        },
        Character {
            uuid: "22222222-2222-4222-8222-222222222222".into(),
            name: "Mesmer Alt".into(),
            primary: 5,
            secondary: 6,
            campaign: json!("Factions"),
            map_id: 500,
            level: 12,
            pvp: false,
        },
        Character {
            uuid: "33333333-3333-4333-8333-333333333333".into(),
            name: "Pvp Test".into(),
            primary: 2,
            secondary: 4,
            campaign: json!("Core"),
            map_id: 1,
            level: 20,
            pvp: true,
        },
    ]
}

fn mock_build(primary: u32, secondary: u32, offset: u32) -> BuildEntry {
    BuildEntry {
        primary,
        secondary,
        attributes: vec![
            AttributeEntry { id: 17 + offset, base_points: 10, total_points: 12 },
            AttributeEntry { id: 18 + offset, base_points: 8, total_points: 8 },
        ],
        skills: vec![
            1 + offset,
            2 + offset,
            3 + offset,
            4 + offset,
            5 + offset,
            6 + offset,
            7 + offset,
            8 + offset,
        ],
    }
}

fn initial_party() -> PartyLoadout {
    PartyLoadout {
        entries: vec![
            PartyMember { hero_id: 0, hero_behavior: "Undefined".into(), build: mock_build(1, 3, 0) },
            PartyMember { hero_id: 1, hero_behavior: "Fight".into(), build: mock_build(1, 2, 10) },
            PartyMember { hero_id: 2, hero_behavior: "Guard".into(), build: mock_build(3, 5, 20) },
        ],
    }
}

fn initial_inventory() -> InventoryInfo {
    InventoryInfo {
        bags: vec![
            InventoryBag {
                bag_type: "Inventory".into(),
                items: vec![
                    InventoryItem {
                        item_model_id: 101,
                        name: Some("Mock Sword".into()),
                        quantity: 1,
                        item_type: Some("Sword".into()),
                        value: Some(120),
                        model_file_id: Some(101),
                    },
                    InventoryItem {
                        item_model_id: 202,
                        name: Some("Mock Dye".into()),
                        quantity: 3,
                        item_type: Some("Dye".into()),
                        value: Some(10),
                        model_file_id: Some(202),
                    },
                ],
            },
            InventoryBag {
                bag_type: "Belt".into(),
                items: vec![InventoryItem {
                    item_model_id: 303,
                    name: Some("Mock Tonic".into()),
                    quantity: 2,
                    item_type: Some("Usable".into()),
                    value: Some(5),
                    model_file_id: Some(303),
                }],
            },
        ],
    }
}

fn make_entity(
    id: u32,
    entity_type: &str,
    name: Option<&str>,
    primary: Option<u32>,
    secondary: Option<u32>,
    level: Option<u32>,
    hp: Option<f32>,
    max_hp: Option<f32>,
    dx: f32,
    dy: f32,
    alive: bool,
    effects: Vec<EntityEffect>,
) -> BridgeEntity {
    BridgeEntity {
        id,
        entity_type: entity_type.into(),
        name: name.map(|s| s.to_string()),
        primary,
        secondary,
        level,
        hp,
        max_hp,
        x: 1234.5 + dx,
        y: -567.25 + dy,
        distance: (dx * dx + dy * dy).sqrt(),
        alive,
        effects,
    }
}

fn initial_entities() -> Vec<BridgeEntity> {
    vec![
        make_entity(1, "player", Some("Mock Hero"), Some(1), Some(3), Some(20), Some(480.5), Some(600.0), 0.0, 0.0, true, vec![]),
        make_entity(2, "ally", Some("Hero Ally"), Some(3), Some(5), Some(20), Some(520.0), Some(600.0), 90.0, 40.0, true, vec![EntityEffect { skill_id: 101, remaining_ms: Some(4200) }]),
        make_entity(3, "enemy", Some("Charr Axe Fiend"), Some(1), Some(0), Some(18), Some(0.72), Some(1.0), 240.0, 110.0, true, vec![EntityEffect { skill_id: 202, remaining_ms: Some(3000) }]),
        make_entity(4, "enemy", Some("Charr Hunter"), Some(2), Some(0), Some(17), Some(0.55), Some(1.0), 520.0, -180.0, true, vec![]),
        make_entity(5, "enemy", Some("Charr Shaman"), Some(6), Some(0), Some(19), Some(0.9), Some(1.0), 880.0, 320.0, true, vec![]),
        make_entity(6, "npc", Some("Merchant"), Some(0), Some(0), Some(10), Some(1.0), Some(1.0), 140.0, -60.0, true, vec![]),
        make_entity(7, "npc", Some("Town Crier"), None, None, Some(5), Some(1.0), Some(1.0), 1850.0, 600.0, true, vec![]),
        make_entity(8, "item", Some("Dropped Dye"), None, None, None, None, None, 300.0, 150.0, true, vec![]),
        make_entity(9, "gadget", None, None, None, None, None, None, 760.0, 40.0, true, vec![]),
    ]
}

fn initial_social() -> Social {
    Social {
        guild: Some(GuildInfo { name: "Reforged Demo".into(), tag: "[RFD]".into() }),
        members: vec![
            GuildMember { name: "Mock Hero".into(), rank: Some(3), online: Some(true) },
            GuildMember { name: "Mesmer Alt".into(), rank: Some(2), online: Some(false) },
            GuildMember { name: "Guild Leader".into(), rank: Some(5), online: Some(true) },
        ],
        friends: vec![
            FriendInfo { name: "Friend One".into(), online: true },
            FriendInfo { name: "Friend Two".into(), online: false },
        ],
        updated_at: iso8601(now_ms()),
    }
}

fn initial_state(scenario: &str) -> BridgeState {
    let pid = std::process::id();
    let mut state = BridgeState::new(pid, BRIDGE_VERSION, Some("4.13.1".into()));
    if scenario == "offline" {
        state.set_error("gwca unavailable (mock)");
        return state;
    }
    let caps: Vec<&str> = if scenario == "degraded" {
        ALL_CAPABILITIES.iter().copied().filter(|c| *c != "chat" && *c != "social").collect()
    } else {
        ALL_CAPABILITIES.to_vec()
    };
    state.set_ok(&caps);
    let characters = initial_characters();
    state.login = Some(Login { email: "hero@example.com".into(), character_name: "Mock Hero".into() });
    state.current_character = Some(characters[0].clone());
    state.characters = characters;
    state.player_state = Some(PlayerState {
        current_experience: 123_456,
        level: 20,
        current_luxon: 1000,
        current_kurzick: 2000,
        current_imperial: 3000,
        current_balthazar: 4000,
        max_luxon: 10_000,
        max_kurzick: 10_000,
        max_imperial: 10_000,
        max_balthazar: 10_000,
        total_luxon: 50_000,
        total_kurzick: 60_000,
        total_imperial: 70_000,
        total_balthazar: 80_000,
        current_hp: 480.5,
        max_hp: 600,
        current_energy: 32.5,
        max_energy: 42,
        primary_profession: 1,
        secondary_profession: 3,
        pos_x: 1234.5,
        pos_y: -567.25,
    });
    state.info = Some(PlayerInfo {
        uuid: "11111111-1111-4111-8111-111111111111".into(),
        email: "hero@example.com".into(),
        character_name: "Mock Hero".into(),
        account_name: "Mock Account".into(),
        wins: 12,
        losses: 3,
        rating: 1500,
        qualifier_points: 4,
        rank: 2,
        tournament_reward_points: 9,
    });
    state.instance = Some(InstanceInfo {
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
    state.title = Some(TitleInfo {
        id: 7,
        title_name: None,
        is_percentage: true,
        current_points: 100,
        points_for_current_rank: 50,
        points_for_next_rank: 200,
        tier_number: 2,
        max_tier_number: 5,
    });
    state.build_context = Some(BuildContext {
        primary_profession_id: 1,
        unlocked_professions: 5,
        unlocked_character_skills: (1..=20).collect(),
    });
    state.build = Some(mock_build(1, 3, 0));
    state.quest_log = Some(QuestLog {
        current_quest_id: 42,
        quests: vec![QuestEntry { quest_id: 1, map_from: 10 }, QuestEntry { quest_id: 2, map_from: 20 }],
    });
    state.party = Some(initial_party());
    state.inventory = Some(initial_inventory());
    state.target_id = Some(3);
    state.raw_entities = initial_entities();
    state.entities_updated_at = Some(iso8601(now_ms()));
    state.entity_range = DEFAULT_RANGE;
    state.entity_limit = DEFAULT_MAX_ENTITIES;
    state.skillbar = Some(Skillbar {
        slots: (1..=8)
            .map(|slot| SkillSlot {
                slot,
                skill_id: 100 + slot,
                recharge_remaining_ms: Some(slot * 1200),
            })
            .collect(),
        updated_at: iso8601(now_ms()),
    });
    if scenario != "degraded" {
        state.social = Some(initial_social());
    }
    state.ping_ms = Some(28.0);
    state.game_thread_hz = Some(60.0);
    state.metrics_updated_at = Some(iso8601(now_ms()));
    state
}

fn update_mock(state: &mut BridgeState, elapsed_ms: u64, target_cycle: u32, dead: bool) {
    let t = elapsed_ms as f32 / 1000.0;
    let now = iso8601(now_ms());
    if let Some(ps) = state.player_state.as_mut() {
        // Player state varying over time.
        let hp_frac = 0.78 + 0.12 * (t * 0.7).sin();
        ps.current_hp = (ps.max_hp as f32 * hp_frac).round() as f32;
        ps.current_energy = 20.0 + 12.0 * (t * 1.3).cos();
        ps.pos_x = 1234.5 + (t * 0.4).sin() * 35.0;
        ps.pos_y = -567.25 + (t * 0.3).cos() * 25.0;
    }
    // Entities: drift positions slightly, recompute distances, update effects.
    let target_cycle_entity = if target_cycle % 2 == 0 { 3 } else { 4 };
    for e in state.raw_entities.iter_mut() {
        if e.id == 1 {
            if let Some(ps) = &state.player_state {
                e.x = ps.pos_x;
                e.y = ps.pos_y;
                e.hp = Some(ps.current_hp);
            }
            e.distance = 0.0;
        } else {
            let phase = (e.id as f32) * 0.9;
            e.x += (t + phase).sin() * 0.15;
            e.y += (t + phase * 1.3).cos() * 0.15;
            if let Some(ps) = &state.player_state {
                let dx = e.x - ps.pos_x;
                let dy = e.y - ps.pos_y;
                e.distance = (dx * dx + dy * dy).sqrt();
            }
        }
        for eff in e.effects.iter_mut() {
            if let Some(rem) = eff.remaining_ms.as_mut() {
                *rem = rem.saturating_sub(250);
                if *rem == 0 {
                    *rem = 6000;
                }
            }
        }
    }
    if let Some(e3) = state.raw_entities.iter_mut().find(|e| e.id == 3) {
        e3.alive = !dead;
        e3.hp = Some(if dead { 0.0 } else { 0.72 });
    }
    // Skillbar cooldown countdown (8 slots, looping cooldowns).
    if let Some(sb) = state.skillbar.as_mut() {
        for slot in sb.slots.iter_mut() {
            if let Some(rem) = slot.recharge_remaining_ms.as_mut() {
                *rem = rem.saturating_sub(250);
                if *rem == 0 {
                    *rem = slot.slot * 1500;
                }
            }
        }
        sb.updated_at = now.clone();
    }
    state.target_id = Some(target_cycle_entity);
    state.entities_updated_at = Some(now.clone());
    if let Some(metrics) = state.metrics_updated_at.as_mut() {
        *metrics = now.clone();
    }
    let ping = 22.0 + ((t * 0.9).sin() + 1.0) * 9.0;
    state.ping_ms = Some((ping * 10.0).round() / 10.0);
    state.game_thread_hz = Some(60.0 + ((t * 0.5).sin() * 0.4 * 10.0).round() / 10.0);
}

fn main() {
    install_ctrl_handler();
    let dir: PathBuf = bridge_dir();
    let token = std::env::var("REFBRIDGE_TOKEN")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(random_token);
    let preferred_port = preferred_port_from_env();
    let mode = std::env::var("REFBRIDGE_MOCK").unwrap_or_else(|_| "ok".into());
    let mut scenario: String = if mode.eq_ignore_ascii_case("gwca-fail") || mode == "0" {
        "offline".into()
    } else {
        "default".into()
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--scenario" && i + 1 < args.len() {
            scenario = match args[i + 1].as_str() {
                "offline" => "offline".into(),
                "degraded" => "degraded".into(),
                _ => "default".into(),
            };
            i += 2;
        } else if let Some(value) = args[i].strip_prefix("--scenario=") {
            scenario = match value {
                "offline" => "offline".into(),
                "degraded" => "degraded".into(),
                _ => "default".into(),
            };
            i += 1;
        } else {
            i += 1;
        }
    }
    if let Ok(env_scenario) = std::env::var("REFBRIDGE_MOCK_SCENARIO") {
        match env_scenario.trim().to_ascii_lowercase().as_str() {
            "offline" => scenario = "offline".into(),
            "degraded" => scenario = "degraded".into(),
            _ => {}
        }
    }
    let exit_after_ms: Option<u64> = std::env::var("REFBRIDGE_MOCK_EXIT_AFTER_MS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok());

    let state = shared_state(initial_state(&scenario));
    let actions: Arc<dyn ActionDispatcher> = Arc::new(MockActions { state: state.clone() });
    let mut server = match start_server(dir.clone(), preferred_port, token, state.clone(), actions) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("refbridge-mock: failed to start server: {}", err);
            std::process::exit(1);
        }
    };
    log_info(
        &dir,
        &format!(
            "refbridge-mock started pid={} port={} scenario={}",
            std::process::id(),
            server.port,
            scenario
        ),
    );
    println!("refbridge-mock listening on 127.0.0.1:{}", server.port);
    println!("discovery: {}", server.discovery_path.display());
    let _ = std::io::Write::flush(&mut std::io::stdout());

    let started = Instant::now();
    let mut target_cycle: u32 = 0;
    let mut next_target_ms: u64 = 1200;
    let mut next_skill_ms: u64 = 900;
    let mut next_chat_ms: u64 = 1400;
    let mut next_death_ms: u64 = 9000;
    let mut death_respawn_at_ms: Option<u64> = None;
    let mut next_level_ms: u64 = 30_000;
    let mut level: u32 = 20;
    let mut skill_index: u32 = 0;
    let mut chat_index: usize = 0;
    let chat_lines: [(&str, &str, &str); 6] = [
        ("trade", "Trade Seller", "WTS unidentified dyes 5k each"),
        ("local", "Mock Hero", "Anyone up for a mission run?"),
        ("guild", "Guild Leader", "Guild event starts in 10 minutes!"),
        ("team", "Hero Ally", "Ready when you are."),
        ("all", "Trade Buyer", "WTB Charr hides, paying well"),
        ("system", "System", "Mock bridge chat stream active."),
    ];

    while !STOP.load(Ordering::SeqCst) {
        if let Some(limit) = exit_after_ms {
            if started.elapsed().as_millis() as u64 >= limit {
                break;
            }
        }
        thread::sleep(Duration::from_millis(250));
        if scenario == "offline" {
            continue;
        }
        let elapsed = started.elapsed().as_millis() as u64;
        {
            let mut st = lock_state(&state);
            if !st.ok {
                continue;
            }
            if elapsed >= next_target_ms {
                next_target_ms = elapsed + 2400;
                target_cycle = target_cycle.wrapping_add(1);
                let new_target = if target_cycle % 2 == 0 { 3 } else { 4 };
                st.target_id = Some(new_target);
                st.push_event_pairs("target_changed", &[("targetId", json!(new_target))]);
            }
            if death_respawn_at_ms.is_none() && elapsed >= next_death_ms {
                st.push_event_pairs("player_died", &[]);
                death_respawn_at_ms = Some(elapsed + 1400);
            } else if let Some(respawn_at) = death_respawn_at_ms {
                if elapsed >= respawn_at {
                    death_respawn_at_ms = None;
                    next_death_ms = elapsed + 12_000;
                    st.push_event_pairs("player_respawned", &[]);
                }
            }
            update_mock(&mut st, elapsed, target_cycle, death_respawn_at_ms.is_some());
            if elapsed >= next_skill_ms {
                next_skill_ms = elapsed + 1800;
                skill_index = (skill_index + 1) % 8;
                let skill_id = 101 + skill_index;
                let target_id = st.target_id.unwrap_or(0);
                st.push_event_pairs(
                    "skill_used",
                    &[("skillId", json!(skill_id)), ("targetId", json!(target_id))],
                );
            }
            if st.has_capability("chat") && elapsed >= next_chat_ms {
                next_chat_ms = elapsed + 1600;
                let (channel, sender, message) = chat_lines[chat_index % chat_lines.len()];
                chat_index += 1;
                st.push_chat(channel, sender, message);
            }
            if elapsed >= next_level_ms {
                next_level_ms = elapsed + 30_000;
                level += 1;
                if let Some(ps) = st.player_state.as_mut() {
                    ps.level = level;
                }
                st.push_event_pairs("level_up", &[("level", json!(level))]);
            }
        }
    }

    log_info(&dir, "refbridge-mock stopping");
    server.stop();
    drop(server);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_scenario_reports_health_failure_and_no_capabilities() {
        let state = initial_state("offline");
        assert!(!state.ok);
        assert!(state.capabilities.is_empty());
        assert!(state.error.as_deref().unwrap_or("").contains("gwca unavailable"));
        assert!(state.player_state.is_none());
        let shared = shared_state(state);
        let actions = MockActions { state: shared.clone() };
        assert_eq!(actions.dispatch(ActionRequest::ApplyBuild { code: "abc".into() }).status, 503);
        assert!(!actions.dispatch(ActionRequest::ApplyBuild { code: "abc".into() }).ok);
    }

    #[test]
    fn default_and_degraded_scenarios_populate_full_and_partial_payloads() {
        let state = initial_state("default");
        assert!(state.ok);
        assert_eq!(state.capabilities.len(), ALL_CAPABILITIES.len());
        assert!(state.login.is_some());
        assert!(state.player_state.is_some());
        assert!(state.info.is_some());
        assert!(state.instance.is_some());
        assert!(state.title.is_some());
        assert!(state.build_context.is_some());
        assert!(state.build.is_some());
        assert!(state.quest_log.is_some());
        assert!(state.party.is_some());
        let inventory = state.inventory.as_ref().unwrap();
        assert!(inventory.bags.iter().all(|bag| !bag.items.is_empty()));
        assert!(inventory
            .bags
            .iter()
            .flat_map(|bag| bag.items.iter())
            .all(|item| item.name.as_deref().map(|n| !n.is_empty()).unwrap_or(false)));
        assert_eq!(state.skillbar.as_ref().unwrap().slots.len(), 8);
        assert!(state.social.is_some());
        assert!(state.raw_entities.len() >= 6 && state.raw_entities.len() <= 12);
        assert!(state.target_id.is_some());
        let entity_types: std::collections::HashSet<String> =
            state.raw_entities.iter().map(|e| e.entity_type.clone()).collect();
        for expected in ["player", "ally", "enemy", "npc", "item"] {
            assert!(entity_types.contains(expected), "missing entity type {}", expected);
        }
        assert!(state.raw_entities.iter().any(|e| !e.effects.is_empty()));

        let degraded = initial_state("degraded");
        assert!(degraded.ok);
        assert!(!degraded.has_capability("chat"));
        assert!(!degraded.has_capability("social"));
        assert!(degraded.social.is_none());
        assert!(degraded.has_capability("state"));
    }

    #[test]
    fn mock_actions_validate_and_update_state() {
        let shared = shared_state(initial_state("default"));
        let actions = MockActions { state: shared.clone() };
        assert!(actions.dispatch(ActionRequest::ApplyBuild { code: "OgNDwcb".into() }).ok);
        assert_eq!(actions.dispatch(ActionRequest::SetCharacter { identifier: "missing".into() }).status, 404);
        assert!(actions.dispatch(ActionRequest::SetCharacter { identifier: "Mesmer Alt".into() }).ok);
        assert_eq!(shared.lock().unwrap().current_character.as_ref().unwrap().name, "Mesmer Alt");
        let entries = initial_party().entries;
        assert!(actions.dispatch(ActionRequest::SetPartyLoadout { entries }).ok);
        assert!(shared.lock().unwrap().party.as_ref().unwrap().entries.len() >= 1);
    }

    #[test]
    fn synthetic_state_varies_over_time() {
        let mut state = initial_state("default");
        let hp0 = state.player_state.as_ref().unwrap().current_hp;
        let cd0 = state.skillbar.as_ref().unwrap().slots[0].recharge_remaining_ms.unwrap();
        update_mock(&mut state, 1250, 1, false);
        let hp1 = state.player_state.as_ref().unwrap().current_hp;
        let cd1 = state.skillbar.as_ref().unwrap().slots[0].recharge_remaining_ms.unwrap();
        assert_ne!(hp0, hp1);
        assert!(cd1 < cd0);
        assert_eq!(state.target_id, Some(4));
    }
}
