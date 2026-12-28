//! JSON DTOs of ReforgedBridge protocol v1 (camelCase, see docs/BRIDGE_SPEC.md §3).

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const ALL_CAPABILITIES: &[&str] = &[
    "state",
    "character-select",
    "build",
    "party",
    "inventory",
    "entities",
    "target",
    "skillbar",
    "events",
    "chat",
    "social",
    "metrics",
    "actions",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    pub email: String,
    pub character_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Character {
    pub uuid: String,
    pub name: String,
    pub primary: u32,
    pub secondary: u32,
    /// String or number as available.
    pub campaign: Value,
    pub map_id: u32,
    pub level: u32,
    pub pvp: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CharacterSelect {
    pub current_character: Option<Character>,
    pub characters: Vec<Character>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
    pub current_experience: u32,
    pub level: u32,
    pub current_luxon: u32,
    pub current_kurzick: u32,
    pub current_imperial: u32,
    pub current_balthazar: u32,
    pub max_luxon: u32,
    pub max_kurzick: u32,
    pub max_imperial: u32,
    pub max_balthazar: u32,
    pub total_luxon: u32,
    pub total_kurzick: u32,
    pub total_imperial: u32,
    pub total_balthazar: u32,
    pub current_hp: f32,
    pub max_hp: u32,
    pub current_energy: f32,
    pub max_energy: u32,
    pub primary_profession: u32,
    pub secondary_profession: u32,
    pub pos_x: f32,
    pub pos_y: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayerInfo {
    pub uuid: String,
    pub email: String,
    pub character_name: String,
    pub account_name: String,
    pub wins: u32,
    pub losses: u32,
    pub rating: u32,
    pub qualifier_points: u32,
    pub rank: u32,
    pub tournament_reward_points: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstanceInfo {
    pub map_id: u32,
    pub district_number: u32,
    pub foes_killed: u32,
    pub foes_to_kill: u32,
    #[serde(rename = "type")]
    pub instance_type: String,
    pub district_region: String,
    pub language: String,
    pub campaign: String,
    pub continent: String,
    pub region: String,
    pub difficulty: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TitleInfo {
    pub id: u32,
    pub title_name: Option<String>,
    pub is_percentage: bool,
    pub current_points: u32,
    pub points_for_current_rank: u32,
    pub points_for_next_rank: u32,
    pub tier_number: u32,
    pub max_tier_number: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BuildContext {
    pub primary_profession_id: u32,
    pub unlocked_professions: u32,
    pub unlocked_character_skills: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AttributeEntry {
    pub id: u32,
    pub base_points: u32,
    pub total_points: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BuildEntry {
    pub primary: u32,
    pub secondary: u32,
    pub attributes: Vec<AttributeEntry>,
    pub skills: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct QuestEntry {
    pub quest_id: u32,
    pub map_from: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct QuestLog {
    pub current_quest_id: u32,
    pub quests: Vec<QuestEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PartyMember {
    pub hero_id: i32,
    pub hero_behavior: String,
    pub build: BuildEntry,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PartyLoadout {
    pub entries: Vec<PartyMember>,
}

/// Hard bounds for `POST /api/v1/party` so a single request cannot trigger unbounded GWCA calls.
pub const MAX_PARTY_ENTRIES: usize = 8;
pub const MAX_PARTY_HERO_ID: i32 = 40;
pub const MAX_PARTY_ATTRIBUTES: usize = 12;
pub const MAX_PARTY_SKILLS: usize = 8;

/// Validate the serialized party loadout shape/bounds before dispatching it to the game.
pub fn validate_party_loadout(entries: &[PartyMember]) -> Result<(), (&'static str, &'static str)> {
    if entries.len() > MAX_PARTY_ENTRIES {
        return Err(("too_many_entries", "at most 8 party entries are allowed"));
    }
    for entry in entries {
        if entry.hero_id < 0 || entry.hero_id > MAX_PARTY_HERO_ID {
            return Err(("invalid_body", "heroId must be between 0 and 40"));
        }
        if entry.build.attributes.len() > MAX_PARTY_ATTRIBUTES {
            return Err(("invalid_body", "at most 12 attributes per build are allowed"));
        }
        if entry.build.skills.len() > MAX_PARTY_SKILLS {
            return Err(("invalid_body", "at most 8 skills per build are allowed"));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InventoryItem {
    pub item_model_id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub quantity: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_file_id: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InventoryBag {
    pub bag_type: String,
    pub items: Vec<InventoryItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InventoryInfo {
    pub bags: Vec<InventoryBag>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityEffect {
    pub skill_id: u32,
    pub remaining_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeEntity {
    pub id: u32,
    #[serde(rename = "type")]
    pub entity_type: String,
    pub name: Option<String>,
    pub primary: Option<u32>,
    pub secondary: Option<u32>,
    pub level: Option<u32>,
    pub hp: Option<f32>,
    pub max_hp: Option<f32>,
    pub x: f32,
    pub y: f32,
    pub distance: f32,
    pub alive: bool,
    pub effects: Vec<EntityEffect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitiesResponse {
    pub target_id: Option<u32>,
    pub range: u32,
    pub total_count: u32,
    pub updated_at: String,
    pub entities: Vec<BridgeEntity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSlot {
    pub slot: u32,
    pub skill_id: u32,
    pub recharge_remaining_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skillbar {
    pub slots: Vec<SkillSlot>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeEvent {
    pub seq: u64,
    #[serde(rename = "type")]
    pub event_type: String,
    pub timestamp_ms: u64,
    pub data: serde_json::Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeChatMessage {
    pub seq: u64,
    pub channel: String,
    pub sender: String,
    pub message: String,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuildInfo {
    pub name: String,
    pub tag: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuildMember {
    pub name: String,
    pub rank: Option<u32>,
    pub online: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FriendInfo {
    pub name: String,
    pub online: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Social {
    pub guild: Option<GuildInfo>,
    pub members: Vec<GuildMember>,
    pub friends: Vec<FriendInfo>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub ping_ms: Option<f32>,
    pub game_thread_hz: Option<f32>,
    pub uptime_seconds: u64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    pub ok: bool,
    pub process_id: u32,
    pub protocol: u32,
    pub bridge_version: String,
    pub gwca_version: Option<String>,
    pub capabilities: Vec<String>,
    pub started_at: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloFrame {
    #[serde(rename = "type")]
    pub frame_type: String,
    pub protocol: u32,
    pub process_id: u32,
    pub bridge_version: String,
    pub gwca_version: Option<String>,
    pub capabilities: Vec<String>,
    pub started_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorBody {
    pub ok: bool,
    pub error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl ErrorBody {
    pub fn new(code: &str, message: Option<&str>) -> Self {
        Self {
            ok: false,
            error: code.to_string(),
            message: message.map(|m| m.to_string()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OkBody {
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventsResponse {
    pub latest_seq: u64,
    pub events: Vec<BridgeEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatResponse {
    pub latest_seq: u64,
    pub messages: Vec<BridgeChatMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryInfo {
    pub pid: u32,
    pub port: u16,
    pub token: String,
    pub protocol: u32,
    pub bridge_version: String,
    pub gwca_version: Option<String>,
    pub started_at: String,
}
