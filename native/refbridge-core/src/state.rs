//! In-memory snapshot store shared between the data source (mock / GWCA worker) and HTTP/WS
//! handlers. HTTP handlers only ever read cached data from this store.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::Value;

use crate::model::*;
use crate::util::{iso8601, now_ms};
use crate::{CHAT_RING_CAP, DEFAULT_MAX_ENTITIES, DEFAULT_RANGE, EVENT_RING_CAP, MAX_ENTITIES, MAX_RANGE, MIN_ENTITIES, MIN_RANGE, PROTOCOL_VERSION};

pub type SharedState = Arc<Mutex<BridgeState>>;

pub fn shared_state(state: BridgeState) -> SharedState {
    Arc::new(Mutex::new(state))
}

/// Lock helper that recovers poisoned mutexes instead of panicking.
pub fn lock_state(state: &SharedState) -> MutexGuard<'_, BridgeState> {
    match state.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

#[derive(Debug)]
pub struct BridgeState {
    pub pid: u32,
    pub bridge_version: String,
    pub gwca_version: Option<String>,
    pub ok: bool,
    pub error: Option<String>,
    pub capabilities: Vec<String>,
    pub started_ms: u64,
    pub started_at: String,

    pub login: Option<Login>,
    pub current_character: Option<Character>,
    pub characters: Vec<Character>,
    pub player_state: Option<PlayerState>,
    pub info: Option<PlayerInfo>,
    pub instance: Option<InstanceInfo>,
    pub title: Option<TitleInfo>,
    pub build_context: Option<BuildContext>,
    pub build: Option<BuildEntry>,
    pub quest_log: Option<QuestLog>,
    pub party: Option<PartyLoadout>,
    pub inventory: Option<InventoryInfo>,

    pub target_id: Option<u32>,
    pub raw_entities: Vec<BridgeEntity>,
    pub entities_updated_at: Option<String>,
    pub entity_range: u32,
    pub entity_limit: u32,

    pub skillbar: Option<Skillbar>,
    pub social: Option<Social>,
    pub ping_ms: Option<f32>,
    pub game_thread_hz: Option<f32>,
    pub metrics_updated_at: Option<String>,

    pub events: VecDeque<BridgeEvent>,
    pub next_event_seq: u64,
    pub chat: VecDeque<BridgeChatMessage>,
    pub next_chat_seq: u64,
}

impl BridgeState {
    pub fn new(pid: u32, bridge_version: &str, gwca_version: Option<String>) -> Self {
        let now = now_ms();
        Self {
            pid,
            bridge_version: bridge_version.to_string(),
            gwca_version,
            ok: false,
            error: None,
            capabilities: Vec::new(),
            started_ms: now,
            started_at: iso8601(now),
            login: None,
            current_character: None,
            characters: Vec::new(),
            player_state: None,
            info: None,
            instance: None,
            title: None,
            build_context: None,
            build: None,
            quest_log: None,
            party: None,
            inventory: None,
            target_id: None,
            raw_entities: Vec::new(),
            entities_updated_at: None,
            entity_range: DEFAULT_RANGE,
            entity_limit: DEFAULT_MAX_ENTITIES,
            skillbar: None,
            social: None,
            ping_ms: None,
            game_thread_hz: None,
            metrics_updated_at: None,
            events: VecDeque::with_capacity(EVENT_RING_CAP),
            next_event_seq: 0,
            chat: VecDeque::with_capacity(CHAT_RING_CAP),
            next_chat_seq: 0,
        }
    }

    pub fn set_ok(&mut self, capabilities: &[&str]) {
        self.ok = true;
        self.error = None;
        self.capabilities = capabilities.iter().map(|c| c.to_string()).collect();
    }

    /// Clear all per-character / in-game cached data while preserving account-wide data
    /// (`login`, `current_character`, `characters` for `/login` and `/character-select`),
    /// bridge identity, health capabilities and the event/chat rings. Must be called whenever
    /// the collector observes that no character/player agent is available (character select,
    /// logout, loading, agent missing).
    pub fn clear_game_state(&mut self) {
        self.player_state = None;
        self.info = None;
        self.instance = None;
        self.title = None;
        self.build_context = None;
        self.build = None;
        self.quest_log = None;
        self.party = None;
        self.inventory = None;
        self.target_id = None;
        self.raw_entities.clear();
        self.entities_updated_at = None;
        self.skillbar = None;
        self.social = None;
        self.ping_ms = None;
        self.game_thread_hz = None;
        self.metrics_updated_at = None;
    }

    /// Clear account-wide data (used on health error/startup failure, not on character select).
    pub fn clear_account_state(&mut self) {
        self.login = None;
        self.current_character = None;
        self.characters.clear();
    }

    pub fn set_error(&mut self, error: impl Into<String>) {
        self.ok = false;
        self.error = Some(error.into());
        self.capabilities.clear();
        self.clear_game_state();
        self.clear_account_state();
    }

    pub fn has_capability(&self, cap: &str) -> bool {
        self.capabilities.iter().any(|c| c == cap)
    }

    pub fn health(&self) -> Health {
        Health {
            ok: self.ok,
            process_id: self.pid,
            protocol: PROTOCOL_VERSION,
            bridge_version: self.bridge_version.clone(),
            gwca_version: self.gwca_version.clone(),
            capabilities: self.capabilities.clone(),
            started_at: self.started_at.clone(),
            error: self.error.clone(),
        }
    }

    pub fn hello_frame(&self) -> HelloFrame {
        HelloFrame {
            frame_type: "hello".to_string(),
            protocol: PROTOCOL_VERSION,
            process_id: self.pid,
            bridge_version: self.bridge_version.clone(),
            gwca_version: self.gwca_version.clone(),
            capabilities: self.capabilities.clone(),
            started_at: self.started_at.clone(),
        }
    }

    pub fn uptime_seconds(&self) -> u64 {
        now_ms().saturating_sub(self.started_ms) / 1000
    }

    pub fn metrics(&self) -> Metrics {
        let updated_at = self
            .metrics_updated_at
            .clone()
            .unwrap_or_else(|| iso8601(now_ms()));
        Metrics {
            ping_ms: self.ping_ms,
            game_thread_hz: self.game_thread_hz,
            uptime_seconds: self.uptime_seconds(),
            updated_at,
        }
    }

    /// Append an event to the ring (cap 500) and return the stored record.
    pub fn push_event(&mut self, event_type: &str, data: serde_json::Map<String, Value>) -> BridgeEvent {
        self.next_event_seq += 1;
        let ev = BridgeEvent {
            seq: self.next_event_seq,
            event_type: event_type.to_string(),
            timestamp_ms: now_ms(),
            data,
        };
        if self.events.len() >= EVENT_RING_CAP {
            self.events.pop_front();
        }
        self.events.push_back(ev.clone());
        ev
    }

    pub fn push_event_pairs(&mut self, event_type: &str, pairs: &[(&str, Value)]) -> BridgeEvent {
        let mut map = serde_json::Map::new();
        for (k, v) in pairs {
            map.insert((*k).to_string(), v.clone());
        }
        self.push_event(event_type, map)
    }

    /// Append a chat message to the ring (cap 300) and return the stored record.
    pub fn push_chat(&mut self, channel: &str, sender: &str, message: &str) -> BridgeChatMessage {
        let timestamp_ms = now_ms();
        self.push_chat_at(channel, sender, message, timestamp_ms)
    }

    /// Append a chat message with an explicit timestamp (used by the native GWCA chat collector,
    /// which converts the game's FILETIME to epoch milliseconds).
    pub fn push_chat_at(
        &mut self,
        channel: &str,
        sender: &str,
        message: &str,
        timestamp_ms: u64,
    ) -> BridgeChatMessage {
        self.next_chat_seq += 1;
        let msg = BridgeChatMessage {
            seq: self.next_chat_seq,
            channel: channel.to_string(),
            sender: sender.to_string(),
            message: message.to_string(),
            timestamp_ms,
        };
        if self.chat.len() >= CHAT_RING_CAP {
            self.chat.pop_front();
        }
        self.chat.push_back(msg.clone());
        msg
    }

    pub fn events_latest_seq(&self) -> u64 {
        self.next_event_seq
    }

    pub fn chat_latest_seq(&self) -> u64 {
        self.next_chat_seq
    }

    /// `GET /events?since=` semantics: all events seq > since ascending max 200; when `since` is
    /// omitted, the latest up to 100 retained events ascending.
    pub fn events_query(&self, since: Option<u64>, cap: usize) -> EventsResponse {
        let events: Vec<BridgeEvent> = match since {
            Some(s) => self
                .events
                .iter()
                .filter(|e| e.seq > s)
                .take(cap.min(200))
                .cloned()
                .collect(),
            None => {
                let take = cap.min(100);
                let len = self.events.len();
                self.events
                    .iter()
                    .skip(len.saturating_sub(take))
                    .cloned()
                    .collect()
            }
        };
        EventsResponse {
            latest_seq: self.next_event_seq,
            events,
        }
    }

    /// `GET /chat?since=&limit=` semantics: ascending seq, default last 100, max 300.
    pub fn chat_query(&self, since: Option<u64>, limit: Option<u32>) -> ChatResponse {
        let limit = limit.unwrap_or(100).clamp(1, 300) as usize;
        let messages: Vec<BridgeChatMessage> = match since {
            Some(s) => self
                .chat
                .iter()
                .filter(|m| m.seq > s)
                .take(limit)
                .cloned()
                .collect(),
            None => {
                let len = self.chat.len();
                self.chat
                    .iter()
                    .skip(len.saturating_sub(limit))
                    .cloned()
                    .collect()
            }
        };
        ChatResponse {
            latest_seq: self.next_chat_seq,
            messages,
        }
    }

    pub fn set_entity_query(&mut self, range: Option<u32>, limit: Option<u32>) {
        if let Some(r) = range {
            self.entity_range = r.clamp(MIN_RANGE, MAX_RANGE);
        }
        if let Some(l) = limit {
            self.entity_limit = l.clamp(MIN_ENTITIES, MAX_ENTITIES);
        }
    }

    /// Entities sorted by distance ascending, filtered to distance <= range, truncated to limit.
    /// `totalCount` is the count within range before truncation.
    pub fn entities_response(&self) -> EntitiesResponse {
        let range = self.entity_range.clamp(MIN_RANGE, MAX_RANGE);
        let limit = self.entity_limit.clamp(MIN_ENTITIES, MAX_ENTITIES) as usize;
        let mut within: Vec<BridgeEntity> = self
            .raw_entities
            .iter()
            .filter(|e| e.distance <= range as f32)
            .cloned()
            .collect();
        within.sort_by(|a, b| {
            a.distance
                .partial_cmp(&b.distance)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.id.cmp(&b.id))
        });
        let total_count = within.len() as u32;
        within.truncate(limit);
        EntitiesResponse {
            target_id: self.target_id,
            range,
            total_count,
            updated_at: self
                .entities_updated_at
                .clone()
                .unwrap_or_else(|| iso8601(self.started_ms)),
            entities: within,
        }
    }
}

/// Build a tick frame data object from current state.
pub fn build_tick_data(state: &BridgeState) -> Value {
    serde_json::json!({
        "type": "tick",
        "data": {
            "playerState": state.player_state,
            "skillbar": state.skillbar,
            "metrics": if state.metrics_updated_at.is_some() || state.ping_ms.is_some() || state.game_thread_hz.is_some() {
                Some(state.metrics())
            } else {
                None::<Metrics>
            }
        }
    })
}
