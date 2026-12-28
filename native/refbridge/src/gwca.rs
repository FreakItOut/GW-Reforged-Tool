//! GWCA dynamic loader + FFI collectors/actions for ReforgedBridge.
//!
//! All GWCA access happens on ONE worker thread. Exports are resolved dynamically by name from
//! the vendored `refbridge_gwca.dll` (own DLL directory, full path); optional exports degrade gracefully
//! (capability omitted / field null). All raw memory reads are guarded by pointer/array sanity
//! checks and wrapped by callers in `catch_unwind`; no MemoryPatcher / packet injection is used.
//!
//! Struct offsets below follow the public GWCA / GWToolbox++ (MIT) x86 bindings.

use std::collections::HashMap;
use std::ffi::{c_char, c_void, CString};
use std::path::Path;
use std::time::Duration;

use refbridge_core::actions::{ActionReply, ActionRequest};
use refbridge_core::model::*;
use refbridge_core::state::BridgeState;
use refbridge_core::util::{iso8601, now_ms, read_wide_string};
use refbridge_core::{ALL_CAPABILITIES, MAX_RANGE, MIN_RANGE};

// ── Windows loader FFI ──────────────────────────────────────────────────────

#[cfg(windows)]
#[allow(dead_code)]
mod win {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    pub type Handle = *mut c_void;

    #[link(name = "kernel32")]
    extern "system" {
        pub fn LoadLibraryW(lpLibFileName: *const u16) -> Handle;
        pub fn GetProcAddress(hModule: Handle, lpProcName: *const u8) -> *const c_void;
        pub fn GetModuleHandleW(lpModuleName: *const u16) -> Handle;
        pub fn GetModuleHandleExW(dwFlags: u32, lpModuleName: *const u16, phModule: *mut Handle) -> i32;
        pub fn GetModuleFileNameW(hModule: Handle, lpFilename: *mut u16, nSize: u32) -> u32;
        pub fn FreeLibrary(hLibModule: Handle) -> i32;
        pub fn GetCurrentProcess() -> Handle;
        pub fn ReadProcessMemory(
            hProcess: Handle,
            lpBaseAddress: *const c_void,
            lpBuffer: *mut c_void,
            nSize: usize,
            lpNumberOfBytesRead: *mut usize,
        ) -> i32;
        pub fn WriteProcessMemory(
            hProcess: Handle,
            lpBaseAddress: *mut c_void,
            lpBuffer: *const c_void,
            nSize: usize,
            lpNumberOfBytesWritten: *mut usize,
        ) -> i32;
    }

    pub unsafe fn free_library(module: Handle) {
        if !module.is_null() {
            let _ = FreeLibrary(module);
        }
    }

    pub fn wide_null(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    pub unsafe fn module_file_name(module: Handle) -> Option<String> {
        let mut buf = vec![0u16; 1024];
        let len = GetModuleFileNameW(module, buf.as_mut_ptr(), buf.len() as u32);
        if len == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }

    pub unsafe fn load_library(full_path: &Path) -> Handle {
        let wide: Vec<u16> = full_path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        LoadLibraryW(wide.as_ptr())
    }
}

// ── Export signatures (all __cdecl) ─────────────────────────────────────────

type FnValidateApi = unsafe extern "C" fn(*const ValidateApiRequest) -> u32;
type FnInit = unsafe extern "C" fn() -> bool;
type FnDisableHooks = unsafe extern "C" fn();
type FnGetAbiVersion = unsafe extern "C" fn() -> u32;
type FnGetGameContext = unsafe extern "C" fn() -> *const u8;
type FnGetAvailableChars = unsafe extern "C" fn() -> *const u8;
type FnGetAgentArray = unsafe extern "C" fn() -> *const u8;
type FnGetAgentByID = unsafe extern "C" fn(u32) -> *const u8;
type FnGetPlayerAgentId = unsafe extern "C" fn(u32) -> u32;
type FnGetPlayerByID = unsafe extern "C" fn(u32) -> *const u8;
type FnGetPlayerSkillbar = unsafe extern "C" fn() -> *const u8;
type FnGetSkillbar = unsafe extern "C" fn(u32) -> *const u8;
type FnLoadSkillTemplate = unsafe extern "C" fn(u32, *const SkillTemplateRaw) -> bool;
type FnDecodeSkillTemplate = unsafe extern "C" fn(*mut SkillTemplateRaw, *const c_char) -> bool;
/// GWToolbox's loaded legacy `gwca.dll` export: `SkillbarMgr::LoadSkillTemplate(uint, SkillTemplate&)`
/// (cdecl reference == pointer). It mutates the passed template (writes primary/secondary
/// normalization fields) before enqueuing the 140-byte copy on the game thread, so the pointer must
/// be `*mut` to match Rust aliasing rules (P2-1).
type FnForeignLoadSkillTemplateStruct = unsafe extern "C" fn(u32, *mut SkillTemplateRaw) -> bool;
/// GWToolbox's loaded legacy `gwca.dll` code overload: `SkillbarMgr::LoadSkillTemplate(uint, const char*)`.
type FnForeignLoadSkillTemplateCode = unsafe extern "C" fn(u32, *const c_char) -> bool;
/// GWToolbox's loaded legacy `gwca.dll` export: `GW::GetGameContext()` returning `GameContext*`.
type FnForeignGetGameContext = unsafe extern "C" fn() -> *const u8;

/// Foreign (GWToolbox) `gwca.dll` module name (looked up with GetModuleHandleW only; never loaded,
/// initialized, hook-enabled or freed by us).
pub const FOREIGN_GWCA_MODULE_NAME: &str = "gwca.dll";
/// Exact MSVC x86 mangled export names of GWToolbox's `gwca.dll` (verified in its disassembly).
pub const FOREIGN_LOAD_TEMPLATE_STRUCT_EXPORT: &[u8] =
    b"?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIAAUSkillTemplate@12@@Z\0";
pub const FOREIGN_LOAD_TEMPLATE_CODE_EXPORT: &[u8] =
    b"?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIPBD@Z\0";
/// Exact export of GWToolbox's `gwca.dll` returning its live GameContext pointer (pure global read).
/// MSVC x86 mangled: `?GetGameContext@GW@@YAPAUGameContext@1@XZ` (RVA 0xafec in GWToolbox 8.34).
pub const FOREIGN_GET_GAME_CONTEXT_EXPORT: &[u8] =
    b"?GetGameContext@GW@@YAPAUGameContext@1@XZ\0";
type FnSkillbarSkillRecharge = unsafe extern "C" fn(*const u8) -> u32;
type FnMapGetRegion = unsafe extern "C" fn() -> i32;
type FnMapGetInstanceType = unsafe extern "C" fn() -> i32;
type FnMapGetLanguage = unsafe extern "C" fn() -> i32;
type FnMapGetMapInfo = unsafe extern "C" fn(u32) -> *const u8;
type FnMapGetIsMapLoaded = unsafe extern "C" fn() -> bool;
type FnPartyGetPartyInfo = unsafe extern "C" fn(u32) -> *const u8;
type FnPartyGetSize = unsafe extern "C" fn() -> u32;
type FnPartyKickAllHeroes = unsafe extern "C" fn() -> bool;
type FnPartyAddHero = unsafe extern "C" fn(u32) -> bool;
type FnPartySetHeroBehavior = unsafe extern "C" fn(u32, u32) -> bool;
type FnPartyGetIsHardMode = unsafe extern "C" fn() -> bool;
type FnItemsGetInventory = unsafe extern "C" fn() -> *const u8;
type FnItemsGetBagByIndex = unsafe extern "C" fn(u32) -> *const u8;
type FnGuildGetPlayerGuild = unsafe extern "C" fn() -> *const u8;
type FnFriendNumberOfFriends = unsafe extern "C" fn(u32) -> u32;
type FnFriendByIndex = unsafe extern "C" fn(u32) -> *const u8;
type FnGetEvaluatedTargetId = unsafe extern "C" fn() -> u32;
type FnGetTargetId = unsafe extern "C" fn() -> u32;
type FnGetControlledCharacterId = unsafe extern "C" fn() -> u32;
type FnEffectsAgentEffectsArray = unsafe extern "C" fn(u32) -> *const u8;
type FnPlayerGetActiveTitle = unsafe extern "C" fn() -> *const u8;
type FnPlayerGetActiveTitleId = unsafe extern "C" fn() -> u32;
type FnQuestGetActiveQuestId = unsafe extern "C" fn() -> u32;
type FnChatGetChatLog = unsafe extern "C" fn() -> *const u8;
type FnEffectGetTimeRemaining = unsafe extern "C" fn(*const u8) -> u32;
type FnAgentGetEncNameByAgent = unsafe extern "C" fn(*const u8) -> *const u16;
type FnAgentGetEncNameById = unsafe extern "C" fn(u32) -> *const u16;

#[repr(C)]
struct ValidateApiRequest {
    size: u32,
    abi: u32,
    schema: u64,
    pointer_size: u32,
    reserved: u32,
}

const EXPECTED_ABI: u32 = 0x040D_0100;
const EXPECTED_SCHEMA: u64 = 0x6413_53BA_C542_69E0;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct SkillTemplateRaw {
    pub primary: u32,
    pub secondary: u32,
    pub attributes_count: u32,
    pub attribute_ids: [u32; 12],
    pub attribute_values: [u32; 12],
    pub skills: [u32; 8],
}

// Layout shared with GWCA and GWToolbox's legacy `gwca.dll` SkillTemplate (140 bytes on x86).
const _: () = assert!(std::mem::size_of::<SkillTemplateRaw>() == 140);

impl Default for SkillTemplateRaw {
    fn default() -> Self {
        Self {
            primary: 0,
            secondary: 0,
            attributes_count: 0,
            attribute_ids: [0; 12],
            attribute_values: [0; 12],
            skills: [0; 8],
        }
    }
}

#[allow(dead_code)]
pub struct GwcaApi {
    module: *mut c_void,
    pub abi_version: u32,
    init: FnInit,
    disable_hooks: Option<FnDisableHooks>,
    get_game_context: FnGetGameContext,
    get_available_chars: FnGetAvailableChars,
    get_agent_array: FnGetAgentArray,
    get_agent_by_id: FnGetAgentByID,
    get_player_agent_id: FnGetPlayerAgentId,
    get_player_by_id: Option<FnGetPlayerByID>,
    get_player_skillbar: FnGetPlayerSkillbar,
    get_skillbar: Option<FnGetSkillbar>,
    load_skill_template: FnLoadSkillTemplate,
    decode_skill_template: FnDecodeSkillTemplate,
    skillbar_skill_recharge: Option<FnSkillbarSkillRecharge>,
    map_get_region: FnMapGetRegion,
    map_get_instance_type: FnMapGetInstanceType,
    map_get_language: FnMapGetLanguage,
    map_get_map_info: Option<FnMapGetMapInfo>,
    map_get_is_map_loaded: Option<FnMapGetIsMapLoaded>,
    party_get_party_info: FnPartyGetPartyInfo,
    party_size: Option<FnPartyGetSize>,
    party_kick_all_heroes: Option<FnPartyKickAllHeroes>,
    party_add_hero: Option<FnPartyAddHero>,
    party_set_hero_behavior: Option<FnPartySetHeroBehavior>,
    party_is_hard_mode: Option<FnPartyGetIsHardMode>,
    items_get_inventory: FnItemsGetInventory,
    items_get_bag_by_index: FnItemsGetBagByIndex,
    guild_get_player_guild: FnGuildGetPlayerGuild,
    friend_number_of_friends: FnFriendNumberOfFriends,
    friend_by_index: FnFriendByIndex,
    get_evaluated_target_id: Option<FnGetEvaluatedTargetId>,
    get_target_id: Option<FnGetTargetId>,
    get_controlled_character_id: Option<FnGetControlledCharacterId>,
    effects_agent_effects_array: Option<FnEffectsAgentEffectsArray>,
    player_get_active_title: Option<FnPlayerGetActiveTitle>,
    player_get_active_title_id: Option<FnPlayerGetActiveTitleId>,
    quest_get_active_quest_id: Option<FnQuestGetActiveQuestId>,
    chat_get_chat_log: Option<FnChatGetChatLog>,
    effect_get_time_remaining: Option<FnEffectGetTimeRemaining>,
    agent_get_enc_name_by_agent: Option<FnAgentGetEncNameByAgent>,
    agent_get_enc_name_by_id: Option<FnAgentGetEncNameById>,
}

unsafe fn resolve_fn<F: Copy>(module: *mut c_void, name: &[u8]) -> Option<F> {
    if module.is_null() {
        return None;
    }
    let ptr = win::GetProcAddress(module, name.as_ptr() as *const u8);
    if ptr.is_null() {
        None
    } else {
        Some(std::mem::transmute_copy::<*const c_void, F>(&ptr))
    }
}

/// `GW_GetAbiVersion` is mandatory; a missing export or mismatched ABI is a load failure.
fn ensure_abi_version(resolved: Option<FnGetAbiVersion>) -> Result<u32, String> {
    let Some(get_abi_version) = resolved else {
        return Err("refbridge_gwca.dll does not export GW_GetAbiVersion".into());
    };
    let found = unsafe { get_abi_version() };
    if found != EXPECTED_ABI {
        return Err(format!(
            "unexpected GWCA ABI 0x{:08X} (expected 0x{:08X})",
            found, EXPECTED_ABI
        ));
    }
    Ok(found)
}

/// Load + validate `refbridge_gwca.dll` from `gwca_path` (full path to the vendored copy next to refbridge.dll).
pub fn load_gwca(gwca_path: &Path) -> Result<GwcaApi, String> {
    #[cfg(not(windows))]
    {
        let _ = gwca_path;
        return Err("GWCA is only supported on Windows".into());
    }
    #[cfg(windows)]
    unsafe {
        if !gwca_path.is_file() {
            return Err(format!("refbridge_gwca.dll not found at {}", gwca_path.display()));
        }
        let module = win::load_library(gwca_path);
        if module.is_null() {
            return Err(format!(
                "LoadLibraryW failed for {} (error {})",
                gwca_path.display(),
                std::io::Error::last_os_error().raw_os_error().unwrap_or(0)
            ));
        }
        let loaded: Result<GwcaApi, String> = (|| {
            // ABI validation through the DLL's own export (there is no import lib linked).
            let validate: FnValidateApi = resolve_fn(module, b"GWCA_ValidateApi\0")
                .ok_or_else(|| "refbridge_gwca.dll does not export GWCA_ValidateApi".to_string())?;
            let request = ValidateApiRequest {
                size: std::mem::size_of::<ValidateApiRequest>() as u32,
                abi: EXPECTED_ABI,
                schema: EXPECTED_SCHEMA,
                pointer_size: std::mem::size_of::<usize>() as u32,
                reserved: 0,
            };
            let status = validate(&request);
            if status != 0 {
                let reason = match status {
                    1 => "invalid argument",
                    2 => "incompatible GWCA ABI",
                    3 => "incompatible architecture (x86 required)",
                    4 => "missing export",
                    _ => "unknown validation failure",
                };
                return Err(format!("GWCA_ValidateApi failed: {} (status {})", reason, status));
            }
            // GW_GetAbiVersion is required: never silently assume 4.13.1 when the export is missing.
            let abi_version = ensure_abi_version(resolve_fn::<FnGetAbiVersion>(module, b"GW_GetAbiVersion\0"))?;

            macro_rules! required {
                ($ty:ty, $name:literal) => {{
                    resolve_fn::<$ty>(module, concat!($name, "\0").as_bytes())
                        .ok_or_else(|| format!("missing required GWCA export {}", $name))?
                }};
            }
            macro_rules! optional {
                ($ty:ty, $name:literal) => {
                    resolve_fn::<$ty>(module, concat!($name, "\0").as_bytes())
                };
            }

            Ok(GwcaApi {
                module,
                abi_version,
                init: required!(FnInit, "GW_Initialize"),
                disable_hooks: optional!(FnDisableHooks, "GW_DisableHooks"),
                get_game_context: required!(FnGetGameContext, "GW_GetGameContext"),
                get_available_chars: required!(FnGetAvailableChars, "GW_GetAvailableChars"),
                get_agent_array: required!(FnGetAgentArray, "GW_Agents_GetAgentArray"),
                get_agent_by_id: required!(FnGetAgentByID, "GW_Agents_GetAgentByID"),
                get_player_agent_id: required!(FnGetPlayerAgentId, "GW_PlayerMgr_GetPlayerAgentId"),
                get_player_by_id: optional!(FnGetPlayerByID, "GW_PlayerMgr_GetPlayerByID"),
                get_player_skillbar: required!(FnGetPlayerSkillbar, "GW_SkillbarMgr_GetPlayerSkillbar"),
                get_skillbar: optional!(FnGetSkillbar, "GW_SkillbarMgr_GetSkillbar"),
                load_skill_template: required!(FnLoadSkillTemplate, "GW_SkillbarMgr_LoadSkillTemplate"),
                decode_skill_template: required!(FnDecodeSkillTemplate, "GW_SkillbarMgr_DecodeSkillTemplate"),
                skillbar_skill_recharge: optional!(FnSkillbarSkillRecharge, "GW_SkillbarSkill_GetRecharge"),
                map_get_region: required!(FnMapGetRegion, "GW_Map_GetRegion"),
                map_get_instance_type: required!(FnMapGetInstanceType, "GW_Map_GetInstanceType"),
                map_get_language: required!(FnMapGetLanguage, "GW_Map_GetLanguage"),
                map_get_map_info: optional!(FnMapGetMapInfo, "GW_Map_GetMapInfo"),
                map_get_is_map_loaded: optional!(FnMapGetIsMapLoaded, "GW_Map_GetIsMapLoaded"),
                party_get_party_info: required!(FnPartyGetPartyInfo, "GW_PartyMgr_GetPartyInfo"),
                party_size: optional!(FnPartyGetSize, "GW_PartyMgr_GetPartySize"),
                party_kick_all_heroes: optional!(FnPartyKickAllHeroes, "GW_PartyMgr_KickAllHeroes"),
                party_add_hero: optional!(FnPartyAddHero, "GW_PartyMgr_AddHero"),
                party_set_hero_behavior: optional!(FnPartySetHeroBehavior, "GW_PartyMgr_SetHeroBehavior"),
                party_is_hard_mode: optional!(FnPartyGetIsHardMode, "GW_PartyMgr_GetIsPartyInHardMode"),
                items_get_inventory: required!(FnItemsGetInventory, "GW_Items_GetInventory"),
                items_get_bag_by_index: required!(FnItemsGetBagByIndex, "GW_Items_GetBagByIndex"),
                guild_get_player_guild: required!(FnGuildGetPlayerGuild, "GW_GuildMgr_GetPlayerGuild"),
                friend_number_of_friends: required!(FnFriendNumberOfFriends, "GW_FriendListMgr_GetNumberOfFriends"),
                friend_by_index: required!(FnFriendByIndex, "GW_FriendListMgr_GetFriendByIndex"),
                get_evaluated_target_id: optional!(FnGetEvaluatedTargetId, "GW_Agents_GetEvaluatedTargetId"),
                get_target_id: optional!(FnGetTargetId, "GW_Agents_GetTargetId"),
                get_controlled_character_id: optional!(FnGetControlledCharacterId, "GW_Agents_GetControlledCharacterId"),
                effects_agent_effects_array: optional!(FnEffectsAgentEffectsArray, "GW_Effects_GetAgentEffectsArray"),
                player_get_active_title: optional!(FnPlayerGetActiveTitle, "GW_PlayerMgr_GetActiveTitle"),
                player_get_active_title_id: optional!(FnPlayerGetActiveTitleId, "GW_PlayerMgr_GetActiveTitleId"),
                quest_get_active_quest_id: optional!(FnQuestGetActiveQuestId, "GW_QuestMgr_GetActiveQuestId"),
                chat_get_chat_log: optional!(FnChatGetChatLog, "GW_Chat_GetChatLog"),
                effect_get_time_remaining: optional!(FnEffectGetTimeRemaining, "GW_Effect_GetTimeRemaining"),
                agent_get_enc_name_by_agent: optional!(FnAgentGetEncNameByAgent, "GW_Agents_GetAgentEncNameByAgent"),
                agent_get_enc_name_by_id: optional!(FnAgentGetEncNameById, "GW_Agents_GetAgentEncNameById"),
            })
        })();
        if loaded.is_err() {
            // Never leave a second GWCA copy loaded in Gw.exe after a validation/export failure.
            win::free_library(module);
        }
        loaded
    }
}

impl GwcaApi {
    pub fn init_gwca(&self) -> bool {
        unsafe { (self.init)() }
    }

    /// GWToolbox compatibility: disable all GWCA hooks after `GW_Initialize` so only direct
    /// memory reads/actions are used. Never calls `GW_EnableHooks`. Missing export is reported
    /// to the caller so it can log an error and continue.
    pub fn disable_hooks(&self) -> Result<(), String> {
        let Some(disable_hooks) = self.disable_hooks else {
            return Err("refbridge_gwca.dll does not export GW_DisableHooks".into());
        };
        unsafe { disable_hooks() };
        Ok(())
    }

    pub fn abi_version_string(&self) -> String {
        format!(
            "{}.{}.{}",
            (self.abi_version >> 24) & 0xff,
            (self.abi_version >> 16) & 0xff,
            (self.abi_version >> 8) & 0xff
        )
    }

    pub fn capabilities(&self) -> Vec<&'static str> {
        // `chat` is advertised only when GW_Chat_GetChatLog resolves (direct ChatBuffer reads).
        // `target` is advertised only when a target-id export exists.
        ALL_CAPABILITIES
            .iter()
            .copied()
            .filter(|c| {
                if *c == "chat" {
                    return self.chat_get_chat_log.is_some();
                }
                if *c == "target" {
                    return self.get_evaluated_target_id.is_some() || self.get_target_id.is_some();
                }
                true
            })
            .collect()
    }
}

// ── Raw memory helpers ──────────────────────────────────────────────────────

#[inline]
fn plausible(ptr: *const u8) -> bool {
    let addr = ptr as usize;
    addr >= 0x10000 && (addr & 3) == 0
}

unsafe fn ru8(base: *const u8, off: usize) -> u8 {
    std::ptr::read_unaligned(base.add(off))
}

unsafe fn ru16(base: *const u8, off: usize) -> u16 {
    std::ptr::read_unaligned(base.add(off) as *const u16)
}

unsafe fn ru32(base: *const u8, off: usize) -> u32 {
    std::ptr::read_unaligned(base.add(off) as *const u32)
}

unsafe fn rptr(base: *const u8, off: usize) -> *const u8 {
    ru32(base, off) as usize as *const u8
}

unsafe fn rwide(base: *const u8, off: usize, count: usize) -> String {
    let mut buf = Vec::with_capacity(count);
    for i in 0..count {
        let ch = ru16(base, off + i * 2);
        buf.push(ch);
        if ch == 0 {
            break;
        }
    }
    read_wide_string(&buf)
}

/// Decode a bounded narrow (ASCII/UTF-8) byte field, stopping at the first NUL.
fn decode_bounded_name(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).trim().to_string()
}

/// Read at most `max_bytes` from a narrow field without reading past its declared width.
unsafe fn rname(base: *const u8, off: usize, max_bytes: usize) -> String {
    let bytes = std::slice::from_raw_parts(base.add(off), max_bytes);
    decode_bounded_name(bytes)
}

// GWCA `Friend` explicit layout (GWCA / GWToolbox++, MIT):
// Type@0x00, Status@0x04, Uuid@0x08 (16 bytes), Alias@0x18 (20 bytes), Charname@0x2C (20 bytes),
// FriendId@0x40, ZoneId@0x44. The binding declares `fixed char[20]` but consecutive fields are
// only 0x14 bytes apart, so treat them as bounded 20-byte narrow fields (never read 40 UTF-16 bytes).
const FRIEND_ALIAS_OFFSET: usize = 0x18;
const FRIEND_CHARNAME_OFFSET: usize = 0x2C;
const FRIEND_NAME_FIELD_BYTES: usize = 20;
const FRIEND_NEXT_FIELD_OFFSET: usize = 0x40;
const _: () = assert!(FRIEND_ALIAS_OFFSET + FRIEND_NAME_FIELD_BYTES == FRIEND_CHARNAME_OFFSET);
const _: () = assert!(FRIEND_CHARNAME_OFFSET + FRIEND_NAME_FIELD_BYTES == FRIEND_NEXT_FIELD_OFFSET);

// ── Safe memory reads (v1.1 new pointer walks) ───────────────────────────────────────────────

const MAX_SAFE_READ_BYTES: usize = 1024 * 1024;

/// Read process memory without dereferencing a raw pointer. Uses ReadProcessMemory on the
/// current process on Windows, so every new game-memory walk is protected against invalid
/// addresses/pages (returns None instead of raising an access violation).
#[cfg(windows)]
fn safe_read_bytes(addr: usize, len: usize) -> Option<Vec<u8>> {
    if addr < 0x10000 || len == 0 || len > MAX_SAFE_READ_BYTES {
        return None;
    }
    let mut buf = vec![0u8; len];
    let mut read = 0usize;
    let ok = unsafe {
        win::ReadProcessMemory(
            win::GetCurrentProcess(),
            addr as *const c_void,
            buf.as_mut_ptr() as *mut c_void,
            len,
            &mut read,
        )
    };
    if ok != 0 && read == len {
        Some(buf)
    } else {
        None
    }
}

#[cfg(not(windows))]
fn safe_read_bytes(addr: usize, len: usize) -> Option<Vec<u8>> {
    if addr < 0x10000 || len == 0 || len > MAX_SAFE_READ_BYTES {
        return None;
    }
    let mut buf = vec![0u8; len];
    unsafe {
        std::ptr::copy_nonoverlapping(addr as *const u8, buf.as_mut_ptr(), len);
    }
    Some(buf)
}

fn safe_read_at(addr: usize, off: usize, len: usize) -> Option<Vec<u8>> {
    safe_read_bytes(addr.checked_add(off)?, len)
}

fn le_u8(bytes: &[u8], off: usize) -> Option<u8> {
    bytes.get(off).copied()
}

fn le_u16(bytes: &[u8], off: usize) -> Option<u16> {
    let raw: [u8; 2] = bytes.get(off..off.checked_add(2)?)?.try_into().ok()?;
    Some(u16::from_le_bytes(raw))
}

fn le_u32(bytes: &[u8], off: usize) -> Option<u32> {
    let raw: [u8; 4] = bytes.get(off..off.checked_add(4)?)?.try_into().ok()?;
    Some(u32::from_le_bytes(raw))
}

fn le_u64(bytes: &[u8], off: usize) -> Option<u64> {
    let raw: [u8; 8] = bytes.get(off..off.checked_add(8)?)?.try_into().ok()?;
    Some(u64::from_le_bytes(raw))
}

/// Read at most `max_chars` UTF-16 code units from a pointer (NUL-terminated when `stop_at_nul`),
/// in chunks with a single-unit fallback at page boundaries. Never raw-derefs game memory.
fn safe_wide_units(addr: usize, max_chars: usize, stop_at_nul: bool) -> Option<Vec<u16>> {
    if addr < 0x10000 || max_chars == 0 {
        return None;
    }
    let chunk_units = 16usize;
    let mut units = Vec::with_capacity(max_chars.min(128));
    let mut cursor = addr;
    let mut saw_valid = false;
    while units.len() < max_chars {
        let want = (max_chars - units.len()).min(chunk_units);
        let Some(bytes) = safe_read_bytes(cursor, want * 2) else {
            // A chunk can cross an unmapped page even though the string ends before it: retry
            // unit-by-unit until NUL or the first unreadable unit.
            while units.len() < max_chars {
                let Some(raw) = safe_read_bytes(cursor, 2) else { break };
                saw_valid = true;
                let unit = u16::from_le_bytes([raw[0], raw[1]]);
                if stop_at_nul && unit == 0 {
                    return Some(units);
                }
                units.push(unit);
                cursor += 2;
            }
            break;
        };
        saw_valid = true;
        let mut hit_nul = false;
        for chunk in bytes.chunks_exact(2) {
            let unit = u16::from_le_bytes([chunk[0], chunk[1]]);
            if stop_at_nul && unit == 0 {
                hit_nul = true;
                break;
            }
            units.push(unit);
            cursor += 2;
            if units.len() >= max_chars {
                break;
            }
        }
        if hit_nul {
            return Some(units);
        }
        if units.len() >= max_chars {
            break;
        }
    }
    if saw_valid {
        Some(units)
    } else {
        None
    }
}

#[allow(dead_code)]
fn safe_wide_string(addr: usize, max_chars: usize) -> Option<String> {
    safe_wide_units(addr, max_chars, true).map(|units| read_wide_string(&units))
}

/// Safe GuildWarsArray header read (`buffer` u32, capacity, size, param); returns (buffer_addr, size).
fn safe_read_gw_array(header_addr: usize) -> Option<(usize, usize)> {
    let header = safe_read_bytes(header_addr, 12)?;
    let buffer = le_u32(&header, 0)? as usize;
    let capacity = le_u32(&header, 4)?;
    let size = le_u32(&header, 8)? as usize;
    if size > capacity as usize || capacity > 0x10000 {
        return None;
    }
    if size == 0 || buffer == 0 {
        return Some((0, 0));
    }
    if buffer < 0x10000 || (buffer & 3) != 0 {
        return None;
    }
    Some((buffer, size))
}

/// Shared text hygiene for chat text and agent/item names: drops C0/C1 control chars (incl. NEL
/// U+0085 and GW markers \x01..\x10), bidi controls/overrides, zero-width/format chars
/// (U+200B..U+200F, U+202A..U+202E, U+2060..U+206F, U+FEFF, U+061C). Tabs/newlines are mapped to
/// spaces by the callers before this check.
fn is_dropped_format_char(ch: char) -> bool {
    let cp = ch as u32;
    ch.is_control()
        || cp == 0x061C
        || (0x200B..=0x200F).contains(&cp)
        || (0x202A..=0x202E).contains(&cp)
        || (0x2060..=0x206F).contains(&cp)
        || cp == 0xFEFF
}

/// Heuristic GW inline colour/format markers: \x101, \x107, \x108, \x10a, ... (GWCA EncStrings.h
/// constants) and item rarity wrappers around 0xA30..0xA4F. 0x100..=0x1FF is above Latin-1, so
/// normal German/European characters like ä (0xE4) are unaffected.
fn is_gw_format_marker(cp: u32) -> bool {
    ((0x100..=0x1FF).contains(&cp) && (cp & 0xFF) <= 0x10) || (0xA30..=0xA4F).contains(&cp)
}

/// Heuristic GW encoded-string/name sanitisation: removes controls/format markers/colour markers,
/// collapses whitespace and caps to `max_chars` Unicode scalar values (cap applied after filtering).
fn sanitize_gw_name(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, ' ' | '\t' | '\n' | '\r') {
            out.push(' ');
            continue;
        }
        if is_dropped_format_char(ch) {
            continue;
        }
        let cp = ch as u32;
        if is_gw_format_marker(cp) {
            continue;
        }
        out.push(ch);
    }
    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(max_chars).collect()
}

// ── v1.1 pure parsers (unit-tested offline) ──────────────────────────────────────────────────

const CHAT_LOG_LENGTH: usize = 0x200;
const CHAT_MESSAGE_HEADER_BYTES: usize = 0x10;
const CHAT_MESSAGE_TEXT_CAP: usize = 512;
/// 100-ns ticks between 1601-01-01 (FILETIME epoch) and 1970-01-01 (Unix epoch).
const FILETIME_UNIX_EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;

fn map_chat_channel(channel: u32) -> &'static str {
    match channel {
        0 => "alliance",
        1 => "team", // ALLIES
        3 | 10 => "all", // ALL / GLOBAL
        6 => "emote",
        9 => "guild",
        11 => "team",
        12 => "trade",
        14 => "whisper",
        5 | 7 | 13 => "system", // moderator / warning / advisory
        _ => "other",
    }
}

fn filetime_to_unix_ms(filetime: u64) -> u64 {
    (filetime / 10_000).saturating_sub(FILETIME_UNIX_EPOCH_DIFF_100NS / 10_000)
}

fn sanitize_chat_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch == '\n' || ch == '\r' || ch == '\t' {
            out.push(' ');
            continue;
        }
        if is_dropped_format_char(ch) || is_gw_format_marker(ch as u32) {
            continue;
        }
        out.push(ch);
    }
    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(CHAT_MESSAGE_TEXT_CAP).collect()
}

// ─────────────────────────────────────────────────────────────────────────────
// Encoded GW string decoding (GW_UI_AsyncDecodeStrWithCallback + fallback cleaner)
// ─────────────────────────────────────────────────────────────────────────────

// Encoded GW strings are cleaned with the non-blocking fallback cleaner below only.
// Game-decoder FFI (GW_UI_AsyncDecodeStrWithCallback) was tried in v1.2.4 and disabled in
// v1.2.5: calling the game TextParser decode from the bridge worker thread deadlocked/crashed
// Guild Wars in hookless GWToolbox mode. Never call game decode FFI from this worker.

/// Fallback cleaner for encoded GW strings when the game decoder is unavailable/timed out.
/// Removes encoded runs starting at 0x8100..=0x81FF (plus following non-ASCII continuation words
/// until plain ASCII text or the text wrappers 0x0107/0x0108), strips GW/colour/format markers and
/// collapses whitespace. Example raw chat units
/// `[0x8102,0x223B,0x010A,0x0B60,0x0107,'G','o','d',...,0x0108]` -> `"God Lord Of Dervish"`;
/// pure encoded item glyphs `[0x8102,0x3E67]` -> `""`; plain `"Müller"` is preserved.
fn strip_encoded_glyph_runs(units: &[u16]) -> String {
    let mut cleaned: Vec<u16> = Vec::with_capacity(units.len());
    let mut i = 0usize;
    while i < units.len() {
        let unit = units[i];
        if (0x8100..=0x81FF).contains(&unit) {
            i += 1;
            while i < units.len() {
                let next = units[i];
                if next == 0x0107 || next == 0x0108 || next < 0x80 {
                    break;
                }
                i += 1;
            }
            continue;
        }
        cleaned.push(unit);
        i += 1;
    }
    let raw = read_wide_string(&cleaned);
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, '\n' | '\r' | '\t') {
            out.push(' ');
            continue;
        }
        if is_dropped_format_char(ch) || is_gw_format_marker(ch as u32) {
            continue;
        }
        out.push(ch);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Sender heuristic: `"Sender: message"` (first `:`, non-empty sender <= 40 chars, no leading
/// bracket/angle marker) splits sender/message; otherwise sender is empty and the whole text is
/// the message. Message is capped to 512 chars.
fn split_chat_sender(text: &str) -> (String, String) {
    let trimmed = text.trim();
    let cap_message = |s: &str| s.trim().chars().take(CHAT_MESSAGE_TEXT_CAP).collect::<String>();
    if let Some(idx) = trimmed.find(':') {
        let prefix = trimmed[..idx].trim();
        let rest = trimmed[idx + 1..].trim();
        let sender_len = prefix.chars().count();
        let bracket_marker = prefix.starts_with('[')
            || prefix.starts_with('<')
            || prefix.starts_with('(')
            || prefix.starts_with('{');
        if !prefix.is_empty()
            && sender_len <= 40
            && !bracket_marker
            && !rest.is_empty()
            && !prefix.chars().any(|c| c.is_control())
        {
            return (prefix.to_string(), cap_message(rest));
        }
    }
    (String::new(), cap_message(trimmed))
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ChatCandidate {
    slot: u32,
    channel_code: u32,
    timestamp_ms: u64,
    text: String,
}

fn chat_text_hash(channel_code: u32, text: &str) -> u64 {
    // FNV-1a over channel + text (stable across runs, enough for slot-change detection).
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in channel_code
        .to_le_bytes()
        .iter()
        .chain(text.as_bytes().iter())
    {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    hash
}

/// Cache key for one chat ring slot: message pointer, channel code and FILETIME from the fixed
/// 16-byte ChatMessage header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ChatSlotKey {
    ptr: u32,
    channel_code: u32,
    filetime: u64,
}

/// Per-slot cache of cleaned chat text (bounded by the 512-slot ring). A slot whose
/// `(ptr, channel_code, filetime)` key is unchanged reuses the cached text instead of re-reading
/// and re-cleaning the wide message again. Empty cleaned text is cached too so unchanged encoded-
/// only messages are not re-read either; `invalidate` drops an entry when the slot pointer is null.
#[derive(Default)]
struct ChatSlotTextCache {
    slots: HashMap<u32, (ChatSlotKey, String)>,
}

impl ChatSlotTextCache {
    fn get(&self, slot: u32, key: ChatSlotKey) -> Option<&str> {
        match self.slots.get(&slot) {
            Some((cached_key, text)) if *cached_key == key => Some(text.as_str()),
            _ => None,
        }
    }

    fn insert(&mut self, slot: u32, key: ChatSlotKey, text: String) {
        self.slots.insert(slot, (key, text));
    }

    fn invalidate(&mut self, slot: u32) {
        self.slots.remove(&slot);
    }
}

/// Per-slot diff/dedupe for the GWCA chat ring: remembers (timestamp, text hash) per slot and
/// emits new/changed entries sorted chronologically. Bounded by the ring size (512 slots).
#[derive(Default)]
struct ChatRingTracker {
    slots: HashMap<u32, (u64, u64)>,
}

impl ChatRingTracker {
    fn diff(&mut self, entries: Vec<ChatCandidate>) -> Vec<ChatCandidate> {
        let mut fresh = Vec::new();
        for entry in entries {
            if entry.text.is_empty() {
                continue;
            }
            let key = (entry.timestamp_ms, chat_text_hash(entry.channel_code, &entry.text));
            if self.slots.get(&entry.slot) == Some(&key) {
                continue;
            }
            self.slots.insert(entry.slot, key);
            fresh.push(entry);
        }
        fresh.sort_by(|a, b| a.timestamp_ms.cmp(&b.timestamp_ms).then(a.slot.cmp(&b.slot)));
        fresh
    }
}

/// Maximum plausible remaining effect time (24 h cap); values above are treated as invalid.
const MAX_EFFECT_REMAINING_MS: u32 = 24 * 60 * 60 * 1000;

/// Pure effect, remaining ms mapping. The vendored `GW_Effect_GetTimeRemaining` export computes
/// `duration_ms - elapsed_ms` with a wrapping 32-bit subtraction and has no guard for effects
/// without a duration (`duration <= 0`) or already-expired effects. Mirror that semantics safely:
/// - no export, missing/invalid `duration` (non-finite or <= 0) => `None` (caller must not call);
/// - `raw == u32::MAX` (wrapped subtraction), values > 24 h, or values greater than
///   `ceil(duration * 1000)` => `None`;
/// - a genuine `0` with a valid positive duration stays `Some(0)` (expired).
fn map_effect_remaining_ms(
    export_present: bool,
    raw: Option<u32>,
    duration_secs: Option<f32>,
) -> Option<u32> {
    if !export_present {
        return None;
    }
    let duration = duration_secs?;
    if !duration.is_finite() || duration <= 0.0 {
        return None;
    }
    let raw_ms = raw?;
    if raw_ms == u32::MAX || raw_ms > MAX_EFFECT_REMAINING_MS {
        return None;
    }
    // f64 keeps the ceil conversion exact enough and cannot overflow for any finite f32 input.
    let duration_ms = (duration as f64 * 1000.0).ceil();
    if !duration_ms.is_finite() || duration_ms <= 0.0 || raw_ms as f64 > duration_ms {
        return None;
    }
    Some(raw_ms)
}

fn le_f32(bytes: &[u8], off: usize) -> Option<f32> {
    le_u32(bytes, off).map(f32::from_bits)
}

// Ping (v1.2.7 crash hotfix): the DnStat UI-frame ping read (`GW_UI_GetFrameByLabel` +
// `GW_UI_GetFrameContext` + LatencyFrameContext walk) was removed from the worker. Those GWCA UI
// exports walk live game UI frame structures and are only populated when GWCA hooks are enabled;
// calling them from the bridge worker thread every 300 ms in hooks-enabled mode caused Guild Wars
// access violations (0xC0000005). Ping is therefore unavailable (`metrics.pingMs` stays null)
// until a game-thread-safe read exists. Do not re-add UI frame walks here.

// ── Agent header block parser (v1.2.6) ──────────────────────────────────────────────────────

/// Fixed agent header block read once per candidate agent (`[0x00..0x1C0)` covers id, type,
/// position and every living-agent field used by the collector).
const AGENT_HEADER_BYTES: usize = 0x1C0;
/// Minimum bytes for the core fields (id @0x2C, x @0x74, y @0x78, type @0x9C).
const AGENT_CORE_BYTES: usize = 0x9C + 4;

#[derive(Debug, Clone, Copy, PartialEq)]
struct AgentLivingHeader {
    model_type: u16,
    primary: u8,
    secondary: u8,
    level: u8,
    hp_pct: f32,
    max_hp: u32,
    type_map: u32,
    login_number: u32,
    allegiance: u8,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct AgentHeader {
    id: u32,
    agent_type: u32,
    x: f32,
    y: f32,
    /// Present when the buffer covers the full `AGENT_HEADER_BYTES` block.
    living: Option<AgentLivingHeader>,
}

/// Pure parser for an agent header block (x86 little-endian offsets):
/// id u32 @0x2C, x f32 @0x74, y f32 @0x78, type u32 @0x9C; living-only fields: model_type u16
/// @0xF6, primary u8 @0x10E, secondary u8 @0x10F, level u8 @0x110, hp_pct f32 @0x134,
/// max_hp u32 @0x138, type_map u32 @0x15C, login_number u32 @0x184, allegiance u8 @0x1B5.
/// Returns `None` when the buffer is too short for the core fields.
fn parse_agent_header(bytes: &[u8]) -> Option<AgentHeader> {
    if bytes.len() < AGENT_CORE_BYTES {
        return None;
    }
    let id = le_u32(bytes, 0x2C)?;
    let x = le_f32(bytes, 0x74)?;
    let y = le_f32(bytes, 0x78)?;
    let agent_type = le_u32(bytes, 0x9C)?;
    let living = if bytes.len() >= AGENT_HEADER_BYTES {
        Some(AgentLivingHeader {
            model_type: le_u16(bytes, 0xF6)?,
            primary: le_u8(bytes, 0x10E)?,
            secondary: le_u8(bytes, 0x10F)?,
            level: le_u8(bytes, 0x110)?,
            hp_pct: le_f32(bytes, 0x134)?,
            max_hp: le_u32(bytes, 0x138)?,
            type_map: le_u32(bytes, 0x15C)?,
            login_number: le_u32(bytes, 0x184)?,
            allegiance: le_u8(bytes, 0x1B5)?,
        })
    } else {
        None
    };
    Some(AgentHeader { id, agent_type, x, y, living })
}

/// Validated GuildWarsArray header (`buffer` u32, capacity, size, param). Returns (buffer_ptr, count).
unsafe fn read_gw_array(header: *const u8) -> Option<(*const u8, usize)> {
    if !plausible(header) {
        return None;
    }
    let buffer = ru32(header, 0) as usize as *const u8;
    let capacity = ru32(header, 4);
    let size = ru32(header, 8);
    if size > capacity || capacity > 0x10000 {
        return None;
    }
    if size == 0 || buffer.is_null() {
        return Some((std::ptr::null(), 0));
    }
    if !plausible(buffer) {
        return None;
    }
    Some((buffer, size as usize))
}

unsafe fn read_ptr_array(header: *const u8, max: usize) -> Option<Vec<*const u8>> {
    let (buffer, count) = read_gw_array(header)?;
    if count == 0 {
        return Some(Vec::new());
    }
    let n = count.min(max);
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let p = ru32(buffer, i * 4) as usize as *const u8;
        out.push(p);
    }
    Some(out)
}

/// Format the 16-byte GWCA Uuid (read as four little-endian u32 words) like .NET Guid/Uuid:
/// timeLow(8) - timeMid(4) - timeHigh(4) - clockHi/clockLo(4) - node(12), lowercase hex.
fn format_uuid(raw: &[u32; 4]) -> String {
    let time_low = raw[0];
    let time_mid = raw[1] & 0xffff;
    let time_high = (raw[1] >> 16) & 0xffff;
    let clock_hi = raw[2] & 0xff;
    let clock_lo = (raw[2] >> 8) & 0xff;
    let node0 = (raw[2] >> 16) & 0xff;
    let node1 = (raw[2] >> 24) & 0xff;
    let node2 = raw[3] & 0xff;
    let node3 = (raw[3] >> 8) & 0xff;
    let node4 = (raw[3] >> 16) & 0xff;
    let node5 = (raw[3] >> 24) & 0xff;
    format!(
        "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        time_low, time_mid, time_high, clock_hi, clock_lo, node0, node1, node2, node3, node4, node5
    )
}

fn campaign_name(value: u32) -> &'static str {
    match value {
        0 => "Core",
        1 => "Prophecies",
        2 => "Factions",
        3 => "Nightfall",
        4 => "EyeOfTheNorth",
        5 => "BonusMissionPack",
        _ => "Unknown",
    }
}

fn instance_type_name(value: i32) -> &'static str {
    match value {
        0 => "Outpost",
        1 => "Explorable",
        2 => "Loading",
        _ => "Undefined",
    }
}

fn language_name(value: i32) -> &'static str {
    match value {
        0 => "English",
        1 => "Korean",
        2 => "French",
        3 => "German",
        4 => "Italian",
        5 => "Spanish",
        6 => "TraditionalChinese",
        8 => "Japanese",
        9 => "Polish",
        10 => "Russian",
        17 => "BorkBorkBork",
        _ => "Unknown",
    }
}

fn server_region_name(value: i32) -> &'static str {
    match value {
        -2 => "International",
        0 => "America",
        1 => "Korea",
        2 => "Europe",
        3 => "China",
        4 => "Japan",
        _ => "Unknown",
    }
}

fn continent_name(value: u32) -> &'static str {
    match value {
        0 => "Kryta",
        1 => "DevContinent",
        2 => "Cantha",
        3 => "BattleIsles",
        4 => "Elona",
        5 => "RealmOfTorment",
        _ => "Unknown",
    }
}

fn region_name(value: u32) -> &'static str {
    const NAMES: [&str; 28] = [
        "Kryta",
        "Maguuma",
        "Ascalon",
        "NorthernShiverpeaks",
        "HeroesAscent",
        "CrystalDesert",
        "FissureOfWoe",
        "Presearing",
        "Kaineng",
        "Kurzick",
        "Luxon",
        "ShingJea",
        "Kourna",
        "Vaabi",
        "Desolation",
        "Istan",
        "DomainOfAnguish",
        "TarnishedCoast",
        "DepthsOfTyria",
        "FarShiverpeaks",
        "CharrHomelands",
        "BattleIslands",
        "TheBattleOfJahai",
        "TheFlightNorth",
        "TheTenguAccords",
        "TheRiseOfTheWhiteMantle",
        "Swat",
        "DevRegion",
    ];
    NAMES.get(value as usize).copied().unwrap_or("Unknown")
}

/// Current GWCA `BagType` enum (GWCA / GWToolbox++, MIT):
/// None=0, Inventory=1, Equipped=2, NotCollected=3, Storage=4, MaterialStorage=5.
fn bag_type_name(value: u32) -> String {
    let name = match value {
        0 => "None",
        1 => "Inventory",
        2 => "Equipped",
        3 => "NotCollected",
        4 => "Storage",
        5 => "MaterialStorage",
        _ => "Unknown",
    };
    name.to_string()
}

fn hero_behavior_name(value: u32) -> &'static str {
    match value {
        0 => "Fight",
        1 => "Guard",
        2 => "Avoid",
        _ => "Undefined",
    }
}

fn hero_behavior_id(name: &str) -> Option<u32> {
    match name.trim().to_ascii_lowercase().as_str() {
        "fight" | "0" => Some(0),
        "guard" | "1" => Some(1),
        "avoid" | "avoidcombat" | "2" => Some(2),
        _ => None,
    }
}

fn class_from_allegiance(allegiance: u8) -> &'static str {
    match allegiance {
        1 => "ally",
        2 => "npc",
        3 => "enemy",
        4 | 5 => "ally",
        6 => "npc",
        _ => "unknown",
    }
}

// ── Collector state ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CollectorPresence {
    InGame,
    OutOfGame,
}

/// Pure state transition for collector presence. While out of game (character select, logout,
/// loading, missing player agent) all per-character cached data is cleared so HTTP endpoints
/// return 503/null instead of the previous character's data. Capabilities/health and the
/// event/chat rings are intentionally preserved.
pub(crate) fn apply_collector_presence(state: &mut BridgeState, presence: CollectorPresence) -> CollectorPresence {
    if presence == CollectorPresence::OutOfGame {
        state.clear_game_state();
    }
    presence
}

#[derive(Debug, Default)]
struct EventBaselines {
    map_id: Option<u32>,
    instance_type: Option<i32>,
    target_id: Option<Option<u32>>,
    level: Option<u32>,
    alive: Option<bool>,
    skill: Option<u32>,
}

impl EventBaselines {
    fn reset(&mut self) {
        *self = Self::default();
    }
}

pub struct GwcaCollector {
    api: GwcaApi,
    prev: EventBaselines,
    chat_tracker: ChatRingTracker,
    chat_text_cache: ChatSlotTextCache,
    fast_cycles: u64,
    /// True only when our own `GW_DisableHooks()` call succeeded (GWToolbox coexistence).
    hooks_disabled: bool,
}

impl GwcaCollector {
    pub fn new(api: GwcaApi, hooks_disabled: bool) -> Self {
        Self {
            api,
            prev: EventBaselines::default(),
            chat_tracker: ChatRingTracker::default(),
            chat_text_cache: ChatSlotTextCache::default(),
            fast_cycles: 0,
            hooks_disabled,
        }
    }

    #[allow(dead_code)]
    pub fn api(&self) -> &GwcaApi {
        &self.api
    }

    /// GameContext pointer. Own-hooks mode uses our GWCA export directly. In hookless/GWToolbox
    /// mode GWToolbox's `gwca.dll` export is authoritative on EVERY call: our own vendored GWCA's
    /// GameContext global stays null after hooks are disabled (lazy TLS resolver goes through the
    /// disabled hook helper), so we sync our own runtime global to the foreign pointer (or 0 when
    /// GWToolbox reports none) and return the foreign value only — never a stale cached own value.
    unsafe fn game_context(&self) -> Option<*const u8> {
        if self.hooks_disabled {
            let foreign = self.resolve_foreign_game_context();
            return self.sync_own_game_context_global(foreign);
        }
        let own = (self.api.get_game_context)();
        if plausible(own) { Some(own) } else { None }
    }

    /// Hookless only: read GWToolbox's current GameContext pointer via its loaded `gwca.dll` export
    /// `?GetGameContext@GW@@YAPAUGameContext@1@XZ` (ordinary loaded module, GetModuleHandleW
    /// only — never LoadLibrary/Initialize/EnableHooks/FreeLibrary). Null/implausible while not
    /// in game => None.
    fn resolve_foreign_game_context(&self) -> Option<*const u8> {
        if !self.hooks_disabled {
            return None;
        }
        let module = find_loaded_foreign_gwca_module();
        if module.is_null() {
            return None;
        }
        let get_game_context =
            unsafe { resolve_fn::<FnForeignGetGameContext>(module, FOREIGN_GET_GAME_CONTEXT_EXPORT) }?;
        let p = unsafe { get_game_context() };
        if plausible(p) {
            Some(p)
        } else {
            None
        }
    }

    /// Hookless only: synchronize our own vendored GWCA's runtime GameContext global (the absolute
    /// operand of our `GW_GetGameContext` thunk `A1 <global_va> C3`) to the authoritative foreign
    /// value (`Some(ptr)` when GWToolbox has a live context, `None` => write 0 to clear any stale
    /// cached pointer). Verify our export reads back the desired value and log once on first
    /// successful adoption or once on pattern/write failure (no per-cycle spam). Returns the
    /// foreign value only, never a cached own pointer.
    fn sync_own_game_context_global(&self, foreign: Option<*const u8>) -> Option<*const u8> {
        let desired = foreign.filter(|p| plausible(*p));
        let desired_bits: u32 = desired.map(|p| p as usize as u32).unwrap_or(0);
        let desired_ptr = desired_bits as usize as *const u8;
        let own = unsafe { (self.api.get_game_context)() };
        if own != desired_ptr {
            let Some(global_va) = read_game_context_global_from_export(self.api.get_game_context as usize) else {
                GC_ADOPT_ERROR_LOG.call_once(|| {
                    crate::log_error("hookless: could not adopt GWToolbox GameContext (pattern/write failed)");
                });
                return desired;
            };
            #[cfg(windows)]
            let wrote = {
                let mut written: usize = 0;
                let ok = unsafe {
                    win::WriteProcessMemory(
                        win::GetCurrentProcess(),
                        global_va as *mut c_void,
                        &desired_bits as *const u32 as *const c_void,
                        std::mem::size_of::<u32>(),
                        &mut written,
                    )
                };
                ok != 0 && written == std::mem::size_of::<u32>()
            };
            #[cfg(not(windows))]
            let wrote = false;
            let now = unsafe { (self.api.get_game_context)() };
            if wrote && now == desired_ptr {
                if desired.is_some() {
                    GC_ADOPT_SUCCESS_LOG.call_once(|| {
                        crate::log_info("hookless: adopted GWToolbox GameContext via gwca.dll");
                    });
                }
            } else {
                GC_ADOPT_ERROR_LOG.call_once(|| {
                    crate::log_error("hookless: could not adopt GWToolbox GameContext (pattern/write failed)");
                });
            }
        }
        desired
    }

    /// Clean raw GW encoded wide units WITHOUT calling game decode FFI and WITHOUT blocking.
    ///
    /// v1.2.4 invoked `GW_UI_AsyncDecodeStrWithCallback` from this worker thread; live testing
    /// showed that deadlocks/crashes Guild Wars (+ GWToolbox hookless mode) after entering the
    /// world. Game-decoder FFI is therefore disabled in v1.2.5: only the non-blocking fallback
    /// cleaner (`strip_encoded_glyph_runs`) + sanitizer run. Chat keeps readable plain-text
    /// remainders; fully encoded item/agent names become empty (item name omitted / agent name
    /// null); plain text and Latin-1 umlauts are preserved.
    fn clean_gw_encoded_units(&self, units: &[u16], max_chars: usize, chat: bool) -> String {
        let fallback = strip_encoded_glyph_runs(units);
        if chat {
            sanitize_chat_text(&fallback)
        } else {
            sanitize_gw_name(&fallback, max_chars)
        }
    }

    unsafe fn player_agent_id(&self) -> u32 {
        (self.api.get_player_agent_id)(0)
    }

    /// Clear cached game state and event-diff baselines when no character/player agent is available.
    fn mark_out_of_game(&mut self, state: &mut BridgeState) {
        apply_collector_presence(state, CollectorPresence::OutOfGame);
        self.prev.reset();
    }

    /// Fast collector (player state, skillbar, target, entities, baseline events). ~300 ms cadence.
    pub fn collect_fast(&mut self, state: &mut BridgeState) {
        let now_iso = iso8601(now_ms());
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
            self.collect_fast_inner(state, &now_iso)
        }));
        if result.is_err() {
            crate::log_warn("collector panic recovered in collect_fast");
        }
    }

    unsafe fn collect_fast_inner(&mut self, state: &mut BridgeState, now_iso: &str) {
        let Some(gc) = self.game_context() else {
            self.mark_out_of_game(state);
            return;
        };
        let world = rptr(gc, 0x2C);
        let character = rptr(gc, 0x44);
        let player_agent_id = self.player_agent_id();
        // One bounded block read of the player agent header instead of ~15 individual reads;
        // the candidate agent pointer is never raw-dereferenced.
        let player_agent = if player_agent_id != 0 && plausible(world) && plausible(character) {
            let p = (self.api.get_agent_by_id)(player_agent_id);
            if plausible(p) {
                safe_read_bytes(p as usize, AGENT_HEADER_BYTES)
                    .and_then(|buf| parse_agent_header(&buf).map(|header| (buf, header)))
                    .filter(|(_, header)| header.agent_type == 0xDB && header.living.is_some())
            } else {
                None
            }
        } else {
            None
        };
        let Some((agent_buf, agent_header)) = player_agent else {
            self.mark_out_of_game(state);
            return;
        };
        let Some(agent_living) = agent_header.living else {
            self.mark_out_of_game(state);
            return;
        };
        let _ = apply_collector_presence(state, CollectorPresence::InGame);

        let map_id = ru32(character, 0x198);
        let inst_type = (self.api.map_get_instance_type)();
        if let Some(prev) = self.prev.map_id {
            if prev != map_id {
                state.push_event_pairs("map_change", &[("mapId", serde_json::json!(map_id))]);
            }
        }
        if let Some(prev_type) = self.prev.instance_type {
            if prev_type != inst_type {
                if inst_type == 1 {
                    state.push_event_pairs("instance_start", &[("mapId", serde_json::json!(map_id))]);
                } else if prev_type == 1 {
                    state.push_event_pairs("instance_end", &[("mapId", serde_json::json!(map_id))]);
                }
            }
        }
        self.prev.map_id = Some(map_id);
        self.prev.instance_type = Some(inst_type);

        let type_map = agent_living.type_map;
        let hp_pct = agent_living.hp_pct;
        let max_hp = agent_living.max_hp;
        let energy_pct = le_f32(&agent_buf, 0x120).unwrap_or(0.0);
        let max_energy = le_u32(&agent_buf, 0x124).unwrap_or(0);
        let hp = if max_hp > 0 && hp_pct.is_finite() { hp_pct * max_hp as f32 } else { 0.0 };
        let energy = if max_energy > 0 && energy_pct.is_finite() { energy_pct * max_energy as f32 } else { 0.0 };
        let player_pos = (agent_header.x, agent_header.y);
        let mut player_primary = 0u32;
        let mut player_secondary = 0u32;
        let tags = le_u32(&agent_buf, 0x108).map(|p| p as usize as *const u8).unwrap_or(std::ptr::null());
        if plausible(tags) {
            player_primary = ru8(tags, 2) as u32;
            player_secondary = ru8(tags, 3) as u32;
        }
        if player_primary == 0 && player_secondary == 0 {
            player_primary = agent_living.primary as u32;
            player_secondary = agent_living.secondary as u32;
        }
        let player_alive = (type_map & 0x08) == 0 && hp_pct > 0.0;

        let level = ru32(world, 0x788);
        state.player_state = Some(PlayerState {
            current_experience: ru32(world, 0x740),
            level,
            current_luxon: ru32(world, 0x758),
            current_kurzick: ru32(world, 0x748),
            current_imperial: ru32(world, 0x768),
            current_balthazar: ru32(world, 0x798),
            max_luxon: ru32(world, 0x7BC),
            max_kurzick: ru32(world, 0x7B8),
            max_imperial: ru32(world, 0x7C4),
            max_balthazar: ru32(world, 0x7C0),
            total_luxon: ru32(world, 0x760),
            total_kurzick: ru32(world, 0x750),
            total_imperial: ru32(world, 0x770),
            total_balthazar: ru32(world, 0x7A0),
            current_hp: hp,
            max_hp,
            current_energy: energy,
            max_energy,
            primary_profession: player_primary,
            secondary_profession: player_secondary,
            pos_x: player_pos.0,
            pos_y: player_pos.1,
        });

        if let Some(prev) = self.prev.level {
            if level > prev {
                state.push_event_pairs("level_up", &[("level", serde_json::json!(level))]);
            }
        }
        self.prev.level = Some(level);

        if let Some(prev) = self.prev.alive {
            if prev && !player_alive {
                state.push_event_pairs("player_died", &[]);
            } else if !prev && player_alive {
                state.push_event_pairs("player_respawned", &[]);
            }
        }
        self.prev.alive = Some(player_alive);

        let using_skill = le_u16(&agent_buf, 0x1B8).unwrap_or(0) as u32;
        if let Some(prev) = self.prev.skill {
            if using_skill != 0 && using_skill != prev {
                let target = self.current_target_id().unwrap_or(0);
                state.push_event_pairs(
                    "skill_used",
                    &[("skillId", serde_json::json!(using_skill)), ("targetId", serde_json::json!(target))],
                );
            }
        }
        self.prev.skill = Some(using_skill);

        // Skillbar (8 slots + recharge cooldowns when available). Never keep the previous
        // character's skillbar if the GWCA skillbar is unavailable/mismatched this cycle.
        let mut next_skillbar: Option<Skillbar> = None;
        let sb_ptr = (self.api.get_player_skillbar)();
        if plausible(sb_ptr) {
            let sb_agent = ru32(sb_ptr, 0x0);
            if sb_agent == player_agent_id || sb_agent == 0 {
                let mut slots = Vec::with_capacity(8);
                for i in 0..8u32 {
                    let skill_off = 0x04 + (i as usize) * 0x14;
                    let skill_id = ru32(sb_ptr, skill_off + 0x0C);
                    let recharge = if skill_id == 0 {
                        None
                    } else if let Some(f) = self.api.skillbar_skill_recharge {
                        let raw = f(sb_ptr.add(skill_off));
                        if raw == u32::MAX { None } else { Some(raw) }
                    } else {
                        None
                    };
                    slots.push(SkillSlot {
                        slot: i + 1,
                        skill_id,
                        recharge_remaining_ms: recharge,
                    });
                }
                next_skillbar = Some(Skillbar { slots, updated_at: now_iso.to_string() });
            }
        }
        state.skillbar = next_skillbar;

        // Target id (optional exports).
        let target_id = self.current_target_id();
        if let Some(prev) = self.prev.target_id {
            if prev != target_id {
                state.push_event_pairs("target_changed", &[("targetId", serde_json::json!(target_id))]);
            }
        }
        self.prev.target_id = Some(target_id);
        state.target_id = target_id;

        // Entities are only collected with a valid player agent/position; never compute bogus
        // distances from (0,0) while the agent is missing.
        if let Some(entities) = self.collect_entities(player_agent_id, player_pos, state.entity_range) {
            state.raw_entities = entities;
            state.entities_updated_at = Some(now_iso.to_string());
        } else {
            state.raw_entities.clear();
            state.entities_updated_at = None;
        }
        // Direct ChatBuffer poll every second fast cycle (~600 ms); dedupe/diff per ring slot.
        if self.fast_cycles % 2 == 0 {
            self.collect_chat(state);
        }
        self.fast_cycles = self.fast_cycles.wrapping_add(1);
        // Ping is intentionally unavailable in v1.2.7: the DnStat UI-frame walk crashed
        // hooks-enabled sessions (see the ping note near `le_f32`). Keep the field null instead of
        // calling UI frame exports from the worker thread.
        state.ping_ms = None;
        state.metrics_updated_at = Some(now_iso.to_string());
    }

    unsafe fn collect_chat(&mut self, state: &mut BridgeState) {
        let entries = self.read_chat_ring();
        let fresh = self.chat_tracker.diff(entries);
        for entry in fresh {
            let (sender, message) = split_chat_sender(&entry.text);
            if message.is_empty() {
                continue;
            }
            state.push_chat_at(
                map_chat_channel(entry.channel_code),
                &sender,
                &message,
                entry.timestamp_ms,
            );
        }
    }

    unsafe fn read_chat_ring(&mut self) -> Vec<ChatCandidate> {
        let Some(get_chat_log) = self.api.chat_get_chat_log else {
            return Vec::new();
        };
        let cb = get_chat_log();
        if !plausible(cb) {
            return Vec::new();
        }
        let Some(ptr_bytes) = safe_read_at(cb as usize, 0x0C, CHAT_LOG_LENGTH * 4) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for slot in 0..CHAT_LOG_LENGTH {
            let Some(ptr) = le_u32(&ptr_bytes, slot * 4) else {
                continue;
            };
            let msg_addr = ptr as usize;
            if msg_addr < 0x10000 || (msg_addr & 3) != 0 {
                self.chat_text_cache.invalidate(slot as u32);
                continue;
            }
            let Some(header) = safe_read_bytes(msg_addr, CHAT_MESSAGE_HEADER_BYTES) else {
                continue;
            };
            let Some(channel_code) = le_u32(&header, 0) else {
                continue;
            };
            let Some(filetime) = le_u64(&header, 8) else {
                continue;
            };
            let key = ChatSlotKey { ptr, channel_code, filetime };
            // Unchanged slot (same pointer, channel, timestamp): reuse cleaned text and skip the
            // wide-text read + sanitizer entirely.
            if let Some(cached) = self.chat_text_cache.get(slot as u32, key) {
                if cached.is_empty() {
                    continue;
                }
                out.push(ChatCandidate {
                    slot: slot as u32,
                    channel_code,
                    timestamp_ms: filetime_to_unix_ms(filetime),
                    text: cached.to_string(),
                });
                continue;
            }
            let Some(text_addr) = msg_addr.checked_add(CHAT_MESSAGE_HEADER_BYTES) else {
                continue;
            };
            let Some(units) = safe_wide_units(text_addr, CHAT_MESSAGE_TEXT_CAP, true) else {
                continue;
            };
            if units.is_empty() {
                self.chat_text_cache.insert(slot as u32, key, String::new());
                continue;
            }
            let text = self.clean_gw_encoded_units(&units, CHAT_MESSAGE_TEXT_CAP, true);
            if text.is_empty() {
                self.chat_text_cache.insert(slot as u32, key, String::new());
                continue;
            }
            self.chat_text_cache.insert(slot as u32, key, text.clone());
            out.push(ChatCandidate {
                slot: slot as u32,
                channel_code,
                timestamp_ms: filetime_to_unix_ms(filetime),
                text,
            });
        }
        out
    }

    unsafe fn agent_name(&self, agent: *const u8, agent_id: u32) -> Option<String> {
        let read_name = |ptr: *const u16| -> Option<String> {
            let addr = ptr as usize;
            if addr < 0x10000 {
                return None;
            }
            let units = safe_wide_units(addr, 64, true)?;
            if units.is_empty() {
                return None;
            }
            let clean = self.clean_gw_encoded_units(&units, 64, false);
            if clean.is_empty() {
                None
            } else {
                Some(clean)
            }
        };
        if let Some(f) = self.api.agent_get_enc_name_by_agent {
            if let Some(name) = read_name(f(agent)) {
                return Some(name);
            }
        }
        if let Some(f) = self.api.agent_get_enc_name_by_id {
            if let Some(name) = read_name(f(agent_id)) {
                return Some(name);
            }
        }
        None
    }

    unsafe fn current_target_id(&self) -> Option<u32> {
        let raw = if let Some(f) = self.api.get_evaluated_target_id {
            f()
        } else if let Some(f) = self.api.get_target_id {
            f()
        } else {
            0
        };
        if raw == 0 { None } else { Some(raw) }
    }

    /// Collect entities within `entity_range` (clamped like `BridgeState::entities_response`).
    /// Every candidate agent is read once as a bounded fixed header block via `safe_read_bytes`;
    /// out-of-range / non-finite / unsupported agents are skipped before any name or effect call.
    /// `entity_limit` is intentionally NOT applied here so `totalCount` stays the count in range.
    unsafe fn collect_entities(
        &self,
        player_agent_id: u32,
        player_pos: (f32, f32),
        entity_range: u32,
    ) -> Option<Vec<BridgeEntity>> {
        let range = entity_range.clamp(MIN_RANGE, MAX_RANGE) as f32;
        let array_header = (self.api.get_agent_array)();
        if !plausible(array_header) {
            return None;
        }
        let (buffer, count) = read_gw_array(array_header)?;
        if count == 0 || buffer.is_null() {
            return Some(Vec::new());
        }
        let mut out = Vec::with_capacity(count.min(128));
        for i in 0..count.min(512) {
            let agent = ru32(buffer, i * 4) as usize as *const u8;
            if !plausible(agent) {
                continue;
            }
            // Core fields (id/type/x/y) plus living fields in ONE bounded block read.
            let Some(header_bytes) = safe_read_bytes(agent as usize, AGENT_HEADER_BYTES) else {
                continue;
            };
            let Some(header) = parse_agent_header(&header_bytes) else {
                continue;
            };
            if header.id == 0 || !matches!(header.agent_type, 0xDB | 0x200 | 0x400) {
                continue;
            }
            let (x, y) = (header.x, header.y);
            if !x.is_finite() || !y.is_finite() {
                continue;
            }
            let dx = x - player_pos.0;
            let dy = y - player_pos.1;
            let distance = (dx * dx + dy * dy).sqrt();
            // Range pre-filter: skip out-of-range agents before any name/effect call or extra read.
            if !distance.is_finite() || distance > range {
                continue;
            }
            let agent_id = header.id;
            let agent_type = header.agent_type;
            let agent_name = self.agent_name(agent, agent_id);
            let entity = match agent_type {
                0x400 => BridgeEntity {
                    id: agent_id,
                    entity_type: "item".into(),
                    name: agent_name,
                    primary: None,
                    secondary: None,
                    level: None,
                    hp: None,
                    max_hp: None,
                    x,
                    y,
                    distance,
                    alive: true,
                    effects: vec![],
                },
                0x200 => BridgeEntity {
                    id: agent_id,
                    entity_type: "gadget".into(),
                    name: agent_name,
                    primary: None,
                    secondary: None,
                    level: None,
                    hp: None,
                    max_hp: None,
                    x,
                    y,
                    distance,
                    alive: true,
                    effects: vec![],
                },
                0xDB => {
                    let Some(living) = header.living else {
                        continue;
                    };
                    let allegiance = living.allegiance;
                    let level = living.level as u32;
                    let type_map = living.type_map;
                    let hp_pct = living.hp_pct;
                    let max_hp_raw = living.max_hp;
                    let model_type = living.model_type as u32;
                    let login_number = living.login_number;
                    let is_player_agent = type_map & 0x0040_0000 != 0 || model_type == 0x3000 || login_number > 0;
                    let mut etype = if agent_id == player_agent_id {
                        "player"
                    } else if is_player_agent {
                        if allegiance == 3 { "enemy" } else { "player" }
                    } else {
                        class_from_allegiance(allegiance)
                    };
                    if etype == "unknown" {
                        etype = "unknown";
                    }
                    let primary = living.primary as u32;
                    let secondary = living.secondary as u32;
                    let (hp, max_hp) = if max_hp_raw > 0 && hp_pct.is_finite() {
                        (Some(hp_pct * max_hp_raw as f32), Some(max_hp_raw as f32))
                    } else {
                        (None, None)
                    };
                    let alive = (type_map & 0x08) == 0 && hp_pct > 0.0;
                    let name = agent_name.or_else(|| {
                        if agent_id == player_agent_id {
                            Some("Player".to_string())
                        } else {
                            None
                        }
                    });
                    let effects = self.collect_agent_effects(agent_id);
                    BridgeEntity {
                        id: agent_id,
                        entity_type: etype.into(),
                        name,
                        primary: if primary > 0 { Some(primary) } else { None },
                        secondary: if secondary > 0 { Some(secondary) } else { None },
                        level: if level > 0 { Some(level) } else { None },
                        hp,
                        max_hp,
                        x,
                        y,
                        distance,
                        alive,
                        effects,
                    }
                }
                _ => continue,
            };
            out.push(entity);
        }
        Some(out)
    }

    unsafe fn collect_agent_effects(&self, agent_id: u32) -> Vec<EntityEffect> {
        let Some(f) = self.api.effects_agent_effects_array else {
            return Vec::new();
        };
        let ptr = f(agent_id);
        if !plausible(ptr) {
            return Vec::new();
        }
        let ptr_addr = ptr as usize;
        let mut effects = Vec::new();
        // AgentEffects: AgentId @0, Buffs array @0x4 (stride 16), Effects array @0x14 (stride 24).
        if let Some(header_addr) = ptr_addr.checked_add(0x04) {
            if let Some((buffer, count)) = safe_read_gw_array(header_addr) {
                if buffer != 0 {
                    for i in 0..count.min(16) {
                        let base = buffer + i * 16;
                        let Some(raw) = safe_read_bytes(base, 16) else {
                            continue;
                        };
                        let skill_id = le_u32(&raw, 0).unwrap_or(0);
                        if skill_id != 0 {
                            effects.push(EntityEffect { skill_id, remaining_ms: None });
                        }
                    }
                }
            }
        }
        if let Some(header_addr) = ptr_addr.checked_add(0x14) {
            if let Some((buffer, count)) = safe_read_gw_array(header_addr) {
                if buffer != 0 {
                    for i in 0..count.min(16) {
                        let base = buffer + i * 24;
                        // Validate the Effect struct with a safe read before calling the export.
                        let Some(raw) = safe_read_bytes(base, 24) else {
                            continue;
                        };
                        let skill_id = le_u32(&raw, 0).unwrap_or(0);
                        if skill_id == 0 {
                            continue;
                        }
                        // Effect::duration is a float at +0x10 (non-zero only for timed effects).
                        // Never call the export for zero/invalid durations: it would compute
                        // `0 - elapsed` as a wrapping u32 and report ~49 days.
                        let duration = le_f32(&raw, 0x10);
                        let remaining_ms = match (self.api.effect_get_time_remaining, duration) {
                            (Some(export), Some(d)) if d.is_finite() && d > 0.0 => {
                                let raw_remaining = export(base as *const u8);
                                map_effect_remaining_ms(true, Some(raw_remaining), Some(d))
                            }
                            _ => None,
                        };
                        effects.push(EntityEffect { skill_id, remaining_ms });
                    }
                }
            }
        }
        effects.truncate(32);
        effects
    }

    /// Heavy collector (~1.5 s cadence): login, character select, info, instance, title, build
    /// context/build, quest log, party, inventory, social.
    pub fn collect_heavy(&mut self, state: &mut BridgeState) {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
            self.collect_heavy_inner(state)
        }));
        if result.is_err() {
            crate::log_warn("collector panic recovered in collect_heavy");
        }
    }

    /// Account-wide data that stays valid at the character-select screen: login name/email (when
    /// CharContext is readable) and the roster from `GW_GetAvailableChars` regardless of the live
    /// player-agent/in-game gate. When a source is temporarily implausible, the last known value
    /// is kept rather than serving a spurious 503; a readable empty roster overwrites to empty.
    unsafe fn collect_account_scope(&self, state: &mut BridgeState, character: *const u8) {
        if plausible(character) {
            let character_name = rwide(character, 0x74, 20);
            let email = rwide(character, 0x3D0, 64);
            if !character_name.is_empty() || !email.is_empty() {
                state.login = Some(Login { email, character_name });
            }
        }

        // character select from GW_GetAvailableChars() (GuildWarsArray<CharacterInformation>*).
        let chars_ptr = (self.api.get_available_chars)();
        if !plausible(chars_ptr) {
            return;
        }
        let Some((buffer, count)) = read_gw_array(chars_ptr) else {
            return;
        };
        let mut characters: Vec<Character> = Vec::new();
        if !buffer.is_null() {
            for i in 0..count.min(24) {
                let base = buffer.add(i * 0x84);
                let mut raw_uuid = [0u32; 4];
                for (j, slot) in raw_uuid.iter_mut().enumerate() {
                    *slot = ru32(base, 0x08 + j * 4);
                }
                let name = rwide(base, 0x18, 20);
                let props_base = base.add(0x40);
                let props = |idx: usize| ru32(props_base, idx * 4);
                let primary = (props(2) >> 20) & 0xF;
                let secondary = (props(7) >> 10) & 0xF;
                let level = (props(7) >> 4) & 0x3F;
                let campaign_num = props(7) & 0xF;
                let map_id = (props(0) >> 16) & 0xFFFF;
                let pvp = ((props(7) >> 9) & 1) == 1;
                characters.push(Character {
                    uuid: format_uuid(&raw_uuid),
                    name,
                    primary,
                    secondary,
                    campaign: serde_json::json!(campaign_name(campaign_num)),
                    map_id,
                    level,
                    pvp,
                });
            }
        }
        let current = if !characters.is_empty() {
            let mut current_uuid_raw = [0u32; 4];
            if plausible(character) {
                for (j, slot) in current_uuid_raw.iter_mut().enumerate() {
                    *slot = ru32(character, 0x64 + j * 4);
                }
            }
            let current_uuid = format_uuid(&current_uuid_raw);
            if current_uuid_raw.iter().any(|&v| v != 0) {
                characters.iter().find(|c| c.uuid == current_uuid).cloned().or_else(|| characters.first().cloned())
            } else {
                characters.first().cloned()
            }
        } else {
            None
        };
        state.current_character = current;
        state.characters = characters;
    }

    unsafe fn collect_heavy_inner(&mut self, state: &mut BridgeState) {
        let Some(gc) = self.game_context() else {
            // No GameContext (e.g. character select/loading): still refresh the account roster
            // independently of the in-game gate, then clear only per-character data.
            self.collect_account_scope(state, std::ptr::null());
            self.mark_out_of_game(state);
            return;
        };
        let world = rptr(gc, 0x2C);
        let character = rptr(gc, 0x44);
        let player_agent_id = self.player_agent_id();
        // Always update login + roster before checking for a live player agent.
        self.collect_account_scope(state, character);
        let in_game_agent = if player_agent_id != 0 && plausible(world) && plausible(character) {
            let p = (self.api.get_agent_by_id)(player_agent_id);
            plausible(p) && ru32(p, 0x9C) == 0xDB
        } else {
            false
        };
        if !in_game_agent {
            self.mark_out_of_game(state);
            return;
        }
        let _ = apply_collector_presence(state, CollectorPresence::InGame);

        // info
        let account_info = rptr(world, 0x0);
        state.info = if plausible(account_info) {
            let account_name_ptr = rptr(account_info, 0x0);
            let account_name = if plausible(account_name_ptr) {
                rwide(account_name_ptr, 0, 64)
            } else {
                String::new()
            };
            let mut raw_uuid = [0u32; 4];
            for (j, slot) in raw_uuid.iter_mut().enumerate() {
                *slot = ru32(character, 0x64 + j * 4);
            }
            let character_name = rwide(character, 0x74, 20);
            let email = rwide(character, 0x3D0, 64);
            Some(PlayerInfo {
                uuid: format_uuid(&raw_uuid),
                email,
                character_name,
                account_name,
                wins: ru32(account_info, 0x4),
                losses: ru32(account_info, 0x8),
                rating: ru32(account_info, 0xC),
                qualifier_points: ru32(account_info, 0x10),
                rank: ru32(account_info, 0x14),
                tournament_reward_points: ru32(account_info, 0x18),
            })
        } else {
            None
        };

        // instance info (always overwrite)
        let inst_type = (self.api.map_get_instance_type)();
        let server_region = (self.api.map_get_region)();
        let language = {
            let raw = ru32(character, 0x230) as i32;
            if raw == 0 || language_name(raw) != "Unknown" {
                raw
            } else {
                (self.api.map_get_language)()
            }
        };
        let mut campaign = 0xFFFF_FFFFu32;
        let mut continent = 0xFFFF_FFFFu32;
        let mut region = 0xFFFF_FFFFu32;
        if let Some(f) = self.api.map_get_map_info {
            let info_ptr = f(0);
            if plausible(info_ptr) {
                campaign = ru32(info_ptr, 0x0);
                continent = ru32(info_ptr, 0x4);
                region = ru32(info_ptr, 0x8);
            }
        }
        let hard_mode = self.api.party_is_hard_mode.map(|f| f()).unwrap_or(false);
        state.instance = Some(InstanceInfo {
            map_id: ru32(character, 0x198),
            district_number: ru32(character, 0x22C),
            foes_killed: ru32(world, 0x84C),
            foes_to_kill: ru32(world, 0x850),
            instance_type: instance_type_name(inst_type).into(),
            district_region: server_region_name(server_region).into(),
            language: language_name(language).into(),
            campaign: campaign_name(campaign).into(),
            continent: continent_name(continent).into(),
            region: region_name(region).into(),
            difficulty: if hard_mode { "Hard".into() } else { "Normal".into() },
        });

        // title (optional) — clear when the export is absent or no title is active.
        state.title = None;
        if let (Some(get_title), Some(get_title_id)) = (self.api.player_get_active_title, self.api.player_get_active_title_id) {
            let title_ptr = get_title();
            if plausible(title_ptr) {
                let props = ru32(title_ptr, 0x0);
                let points = ru32(title_ptr, 0x4);
                let tier_idx = ru32(title_ptr, 0x8);
                let points_cur = ru32(title_ptr, 0xC);
                let points_next = ru32(title_ptr, 0x18);
                let max_tier_idx = ru32(title_ptr, 0x20);
                state.title = Some(TitleInfo {
                    id: get_title_id(),
                    title_name: None,
                    is_percentage: (props & 1) != 0,
                    current_points: points,
                    points_for_current_rank: points_cur,
                    points_for_next_rank: points_next,
                    tier_number: tier_idx,
                    max_tier_number: max_tier_idx,
                });
            }
        }

        // build context + build (clear if no profession state for the current player agent).
        let profession = self.find_profession_state(world, player_agent_id);
        if let Some((primary, secondary, unlocked_professions)) = profession {
            let unlocked_skills = read_gw_array(world.add(0x710))
                .and_then(|(buf, count)| {
                    if buf.is_null() {
                        Some(Vec::new())
                    } else if count <= 4096 {
                        let mut out = Vec::with_capacity(count);
                        for i in 0..count {
                            out.push(ru32(buf, i * 4));
                        }
                        Some(out)
                    } else {
                        None
                    }
                })
                .unwrap_or_default();
            state.build_context = Some(BuildContext {
                primary_profession_id: primary,
                unlocked_professions,
                unlocked_character_skills: unlocked_skills,
            });
            state.build = self.get_build_for_agent(world, player_agent_id, primary, secondary);
        } else {
            state.build_context = None;
            state.build = None;
        }

        // quest log (always overwrite)
        let active = self
            .api
            .quest_get_active_quest_id
            .map(|f| f())
            .unwrap_or_else(|| ru32(world, 0x528));
        let mut quests = Vec::new();
        if let Some((buffer, count)) = read_gw_array(world.add(0x52C)) {
            if !buffer.is_null() {
                for i in 0..count.min(200) {
                    let base = buffer.add(i * 0x34);
                    quests.push(QuestEntry {
                        quest_id: ru32(base, 0x0),
                        map_from: ru32(base, 0x14),
                    });
                }
            }
        }
        state.quest_log = Some(QuestLog { current_quest_id: active, quests });

        // party, inventory, social: overwrite with None if their source is unavailable.
        state.party = self.collect_party(world, player_agent_id);
        state.inventory = self.collect_inventory();
        state.social = self.collect_social(gc);
    }

    unsafe fn find_profession_state(&self, world: *const u8, agent_id: u32) -> Option<(u32, u32, u32)> {
        if !plausible(world) || agent_id == 0 {
            return None;
        }
        let (buffer, count) = read_gw_array(world.add(0x6BC))?;
        if buffer.is_null() {
            return None;
        }
        for i in 0..count.min(64) {
            let base = buffer.add(i * 20);
            if ru32(base, 0) == agent_id {
                return Some((ru32(base, 4), ru32(base, 8), ru32(base, 12)));
            }
        }
        None
    }

    unsafe fn skillbar_for_agent(&self, world: *const u8, agent_id: u32) -> Option<[u32; 8]> {
        if !plausible(world) || agent_id == 0 {
            return None;
        }
        if let Some(get_sb) = self.api.get_skillbar {
            let ptr = get_sb(agent_id);
            if plausible(ptr) && (ru32(ptr, 0) == agent_id || ru32(ptr, 0) == 0) {
                let mut skills = [0u32; 8];
                for (i, slot) in skills.iter_mut().enumerate() {
                    *slot = ru32(ptr, 0x04 + i * 0x14 + 0x0C);
                }
                return Some(skills);
            }
        }
        let (buffer, count) = read_gw_array(world.add(0x6F0))?;
        if buffer.is_null() {
            return None;
        }
        for i in 0..count.min(32) {
            let base = buffer.add(i * 0xBC);
            if ru32(base, 0) == agent_id {
                let mut skills = [0u32; 8];
                for (j, slot) in skills.iter_mut().enumerate() {
                    *slot = ru32(base, 0x04 + j * 0x14 + 0x0C);
                }
                return Some(skills);
            }
        }
        None
    }

    unsafe fn attributes_for_agent(&self, world: *const u8, agent_id: u32) -> Vec<AttributeEntry> {
        let mut out = Vec::new();
        if !plausible(world) || agent_id == 0 {
            return out;
        }
        if let Some((buffer, count)) = read_gw_array(world.add(0xAC)) {
            if !buffer.is_null() {
                for i in 0..count.min(16) {
                    let base = buffer.add(i * 1084);
                    if ru32(base, 0) == agent_id {
                        for a in 0..54usize {
                            let attr = base.add(4 + a * 20);
                            let id = ru32(attr, 0x0);
                            let base_points = ru32(attr, 0x4);
                            let total = ru32(attr, 0x8);
                            if base_points > 0 && total >= base_points {
                                out.push(AttributeEntry { id, base_points, total_points: total });
                            }
                        }
                        break;
                    }
                }
            }
        }
        out
    }

    unsafe fn get_build_for_agent(&self, world: *const u8, agent_id: u32, primary: u32, secondary: u32) -> Option<BuildEntry> {
        let skills = self.skillbar_for_agent(world, agent_id)?;
        let attributes = self.attributes_for_agent(world, agent_id);
        Some(BuildEntry {
            primary,
            secondary,
            attributes,
            skills: skills.to_vec(),
        })
    }

    unsafe fn collect_party(&self, world: *const u8, player_agent_id: u32) -> Option<PartyLoadout> {
        let party_ptr = (self.api.party_get_party_info)(0);
        if !plausible(party_ptr) {
            return None;
        }
        let mut entries = Vec::new();
        // Player entry (heroId 0, Undefined) first.
        if let Some((primary, secondary, _)) = self.find_profession_state(world, player_agent_id) {
            if let Some(build) = self.get_build_for_agent(world, player_agent_id, primary, secondary) {
                entries.push(PartyMember { hero_id: 0, hero_behavior: "Undefined".into(), build });
            }
        }
        // Heroes array at PartyInfo + 0x24; HeroPartyMember = 24 bytes.
        if let Some((buffer, count)) = read_gw_array(party_ptr.add(0x24)) {
            if !buffer.is_null() {
                for i in 0..count.min(8) {
                    let base = buffer.add(i * 24);
                    let agent_id = ru32(base, 0x0);
                    let hero_id = ru32(base, 0x8) as i32;
                    let profession = self.find_profession_state(world, agent_id);
                    let (primary, secondary) = match profession {
                        Some((p, s, _)) => (p, s),
                        None => (0, 0),
                    };
                    let build = self
                        .get_build_for_agent(world, agent_id, primary, secondary)
                        .unwrap_or_default();
                    let behavior = self
                        .hero_behavior_for(world, agent_id, hero_id as u32)
                        .map(hero_behavior_name)
                        .unwrap_or("Undefined");
                    entries.push(PartyMember {
                        hero_id,
                        hero_behavior: behavior.into(),
                        build,
                    });
                }
            }
        }
        Some(PartyLoadout { entries })
    }

    unsafe fn hero_behavior_for(&self, world: *const u8, agent_id: u32, hero_id: u32) -> Option<u32> {
        if !plausible(world) {
            return None;
        }
        if let Some((buffer, count)) = read_gw_array(world.add(0x584)) {
            if !buffer.is_null() {
                for i in 0..count.min(16) {
                    let base = buffer.add(i * 0x24);
                    if ru32(base, 0x4) == agent_id || (hero_id != 0 && ru32(base, 0x0) == hero_id) {
                        return Some(ru32(base, 0xC));
                    }
                }
            }
        }
        None
    }

    /// Read the item's wide name pointer fields safely, preferring `single_item_name`,
    /// then `customized`, then `name_enc` (Item.h offsets 0x3C / 0x18 / 0x34). Encoded names are
    /// decoded via GWCA (or the fallback cleaner), stripped and capped to 80 chars.
    unsafe fn item_name_from_bytes(&self, item: &[u8]) -> Option<String> {
        for off in [0x3Cusize, 0x18usize, 0x34usize] {
            let Some(ptr) = le_u32(item, off) else {
                continue;
            };
            let addr = ptr as usize;
            if addr < 0x10000 {
                continue;
            }
            let Some(units) = safe_wide_units(addr, 128, true) else {
                continue;
            };
            if units.is_empty() {
                continue;
            }
            let name = self.clean_gw_encoded_units(&units, 80, false);
            if !name.is_empty() {
                return Some(name);
            }
        }
        None
    }

    unsafe fn collect_inventory(&self) -> Option<InventoryInfo> {
        let inv_ptr = (self.api.items_get_inventory)();
        if !plausible(inv_ptr) {
            return None;
        }
        let mut bags = Vec::new();
        for bag_idx in 0..23u32 {
            let bag = (self.api.items_get_bag_by_index)(bag_idx);
            if !plausible(bag) {
                continue;
            }
            let bag_addr = bag as usize;
            let bag_header = safe_read_bytes(bag_addr, 0x28);
            let bag_type = bag_header
                .as_deref()
                .and_then(|bytes| le_u32(bytes, 0x0))
                .unwrap_or(0);
            let mut items = Vec::new();
            if let Some(items_addr) = bag_addr.checked_add(0x18) {
                if let Some((buffer, count)) = safe_read_gw_array(items_addr) {
                    if buffer != 0 {
                        // Read the whole bag's item-pointer array in one bounded safe read.
                        let n = count.min(128);
                        if let Some(ptr_bytes) = safe_read_bytes(buffer, n * 4) {
                            for i in 0..n {
                                let Some(item_addr) = le_u32(&ptr_bytes, i * 4).map(|p| p as usize) else {
                                    continue;
                                };
                                if item_addr < 0x10000 || (item_addr & 3) != 0 {
                                    continue;
                                }
                                // Item struct is 0x54 bytes (Item.h); safe-read the whole fixed header.
                                let Some(item) = safe_read_bytes(item_addr, 0x54) else {
                                    continue;
                                };
                                let item_model_id = le_u32(&item, 0x2C).unwrap_or(0);
                                let quantity = le_u16(&item, 0x4C).unwrap_or(0) as u32;
                                let value = le_u16(&item, 0x24).unwrap_or(0) as u32;
                                let model_file_id = le_u32(&item, 0x1C).unwrap_or(0);
                                let item_type_raw = le_u8(&item, 0x20).unwrap_or(0);
                                let name = self.item_name_from_bytes(&item);
                                items.push(InventoryItem {
                                    item_model_id,
                                    name,
                                    quantity: if quantity == 0 { 1 } else { quantity },
                                    item_type: Some(format!("Type{}", item_type_raw)),
                                    value: Some(value),
                                    model_file_id: Some(model_file_id),
                                });
                            }
                        }
                    }
                }
            }
            bags.push(InventoryBag { bag_type: bag_type_name(bag_type), items });
        }
        Some(InventoryInfo { bags })
    }

    unsafe fn collect_social(&self, gc: *const u8) -> Option<Social> {
        let now = iso8601(now_ms());
        let guild_ptr = (self.api.guild_get_player_guild)();
        let mut guild = None;
        let mut members = Vec::new();
        if plausible(guild_ptr) {
            let name = rwide(guild_ptr, 0x30, 32);
            let tag = rwide(guild_ptr, 0x80, 8);
            if !name.is_empty() || !tag.is_empty() {
                guild = Some(GuildInfo { name, tag });
            }
            // Guild roster via GameContext->Guild (0x3C) -> GuildContext.PlayerRoster @0x358.
            let guild_ctx = rptr(gc, 0x3C);
            if plausible(guild_ctx) {
                if let Some(ptrs) = read_ptr_array(guild_ctx.add(0x358), 200) {
                    for p in ptrs {
                        if !plausible(p) {
                            continue;
                        }
                        let current_name = rwide(p, 0x30, 20);
                        if current_name.is_empty() {
                            continue;
                        }
                        let offline = ru32(p, 0xDC);
                        let member_type = ru32(p, 0xE0);
                        members.push(GuildMember {
                            name: current_name,
                            rank: Some(member_type),
                            online: Some(offline == 0),
                        });
                    }
                }
            }
        }
        let mut friends = Vec::new();
        let friend_count = (self.api.friend_number_of_friends)(1); // FriendType::Friend
        for i in 0..friend_count.min(200) {
            let f = (self.api.friend_by_index)(i);
            if !plausible(f) {
                continue;
            }
            let ftype = ru32(f, 0x0);
            if ftype != 1 {
                continue;
            }
            let status = ru32(f, 0x4);
            // Alias/Charname occupy 20 bytes each at 0x18/0x2C (next field FriendId at 0x40);
            // read them as bounded narrow fields, never as 20 UTF-16 code units (40 bytes).
            let charname = rname(f, FRIEND_CHARNAME_OFFSET, FRIEND_NAME_FIELD_BYTES);
            let alias = rname(f, FRIEND_ALIAS_OFFSET, FRIEND_NAME_FIELD_BYTES);
            let name = if !charname.is_empty() { charname } else { alias };
            if name.is_empty() {
                continue;
            }
            let online = matches!(status, 1 | 2 | 3);
            friends.push(FriendInfo { name, online });
        }
        members.truncate(200);
        friends.truncate(200);
        Some(Social { guild, members, friends, updated_at: now })
    }

    /// Execute a Stufe-1 action on the worker thread (GWCA calls serialized here). `state_ok` is
    /// copied out of the shared state before calling so the lock is not held across the action.
    pub fn execute_action(&mut self, state_ok: bool, request: ActionRequest) -> ActionReply {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.execute_action_inner(state_ok, request)));
        match result {
            Ok(reply) => reply,
            Err(_) => {
                crate::log_error("action panic recovered");
                ActionReply::fail(503, "failed")
            }
        }
    }

    fn execute_action_inner(&mut self, state_ok: bool, request: ActionRequest) -> ActionReply {
        if !state_ok {
            return ActionReply::fail(503, "unsupported");
        }
        unsafe {
            let Some(gc) = self.game_context() else {
                crate::log_warn(
                    "action rejected: no game context (in game? hookless GWToolbox GameContext not available yet)",
                );
                return ActionReply::fail(503, "not_in_game");
            };
            match request {
                ActionRequest::ApplyBuild { code } => {
                    let inst = (self.api.map_get_instance_type)();
                    if inst == 1 || inst == 2 {
                        crate::log_warn("apply_build: rejected (not in outpost)");
                        return ActionReply::fail(409, "not_in_game");
                    }
                    let c_code = match CString::new(code.trim()) {
                        Ok(c) => c,
                        Err(_) => return ActionReply::fail(400, "invalid_code"),
                    };
                    let mut template = SkillTemplateRaw::default();
                    if !(self.api.decode_skill_template)(&mut template, c_code.as_ptr()) {
                        return ActionReply::fail(400, "invalid_code");
                    }
                    let agent_id = self.player_agent_id();
                    if agent_id == 0 {
                        crate::log_warn("apply_build: no game context/player agent (in game?)");
                        return ActionReply::fail(503, "not_in_game");
                    }
                    // Our own GWCA silently no-ops LoadSkillTemplate when hooks are disabled (returns
                    // true without applying). In hookless/GWToolbox mode delegate the already
                    // validated template to GWToolbox's loaded gwca.dll, whose export enqueues on the
                    // game thread. Own-hooks mode keeps the direct own-DLL call.
                    let foreign_lookup = if self.hooks_disabled {
                        Some(resolve_foreign_template_exports())
                    } else {
                        None
                    };
                    let (has_struct, has_code) = foreign_lookup
                        .as_ref()
                        .map(foreign_template_lookup_flags)
                        .unwrap_or((false, false));
                    match select_template_load_route(self.hooks_disabled, has_struct, has_code) {
                        TemplateLoadRoute::Own => {
                            if (self.api.load_skill_template)(agent_id, &template) {
                                ActionReply::ok()
                            } else {
                                ActionReply::fail(503, "failed")
                            }
                        }
                        TemplateLoadRoute::ForeignStruct => {
                            let exports = match foreign_lookup {
                                Some(ForeignTemplateLookup::Ready(e)) => e,
                                _ => return ActionReply::fail(503, "unsupported"),
                            };
                            let Some(load) = exports.struct_load else {
                                return ActionReply::fail(503, "unsupported");
                            };
                            let loaded = load(agent_id, &mut template);
                            if loaded {
                                crate::log_info("apply_build: delegated to GWToolbox gwca.dll (LoadSkillTemplate struct export)");
                                ActionReply::ok()
                            } else {
                                crate::log_warn("apply_build: GWToolbox gwca.dll LoadSkillTemplate returned false");
                                ActionReply::fail(503, "failed")
                            }
                        }
                        TemplateLoadRoute::ForeignCode => {
                            let exports = match foreign_lookup {
                                Some(ForeignTemplateLookup::Ready(e)) => e,
                                _ => return ActionReply::fail(503, "unsupported"),
                            };
                            let Some(load) = exports.code_load else {
                                return ActionReply::fail(503, "unsupported");
                            };
                            let loaded = load(agent_id, c_code.as_ptr());
                            if loaded {
                                crate::log_info("apply_build: delegated to GWToolbox gwca.dll (LoadSkillTemplate code export)");
                                ActionReply::ok()
                            } else {
                                crate::log_warn("apply_build: GWToolbox gwca.dll LoadSkillTemplate code export returned false");
                                ActionReply::fail(503, "failed")
                            }
                        }
                        TemplateLoadRoute::Unsupported => {
                            match foreign_lookup {
                                Some(ForeignTemplateLookup::ModuleMissing) => crate::log_warn(
                                    "apply_build: GWCA hooks are disabled and foreign gwca.dll (GWToolbox) is not loaded; build not applied (unsupported)",
                                ),
                                Some(ForeignTemplateLookup::ExportsMissing) => crate::log_warn(
                                    "apply_build: foreign gwca.dll is loaded but exports no LoadSkillTemplate; build not applied (unsupported)",
                                ),
                                _ => crate::log_warn(
                                    "apply_build: no usable template loader in hookless mode; build not applied (unsupported)",
                                ),
                            }
                            ActionReply::fail(503, "unsupported")
                        }
                    }
                }
                ActionRequest::SetCharacter { .. } => {
                    // Character-select UI automation is not implemented in this wave (documented).
                    let _ = gc;
                    ActionReply::fail(503, "unsupported")
                }
                ActionRequest::SetPartyLoadout { entries } => {
                    let (Some(add_hero), Some(kick_all)) = (self.api.party_add_hero, self.api.party_kick_all_heroes) else {
                        return ActionReply::fail(503, "unsupported");
                    };
                    if inst_not_outpost(&self.api) {
                        crate::log_warn("set_party_loadout: rejected (not in outpost)");
                        return ActionReply::fail(409, "not_in_game");
                    }
                    // In hookless/GWToolbox mode template loads must go through the foreign
                    // gwca.dll struct export; check availability BEFORE mutating the party.
                    let need_templates = entries.iter().any(|e| !e.build.skills.is_empty());
                    let foreign_exports = if self.hooks_disabled && need_templates {
                        match resolve_foreign_template_exports() {
                            ForeignTemplateLookup::Ready(exports) if exports.struct_load.is_some() => Some(exports),
                            ForeignTemplateLookup::Ready(_) => {
                                crate::log_warn(
                                    "set_party_loadout: hooks disabled and foreign gwca.dll has no struct LoadSkillTemplate export; party templates unsupported",
                                );
                                return ActionReply::fail(503, "unsupported");
                            }
                            ForeignTemplateLookup::ModuleMissing => {
                                crate::log_warn(
                                    "set_party_loadout: hooks disabled and foreign gwca.dll (GWToolbox) is not loaded; party templates unsupported",
                                );
                                return ActionReply::fail(503, "unsupported");
                            }
                            ForeignTemplateLookup::ExportsMissing => {
                                crate::log_warn(
                                    "set_party_loadout: foreign gwca.dll loaded but exports no LoadSkillTemplate; party templates unsupported",
                                );
                                return ActionReply::fail(503, "unsupported");
                            }
                        }
                    } else {
                        None
                    };
                    let _ = kick_all();
                    for entry in entries.iter().filter(|e| e.hero_id > 0) {
                        let _ = add_hero(entry.hero_id as u32);
                    }
                    std::thread::sleep(Duration::from_millis(600));
                    let party_ptr = (self.api.party_get_party_info)(0);
                    let mut agent_by_hero: Vec<(u32, u32)> = Vec::new();
                    if plausible(party_ptr) {
                        if let Some((buffer, count)) = read_gw_array(party_ptr.add(0x24)) {
                            if !buffer.is_null() {
                                for i in 0..count.min(8) {
                                    let base = buffer.add(i * 24);
                                    agent_by_hero.push((ru32(base, 0x8), ru32(base, 0x0)));
                                }
                            }
                        }
                    }
                    let player_agent = self.player_agent_id();
                    let mut applied_any = false;
                    let mut failed = false;
                    let mut delegated_logged = false;
                    for entry in &entries {
                        let agent_id = if entry.hero_id == 0 {
                            player_agent
                        } else {
                            agent_by_hero
                                .iter()
                                .find(|(hero_id, _)| *hero_id == entry.hero_id as u32)
                                .map(|(_, agent)| *agent)
                                .unwrap_or(0)
                        };
                        if agent_id == 0 {
                            failed = true;
                            continue;
                        }
                        if !entry.build.skills.is_empty() {
                            let mut template = template_from_build(&entry.build);
                            let loaded = if self.hooks_disabled {
                                let exports = foreign_exports.expect("checked when hooks disabled");
                                let load = exports.struct_load.expect("checked struct export");
                                let ok = load(agent_id, &mut template);
                                if ok && !delegated_logged {
                                    crate::log_info(
                                        "set_party_loadout: delegated skill template loads to GWToolbox gwca.dll (struct export)",
                                    );
                                    delegated_logged = true;
                                }
                                ok
                            } else {
                                (self.api.load_skill_template)(agent_id, &template)
                            };
                            if loaded {
                                applied_any = true;
                            } else {
                                failed = true;
                                if self.hooks_disabled {
                                    crate::log_warn(
                                        "set_party_loadout: GWToolbox gwca.dll LoadSkillTemplate returned false",
                                    );
                                }
                            }
                        }
                        if entry.hero_id > 0 {
                            if let (Some(set_behavior), Some(behavior)) =
                                (self.api.party_set_hero_behavior, hero_behavior_id(&entry.hero_behavior))
                            {
                                let _ = set_behavior(agent_id, behavior);
                            }
                        }
                    }
                    if self.hooks_disabled {
                        // Hookless/GWToolbox: never report success when any foreign template load
                        // or agent resolution failed.
                        if failed {
                            ActionReply::fail(503, "failed")
                        } else {
                            if applied_any {
                                crate::log_info("set_party_loadout: build templates applied");
                            }
                            ActionReply::ok()
                        }
                    } else if applied_any || !failed {
                        // Own-hooks mode keeps its existing partial-success behaviour.
                        ActionReply::ok()
                    } else {
                        ActionReply::fail(503, "failed")
                    }
                }
            }
        }
    }
}

fn inst_not_outpost(api: &GwcaApi) -> bool {
    // Outpost = 0; Loading/Explorable are invalid for party/build edits.
    unsafe { (api.map_get_instance_type)() != 0 }
}

/// Lazy lookup of GWToolbox's loaded legacy `gwca.dll` template exports. Never LoadLibrary,
/// Initialize, EnableHooks or FreeLibrary on the foreign module; GetModuleHandleW only.
#[derive(Clone, Copy)]
struct ForeignTemplateExports {
    struct_load: Option<FnForeignLoadSkillTemplateStruct>,
    code_load: Option<FnForeignLoadSkillTemplateCode>,
}

enum ForeignTemplateLookup {
    Ready(ForeignTemplateExports),
    ModuleMissing,
    ExportsMissing,
}

fn find_loaded_foreign_gwca_module() -> *mut c_void {
    #[cfg(windows)]
    unsafe {
        let wide = win::wide_null(FOREIGN_GWCA_MODULE_NAME);
        win::GetModuleHandleW(wide.as_ptr())
    }
    #[cfg(not(windows))]
    {
        std::ptr::null_mut()
    }
}

fn resolve_foreign_template_exports() -> ForeignTemplateLookup {
    let module = find_loaded_foreign_gwca_module();
    if module.is_null() {
        return ForeignTemplateLookup::ModuleMissing;
    }
    let struct_load = unsafe {
        resolve_fn::<FnForeignLoadSkillTemplateStruct>(module, FOREIGN_LOAD_TEMPLATE_STRUCT_EXPORT)
    };
    let code_load = unsafe {
        resolve_fn::<FnForeignLoadSkillTemplateCode>(module, FOREIGN_LOAD_TEMPLATE_CODE_EXPORT)
    };
    if struct_load.is_none() && code_load.is_none() {
        ForeignTemplateLookup::ExportsMissing
    } else {
        ForeignTemplateLookup::Ready(ForeignTemplateExports { struct_load, code_load })
    }
}

fn foreign_template_lookup_flags(lookup: &ForeignTemplateLookup) -> (bool, bool) {
    match lookup {
        ForeignTemplateLookup::Ready(exports) => (exports.struct_load.is_some(), exports.code_load.is_some()),
        _ => (false, false),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TemplateLoadRoute {
    Own,
    ForeignStruct,
    ForeignCode,
    Unsupported,
}

/// Pure call-decision rule:
/// - own hooks active (`hooks_disabled == false`) -> always own `GW_SkillbarMgr_LoadSkillTemplate`;
/// - hookless + foreign struct export -> foreign struct overload (preferred);
/// - hookless + only foreign code export -> foreign code overload;
/// - hookless + no foreign export -> unsupported (never silently "succeed" through our no-op).
fn select_template_load_route(
    hooks_disabled: bool,
    has_foreign_struct: bool,
    has_foreign_code: bool,
) -> TemplateLoadRoute {
    if !hooks_disabled {
        TemplateLoadRoute::Own
    } else if has_foreign_struct {
        TemplateLoadRoute::ForeignStruct
    } else if has_foreign_code {
        TemplateLoadRoute::ForeignCode
    } else {
        TemplateLoadRoute::Unsupported
    }
}

/// One-time log guards for hookless GameContext adoption (success and pattern/write failure).
static GC_ADOPT_SUCCESS_LOG: std::sync::Once = std::sync::Once::new();
static GC_ADOPT_ERROR_LOG: std::sync::Once = std::sync::Once::new();

/// Parse the x86 `GW_GetGameContext` export thunk `A1 <imm32> C3`
/// (`mov eax, dword ptr [abs]; ret`) and return the absolute global address (`imm32`).
/// Requires at least 6 bytes, exact opcodes, and an address >= 0x10000 (null/mapped-null rejected).
fn parse_game_context_global_from_thunk(code: &[u8]) -> Option<usize> {
    if code.len() < 6 || code[0] != 0xA1 || code[5] != 0xC3 {
        return None;
    }
    let addr = u32::from_le_bytes([code[1], code[2], code[3], code[4]]) as usize;
    if addr >= 0x10000 {
        Some(addr)
    } else {
        None
    }
}

/// Safely read the first 6 bytes of our own exported `GW_GetGameContext` thunk (via
/// `ReadProcessMemory` on Windows) and parse its runtime-relocated GameContext global address.
fn read_game_context_global_from_export(export_addr: usize) -> Option<usize> {
    if export_addr < 0x10000 {
        return None;
    }
    let code = safe_read_bytes(export_addr, 6)?;
    parse_game_context_global_from_thunk(&code)
}

fn template_from_build(build: &BuildEntry) -> SkillTemplateRaw {
    let mut template = SkillTemplateRaw::default();
    template.primary = build.primary;
    template.secondary = build.secondary;
    let count = build.attributes.len().min(12);
    template.attributes_count = count as u32;
    for (i, attr) in build.attributes.iter().take(12).enumerate() {
        template.attribute_ids[i] = attr.id;
        template.attribute_values[i] = attr.base_points;
    }
    for (i, skill) in build.skills.iter().take(8).enumerate() {
        template.skills[i] = *skill;
    }
    template
}

/// Read GWCA version string for logging without touching game structures.
#[allow(dead_code)]
pub fn gwca_version_from_abi(abi: u32) -> String {
    format!("{}.{}.{}", (abi >> 24) & 0xff, (abi >> 16) & 0xff, (abi >> 8) & 0xff)
}



#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abi_version_format_matches_gwca_4_13_1() {
        assert_eq!(gwca_version_from_abi(0x040D_0100), "4.13.1");
    }

    #[test]
    fn enums_and_helpers_map_names() {
        assert_eq!(campaign_name(1), "Prophecies");
        assert_eq!(campaign_name(99), "Unknown");
        assert_eq!(instance_type_name(1), "Explorable");
        assert_eq!(instance_type_name(7), "Undefined");
        assert_eq!(language_name(3), "German");
        assert_eq!(server_region_name(-2), "International");
        assert_eq!(server_region_name(99), "Unknown");
        assert_eq!(region_name(0), "Kryta");
        assert_eq!(region_name(200), "Unknown");
        assert_eq!(hero_behavior_name(0), "Fight");
        assert_eq!(hero_behavior_id("guard"), Some(1));
        assert_eq!(hero_behavior_id("avoidcombat"), Some(2));
        assert_eq!(hero_behavior_id("bogus"), None);
        assert_eq!(class_from_allegiance(3), "enemy");
        assert_eq!(class_from_allegiance(6), "npc");
        assert_eq!(class_from_allegiance(9), "unknown");
        assert_eq!(bag_type_name(0), "None");
        assert_eq!(bag_type_name(1), "Inventory");
        assert_eq!(bag_type_name(2), "Equipped");
        assert_eq!(bag_type_name(3), "NotCollected");
        assert_eq!(bag_type_name(4), "Storage");
        assert_eq!(bag_type_name(5), "MaterialStorage");
        assert_eq!(bag_type_name(6), "Unknown");
        assert_eq!(bag_type_name(21), "Unknown");
    }

    #[test]
    fn abi_export_is_required_and_checked() {
        assert_eq!(
            ensure_abi_version(None).unwrap_err(),
            "refbridge_gwca.dll does not export GW_GetAbiVersion"
        );
        unsafe extern "C" fn fake_abi_ok() -> u32 {
            EXPECTED_ABI
        }
        unsafe extern "C" fn fake_abi_bad() -> u32 {
            0x040C_0100
        }
        assert_eq!(ensure_abi_version(Some(fake_abi_ok)).unwrap(), EXPECTED_ABI);
        let err = ensure_abi_version(Some(fake_abi_bad)).unwrap_err();
        assert!(err.contains("unexpected GWCA ABI 0x040C0100"), "{}", err);
    }

    #[test]
    fn friend_name_fields_are_bounded_twenty_byte_narrow_strings() {
        assert_eq!(FRIEND_CHARNAME_OFFSET - FRIEND_ALIAS_OFFSET, FRIEND_NAME_FIELD_BYTES);
        assert_eq!(FRIEND_NEXT_FIELD_OFFSET - FRIEND_CHARNAME_OFFSET, FRIEND_NAME_FIELD_BYTES);
        assert_eq!(decode_bounded_name(b"Hero\0trailing"), "Hero");
        assert_eq!(decode_bounded_name(&[b'A'; FRIEND_NAME_FIELD_BYTES]), "AAAAAAAAAAAAAAAAAAAA");
        // Reading a full 20-byte field without NUL must not spill into the following 20 bytes.
        let mut record = [0u8; 40];
        record[..20].fill(b'A');
        record[20..].fill(b'B');
        let alias = unsafe { rname(record.as_ptr(), 0, FRIEND_NAME_FIELD_BYTES) };
        let next = unsafe { rname(record.as_ptr(), 20, FRIEND_NAME_FIELD_BYTES) };
        assert_eq!(alias.len(), 20);
        assert!(alias.bytes().all(|b| b == b'A'));
        assert_eq!(next.len(), 20);
        assert!(next.bytes().all(|b| b == b'B'));
    }

    fn seeded_dynamic_state() -> BridgeState {
        let mut s = BridgeState::new(4242, "1.0.0", Some("4.13.1".into()));
        s.set_ok(&["state", "login", "entities", "events"]);
        s.login = Some(Login { email: "hero@example.com".into(), character_name: "Hero".into() });
        s.current_character = Some(Character {
            uuid: "u".into(),
            name: "Hero".into(),
            primary: 1,
            secondary: 3,
            campaign: serde_json::json!("Prophecies"),
            map_id: 140,
            level: 20,
            pvp: false,
        });
        s.characters = s.current_character.clone().into_iter().collect();
        s.player_state = Some(PlayerState { level: 20, current_hp: 480.0, max_hp: 600, ..Default::default() });
        s.info = Some(PlayerInfo { character_name: "Hero".into(), ..Default::default() });
        s.instance = Some(InstanceInfo { map_id: 140, ..Default::default() });
        s.title = Some(TitleInfo { id: 1, ..Default::default() });
        s.build_context = Some(BuildContext { primary_profession_id: 1, ..Default::default() });
        s.build = Some(BuildEntry { primary: 1, ..Default::default() });
        s.quest_log = Some(QuestLog::default());
        s.party = Some(PartyLoadout::default());
        s.inventory = Some(InventoryInfo::default());
        s.social = Some(Social { guild: None, members: vec![], friends: vec![], updated_at: "x".into() });
        s.skillbar = Some(Skillbar { slots: vec![], updated_at: "x".into() });
        s.target_id = Some(3);
        s.raw_entities = vec![BridgeEntity {
            id: 3,
            entity_type: "enemy".into(),
            name: None,
            primary: None,
            secondary: None,
            level: None,
            hp: None,
            max_hp: None,
            x: 1.0,
            y: 1.0,
            distance: 2.0,
            alive: true,
            effects: vec![],
        }];
        s.entities_updated_at = Some("x".into());
        s.metrics_updated_at = Some("x".into());
        s.push_event_pairs("other", &[]);
        s.push_chat("local", "A", "msg");
        s
    }

    #[test]
    fn presence_transition_in_game_character_select_in_game() {
        let mut state = seeded_dynamic_state();
        apply_collector_presence(&mut state, CollectorPresence::InGame);
        assert!(state.player_state.is_some());
        assert!(state.login.is_some());

        // Character select / logout: every per-character in-game field is cleared, but
        // account-wide login + roster/character-select remain available.
        apply_collector_presence(&mut state, CollectorPresence::OutOfGame);
        assert!(state.player_state.is_none());
        assert!(state.skillbar.is_none());
        assert!(state.info.is_none());
        assert!(state.instance.is_none());
        assert!(state.title.is_none());
        assert!(state.build_context.is_none());
        assert!(state.build.is_none());
        assert!(state.quest_log.is_none());
        assert!(state.party.is_none());
        assert!(state.inventory.is_none());
        assert!(state.social.is_none());
        assert!(state.target_id.is_none());
        assert!(state.raw_entities.is_empty());
        assert!(state.entities_updated_at.is_none());
        let login = state.login.as_ref().expect("account login preserved at character select");
        assert_eq!(login.email, "hero@example.com");
        assert_eq!(login.character_name, "Hero");
        assert_eq!(state.current_character.as_ref().map(|c| c.name.as_str()), Some("Hero"));
        assert_eq!(state.characters.len(), 1);
        assert!(state.ok);
        assert!(state.has_capability("state"));
        assert_eq!(state.events.len(), 1);
        assert_eq!(state.chat.len(), 1);
        let entities = state.entities_response();
        assert_eq!(entities.target_id, None);
        assert_eq!(entities.total_count, 0);
        assert!(entities.entities.is_empty());

        // Re-entering the game repopulates fresh per-character data; account data stays intact.
        apply_collector_presence(&mut state, CollectorPresence::InGame);
        state.player_state = Some(PlayerState { level: 21, ..Default::default() });
        state.skillbar = Some(Skillbar { slots: vec![], updated_at: "y".into() });
        assert_eq!(state.player_state.as_ref().unwrap().level, 21);
        assert!(state.skillbar.is_some());
        assert_eq!(state.characters.len(), 1);
        assert_eq!(state.login.as_ref().map(|l| l.character_name.as_str()), Some("Hero"));
        assert_eq!(state.events.len(), 1);

        // A health/startup error clears account-wide data as well.
        state.set_error("gwca failed");
        assert!(state.login.is_none());
        assert!(state.current_character.is_none());
        assert!(state.characters.is_empty());
        assert!(!state.ok);
    }

    #[test]
    fn event_baselines_reset_prevents_false_events_after_out_of_game() {
        let mut baselines = EventBaselines {
            map_id: Some(140),
            instance_type: Some(1),
            target_id: Some(Some(3)),
            level: Some(20),
            alive: Some(true),
            skill: Some(5),
        };
        baselines.reset();
        assert!(baselines.map_id.is_none());
        assert!(baselines.instance_type.is_none());
        assert!(baselines.target_id.is_none());
        assert!(baselines.level.is_none());
        assert!(baselines.alive.is_none());
        assert!(baselines.skill.is_none());
    }

    #[test]
    fn chat_channel_mapping_matches_spec() {
        assert_eq!(map_chat_channel(0), "alliance");
        assert_eq!(map_chat_channel(1), "team");
        assert_eq!(map_chat_channel(3), "all");
        assert_eq!(map_chat_channel(10), "all");
        assert_eq!(map_chat_channel(6), "emote");
        assert_eq!(map_chat_channel(9), "guild");
        assert_eq!(map_chat_channel(11), "team");
        assert_eq!(map_chat_channel(12), "trade");
        assert_eq!(map_chat_channel(14), "whisper");
        assert_eq!(map_chat_channel(5), "system");
        assert_eq!(map_chat_channel(7), "system");
        assert_eq!(map_chat_channel(13), "system");
        assert_eq!(map_chat_channel(4), "other");
        assert_eq!(map_chat_channel(99), "other");
    }

    #[test]
    fn filetime_conversion_to_unix_ms() {
        let unix_ms = 1_798_113_600_000u64;
        let filetime = (unix_ms + FILETIME_UNIX_EPOCH_DIFF_100NS / 10_000) * 10_000;
        assert_eq!(filetime, 134_425_872_000_000_000);
        assert_eq!(filetime_to_unix_ms(filetime), unix_ms);
        assert_eq!(filetime_to_unix_ms(0), 0);
        assert_eq!(filetime_to_unix_ms(116_444_736_000_000_000), 0);
        assert_eq!(filetime_to_unix_ms(116_444_736_000_000_000 + 12_345 * 10_000), 12_345);
    }

    #[test]
    fn chat_text_sanitizing_and_sender_splitting() {
        assert_eq!(
            sanitize_chat_text("  Hello\u{0007}\n  World\t!  "),
            "Hello World !"
        );
        assert_eq!(split_chat_sender("Alice: hello there"), ("Alice".into(), "hello there".into()));
        assert_eq!(
            split_chat_sender("Alice: hello: world"),
            ("Alice".into(), "hello: world".into())
        );
        assert_eq!(
            split_chat_sender("[Guild] Alice: hi"),
            (String::new(), "[Guild] Alice: hi".into())
        );
        assert_eq!(split_chat_sender("<Whisper> Bob: yo"), (String::new(), "<Whisper> Bob: yo".into()));
        assert_eq!(split_chat_sender("No colon here"), (String::new(), "No colon here".into()));
        assert_eq!(split_chat_sender("Bob:"), (String::new(), "Bob:".into()));
        let long_sender = format!("{}: hi", "A".repeat(41));
        assert_eq!(split_chat_sender(&long_sender), (String::new(), long_sender));
        let very_long = format!("A: {}", "x".repeat(600));
        let (sender, message) = split_chat_sender(&very_long);
        assert_eq!(sender, "A");
        assert_eq!(message.chars().count(), CHAT_MESSAGE_TEXT_CAP);
    }

    #[test]
    fn chat_ring_diff_dedupes_by_slot_and_feeds_monotonic_seq() {
        let cand = |slot: u32, channel_code: u32, timestamp_ms: u64, text: &str| ChatCandidate {
            slot,
            channel_code,
            timestamp_ms,
            text: text.to_string(),
        };
        let mut tracker = ChatRingTracker::default();
        let first = tracker.diff(vec![
            cand(5, 9, 2000, "B: second"),
            cand(1, 12, 1000, "A: first"),
            cand(1, 12, 1000, "A: first"),
        ]);
        assert_eq!(first.iter().map(|c| c.slot).collect::<Vec<_>>(), vec![1, 5]);
        // Same slot/timestamp/text hash is not re-emitted.
        let repeat = tracker.diff(vec![cand(5, 9, 2000, "B: second"), cand(1, 12, 1000, "A: first")]);
        assert!(repeat.is_empty());
        // New slot or changed text/timestamp in the same slot is emitted.
        let changed = tracker.diff(vec![
            cand(1, 12, 1000, "A: edited"),
            cand(1, 9, 1001, "A: edited again"),
            cand(2, 11, 3000, "C: third"),
        ]);
        // Within one poll, the last state per slot is used (slot 1 changed twice -> both diff
        // entries would be emitted; here the tracker sees sequential entries). Chronological sort.
        assert_eq!(changed.len(), 3);
        assert_eq!(changed.last().unwrap().slot, 2);

        let mut state = BridgeState::new(4242, "1.0.0", Some("4.13.1".into()));
        let mut seq = Vec::new();
        for entry in tracker.diff(vec![
            cand(1, 12, 4000, "Alice: hello"),
            cand(2, 9, 5000, "Bob: world"),
        ]) {
            let (sender, message) = split_chat_sender(&entry.text);
            let msg = state.push_chat_at(
                map_chat_channel(entry.channel_code),
                &sender,
                &message,
                entry.timestamp_ms,
            );
            seq.push(msg.seq);
        }
        assert_eq!(seq, vec![1, 2]);
        let response = state.chat_query(Some(1), Some(100));
        assert_eq!(response.latest_seq, 2);
        assert_eq!(response.messages.len(), 1);
        assert_eq!(response.messages[0].channel, "guild");
        assert_eq!(response.messages[0].sender, "Bob");
        assert_eq!(response.messages[0].message, "world");
        assert_eq!(response.messages[0].timestamp_ms, 5000);
        // 300-message ring cap with monotonic seq.
        for i in 0..305u64 {
            state.push_chat_at("all", "", &format!("m{}", i), i);
        }
        assert_eq!(state.chat.len(), 300);
        assert_eq!(state.chat.back().unwrap().seq, 307);
        assert_eq!(state.chat.front().unwrap().seq, 8);
    }

    #[test]
    fn gw_name_sanitizing_strips_markers_and_caps() {
        assert_eq!(
            sanitize_gw_name("\u{0002}\u{0107}Sword\u{0108} of \u{0001}Fire\u{0003}", 80),
            "Sword of Fire"
        );
        assert_eq!(sanitize_gw_name("  Hero   Name  ", 64), "Hero Name");
        // C1 controls, bidi overrides, zero-width/format chars are dropped like in chat.
        assert_eq!(
            sanitize_gw_name("Hero\u{0085}\u{202E}\u{200F}\u{2066}Name", 64),
            "HeroName"
        );
        assert_eq!(
            sanitize_gw_name("Sword\u{202E} of \u{200F}Fire\u{0085}\u{2066}\u{200B}\u{FEFF}", 80),
            "Sword of Fire"
        );
        assert_eq!(sanitize_gw_name("\u{0080}\u{009F}\u{202A}\u{202B}\u{202C}\u{202D}\u{2060}\u{206F}", 64), "");
        assert_eq!(
            sanitize_chat_text("Hi\u{202E}\u{0085}\u{200F}\u{2066}\u{200B}\u{FEFF}!"),
            "Hi!"
        );
        // Cap applies after filtering (dropped format chars do not consume the budget).
        let noisy = format!("{}\u{202E}{}", "a".repeat(9), "b".repeat(9));
        assert_eq!(sanitize_gw_name(&noisy, 10), format!("{}{}", "a".repeat(9), "b"));
        assert_eq!(sanitize_gw_name("Ärger im Wald", 64), "Ärger im Wald");
        assert_eq!(sanitize_gw_name("\u{0001}\u{0102}\u{A40}", 80), "");
        let long = "x".repeat(120);
        assert_eq!(sanitize_gw_name(&long, 80).chars().count(), 80);
    }

    #[test]
    fn encoded_glyph_fallback_cleaner_strips_runs_and_markers() {
        // Pure encoded item glyphs -> nothing readable remains (item name omitted).
        assert_eq!(strip_encoded_glyph_runs(&[0x8102, 0x3E67]), "");
        // Live chat example: encoded run + U+010x markers + plain text.
        let mut chat_units = vec![0x8102u16, 0x223B, 0x010A, 0x0B60, 0x0107];
        chat_units.extend("God Lord Of Dervish".encode_utf16());
        chat_units.push(0x0108);
        assert_eq!(strip_encoded_glyph_runs(&chat_units), "God Lord Of Dervish");
        // Normal German text (no encoded start marker) is preserved.
        let german: Vec<u16> = "Müller".encode_utf16().collect();
        assert_eq!(strip_encoded_glyph_runs(&german), "Müller");
        // Plain text after an encoded run without explicit wrapper resumes at ASCII.
        let mut mixed = vec![0x8102u16, 0x3E67, 0x010A];
        mixed.extend("Hero".encode_utf16());
        mixed.push(0x0108);
        assert_eq!(strip_encoded_glyph_runs(&mixed), "Hero");
        // Chat/name sanitizers strip leftover 0x010x format tags and keep readable text.
        assert_eq!(sanitize_chat_text("\u{0107}Hello\u{0108} World\u{010A}"), "Hello World");
        assert_eq!(sanitize_gw_name("\u{0107}Sword of Fire\u{0108}", 80), "Sword of Fire");
        assert_eq!(
            sanitize_gw_name(&strip_encoded_glyph_runs(&[0x8102u16, 0x3E67]), 80),
            ""
        );
        assert_eq!(
            sanitize_chat_text(&strip_encoded_glyph_runs(&chat_units)),
            "God Lord Of Dervish"
        );
    }

    #[test]
    fn effect_remaining_mapping_rejects_wrapped_and_invalid_values() {
        // Genuine 0 with a valid positive duration = expired effect (valid).
        assert_eq!(map_effect_remaining_ms(true, Some(0), Some(10.0)), Some(0));
        assert_eq!(map_effect_remaining_ms(true, Some(1234), Some(10.0)), Some(1234));
        assert_eq!(map_effect_remaining_ms(true, Some(10_000), Some(10.0)), Some(10_000));
        // Values above ceil(duration * 1000) or wrapped u32::MAX are invalid.
        assert_eq!(map_effect_remaining_ms(true, Some(10_001), Some(10.0)), None);
        assert_eq!(map_effect_remaining_ms(true, Some(u32::MAX), Some(10.0)), None);
        assert_eq!(map_effect_remaining_ms(true, Some(49_000), Some(0.5)), None);
        // Fractional duration rounds up via ceil: 0.0005s => 1ms budget.
        assert_eq!(map_effect_remaining_ms(true, Some(1), Some(0.0005)), Some(1));
        assert_eq!(map_effect_remaining_ms(true, Some(2), Some(0.0005)), None);
        // 24 h sanity cap independent of duration.
        assert_eq!(map_effect_remaining_ms(true, Some(86_400_000), Some(100_000.0)), Some(86_400_000));
        assert_eq!(map_effect_remaining_ms(true, Some(86_400_001), Some(100_000.0)), None);
        assert_eq!(map_effect_remaining_ms(true, Some(100), Some(1.0e9)), Some(100));
        // Zero, negative, NaN/infinite or missing duration => None (export must be skipped).
        assert_eq!(map_effect_remaining_ms(true, Some(100), Some(0.0)), None);
        assert_eq!(map_effect_remaining_ms(true, Some(100), Some(-1.0)), None);
        assert_eq!(map_effect_remaining_ms(true, Some(100), Some(f32::NAN)), None);
        assert_eq!(map_effect_remaining_ms(true, Some(100), Some(f32::INFINITY)), None);
        assert_eq!(map_effect_remaining_ms(true, Some(100), None), None);
        assert_eq!(map_effect_remaining_ms(true, None, Some(10.0)), None);
        // Missing export and missing raw value.
        assert_eq!(map_effect_remaining_ms(false, Some(1234), Some(10.0)), None);
        assert_eq!(map_effect_remaining_ms(false, None, Some(10.0)), None);

        // Effect::duration f32 decode at +0x10.
        let mut effect = vec![0u8; 24];
        effect[0x10..0x14].copy_from_slice(&12.5f32.to_le_bytes());
        assert_eq!(le_f32(&effect, 0x10), Some(12.5));
        assert_eq!(le_f32(&effect[..0x10], 0x10), None);
    }

    #[test]
    fn agent_header_parser_reads_all_offsets_little_endian() {
        let mut buf = vec![0u8; AGENT_HEADER_BYTES];
        let put_u8 = |buf: &mut Vec<u8>, off: usize, v: u8| buf[off] = v;
        let put_u16 = |buf: &mut Vec<u8>, off: usize, v: u16| {
            buf[off..off + 2].copy_from_slice(&v.to_le_bytes())
        };
        let put_u32 = |buf: &mut Vec<u8>, off: usize, v: u32| {
            buf[off..off + 4].copy_from_slice(&v.to_le_bytes())
        };
        let put_f32 = |buf: &mut Vec<u8>, off: usize, v: f32| {
            buf[off..off + 4].copy_from_slice(&v.to_le_bytes())
        };
        put_u32(&mut buf, 0x2C, 0x1122_3344);
        put_f32(&mut buf, 0x74, 1234.5);
        put_f32(&mut buf, 0x78, -678.25);
        put_u32(&mut buf, 0x9C, 0xDB);
        put_u16(&mut buf, 0xF6, 0x3000);
        put_u8(&mut buf, 0x10E, 3);
        put_u8(&mut buf, 0x10F, 5);
        put_u8(&mut buf, 0x110, 20);
        put_f32(&mut buf, 0x134, 0.75);
        put_u32(&mut buf, 0x138, 0x0001_2345);
        put_u32(&mut buf, 0x15C, 0x0040_0008);
        put_u32(&mut buf, 0x184, 0x0102_0304);
        put_u8(&mut buf, 0x1B5, 3);

        let header = parse_agent_header(&buf).expect("full header parses");
        assert_eq!(header.id, 0x1122_3344);
        assert_eq!(header.agent_type, 0xDB);
        assert_eq!(header.x, 1234.5);
        assert_eq!(header.y, -678.25);
        let living = header.living.expect("living fields parsed from full block");
        assert_eq!(living.model_type, 0x3000);
        assert_eq!(living.primary, 3);
        assert_eq!(living.secondary, 5);
        assert_eq!(living.level, 20);
        assert_eq!(living.hp_pct, 0.75);
        assert_eq!(living.max_hp, 0x0001_2345);
        assert_eq!(living.type_map, 0x0040_0008);
        assert_eq!(living.login_number, 0x0102_0304);
        assert_eq!(living.allegiance, 3);

        // Garbage byte patterns above the highest used offset must not affect parsing.
        for b in &mut buf[0x1B6..] {
            *b = 0xEE;
        }
        let again = parse_agent_header(&buf).unwrap();
        assert_eq!(again, header);

        // Core-only buffer (e.g. short item/gadget header): core fields parse, living is None.
        let short = parse_agent_header(&buf[..AGENT_CORE_BYTES]).unwrap();
        assert_eq!(short.id, 0x1122_3344);
        assert_eq!(short.agent_type, 0xDB);
        assert_eq!(short.x, 1234.5);
        assert_eq!(short.y, -678.25);
        assert!(short.living.is_none());

        // Too short for the core fields -> None (never panics, never guesses).
        assert!(parse_agent_header(&[]).is_none());
        assert!(parse_agent_header(&buf[..AGENT_CORE_BYTES - 1]).is_none());
        assert!(parse_agent_header(&buf[..AGENT_HEADER_BYTES - 1]).unwrap().living.is_none());
        assert!(parse_agent_header(&buf[..0x9C]).is_none());

        // Non-finite position / id zero are reported verbatim (caller filters them).
        let mut edge = vec![0u8; AGENT_HEADER_BYTES];
        put_f32(&mut edge, 0x74, f32::NAN);
        put_f32(&mut edge, 0x78, f32::INFINITY);
        let parsed = parse_agent_header(&edge).unwrap();
        assert_eq!(parsed.id, 0);
        assert!(!parsed.x.is_finite());
        assert!(!parsed.y.is_finite());
    }

    #[test]
    fn chat_slot_text_cache_reuses_only_identical_keys_and_invalidates() {
        let mut cache = ChatSlotTextCache::default();
        let key = ChatSlotKey { ptr: 0x2000_0010, channel_code: 9, filetime: 134_425_872_000_000_000 };
        assert_eq!(cache.get(7, key), None);
        cache.insert(7, key, "Alice: hello".to_string());
        assert_eq!(cache.get(7, key), Some("Alice: hello"));
        // Same key in another slot is a miss.
        assert_eq!(cache.get(8, key), None);
        // Any key component change (pointer, channel, timestamp) is a miss -> text is re-read.
        assert_eq!(cache.get(7, ChatSlotKey { ptr: 0x2000_0020, ..key }), None);
        assert_eq!(cache.get(7, ChatSlotKey { channel_code: 3, ..key }), None);
        assert_eq!(cache.get(7, ChatSlotKey { filetime: key.filetime + 10_000, ..key }), None);
        // Updated header replaces the cached text.
        let changed = ChatSlotKey { channel_code: 3, ..key };
        cache.insert(7, changed, "Alice: edited".to_string());
        assert_eq!(cache.get(7, changed), Some("Alice: edited"));
        assert_eq!(cache.get(7, key), None);
        // Empty cleaned text is cached as empty so unchanged encoded-only messages are skipped
        // without re-reading the wide text.
        let encoded = ChatSlotKey { ptr: 0x2000_0030, ..key };
        cache.insert(7, encoded, String::new());
        assert_eq!(cache.get(7, encoded), Some(""));
        // Null slot pointer -> invalidate clears the entry; a later identical key re-reads.
        cache.invalidate(7);
        assert_eq!(cache.get(7, encoded), None);
        cache.invalidate(7); // idempotent
        // Many slots stay independent and bounded by the ring size.
        for slot in 0..CHAT_LOG_LENGTH as u32 {
            cache.insert(slot, ChatSlotKey { ptr: 0x10000 + slot * 4, ..key }, format!("m{}", slot));
        }
        assert_eq!(cache.slots.len(), CHAT_LOG_LENGTH);
        assert_eq!(cache.get(511, ChatSlotKey { ptr: 0x10000 + 511 * 4, ..key }), Some("m511"));
    }

    #[cfg(windows)]
    #[test]
    fn safe_memory_readers_handle_local_and_invalid_addresses() {
        let data = [1u8, 2, 3, 4, 5, 6, 7, 8];
        assert_eq!(safe_read_bytes(data.as_ptr() as usize, 8).unwrap(), data);
        assert!(safe_read_bytes(4, 8).is_none());
        let wide: Vec<u16> = "Test Name\u{0}".encode_utf16().collect();
        assert_eq!(safe_wide_string(wide.as_ptr() as usize, 64).unwrap(), "Test Name");
        let empty: Vec<u16> = vec![0u16];
        assert_eq!(safe_wide_string(empty.as_ptr() as usize, 64).unwrap(), "");
        let long: Vec<u16> = "abcdefghij".repeat(10).encode_utf16().chain(std::iter::once(0)).collect();
        assert_eq!(safe_wide_string(long.as_ptr() as usize, 64).unwrap().chars().count(), 64);
    }

    #[test]
    fn foreign_gwca_template_exports_and_route_selection() {
        assert_eq!(std::mem::size_of::<SkillTemplateRaw>(), 140);
        assert_eq!(FOREIGN_GWCA_MODULE_NAME, "gwca.dll");
        assert_eq!(
            FOREIGN_LOAD_TEMPLATE_STRUCT_EXPORT,
            b"?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIAAUSkillTemplate@12@@Z\0"
        );
        assert_eq!(
            FOREIGN_LOAD_TEMPLATE_CODE_EXPORT,
            b"?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIPBD@Z\0"
        );
        // Own hooks active -> own DLL call regardless of foreign availability.
        assert_eq!(select_template_load_route(false, false, false), TemplateLoadRoute::Own);
        assert_eq!(select_template_load_route(false, true, true), TemplateLoadRoute::Own);
        // Hookless -> preferred foreign struct export, then code fallback, else unsupported.
        assert_eq!(select_template_load_route(true, true, true), TemplateLoadRoute::ForeignStruct);
        assert_eq!(select_template_load_route(true, true, false), TemplateLoadRoute::ForeignStruct);
        assert_eq!(select_template_load_route(true, false, true), TemplateLoadRoute::ForeignCode);
        assert_eq!(select_template_load_route(true, false, false), TemplateLoadRoute::Unsupported);
        // Missing module/export lookups expose no callable loader.
        assert_eq!(
            foreign_template_lookup_flags(&ForeignTemplateLookup::ModuleMissing),
            (false, false)
        );
        assert_eq!(
            foreign_template_lookup_flags(&ForeignTemplateLookup::ExportsMissing),
            (false, false)
        );
        assert_eq!(
            FOREIGN_GET_GAME_CONTEXT_EXPORT,
            b"?GetGameContext@GW@@YAPAUGameContext@1@XZ\0"
        );
        let export_name = std::str::from_utf8(FOREIGN_GET_GAME_CONTEXT_EXPORT).unwrap();
        assert!(export_name.contains("PAUGameContext"));
        assert!(!export_name.contains("PAUPreGameContext"));
    }

    #[test]
    fn game_context_thunk_parser_accepts_only_exact_mov_eax_abs_ret_pattern() {
        assert_eq!(
            parse_game_context_global_from_thunk(&[0xA1, 0x34, 0x14, 0x09, 0x69, 0xC3]),
            Some(0x6909_1434)
        );
        assert_eq!(
            parse_game_context_global_from_thunk(&[0xA1, 0x00, 0x00, 0x01, 0x00, 0xC3]),
            Some(0x0001_0000)
        );
        // Too short.
        assert_eq!(parse_game_context_global_from_thunk(&[]), None);
        assert_eq!(parse_game_context_global_from_thunk(&[0xA1, 0x34, 0x14, 0x09, 0x69]), None);
        // Wrong opcode / ret byte.
        assert_eq!(parse_game_context_global_from_thunk(&[0xB8, 0x34, 0x14, 0x09, 0x69, 0xC3]), None);
        assert_eq!(parse_game_context_global_from_thunk(&[0xA1, 0x34, 0x14, 0x09, 0x69, 0xC2]), None);
        assert_eq!(parse_game_context_global_from_thunk(&[0xA1, 0x34, 0x14, 0x09, 0x69, 0xC3, 0x90]), Some(0x6909_1434));
        // Null / mapped-null-like addresses rejected; first valid address and high addresses accepted.
        assert_eq!(parse_game_context_global_from_thunk(&[0xA1, 0x00, 0x00, 0x00, 0x00, 0xC3]), None);
        assert_eq!(parse_game_context_global_from_thunk(&[0xA1, 0xFF, 0xFF, 0x00, 0x00, 0xC3]), None);
        assert_eq!(
            parse_game_context_global_from_thunk(&[0xA1, 0xFF, 0xFF, 0xFF, 0x00, 0xC3]),
            Some(0x00FF_FFFF)
        );
        // Export thunk reader rejects low/invalid addresses without dereferencing.
        assert_eq!(read_game_context_global_from_export(0), None);
        assert_eq!(read_game_context_global_from_export(0xFFFF), None);
    }

    #[test]
    fn uuid_formatting_and_skill_template_defaults() {
        let raw = [0x1122_3344u32, 0x5566_7788, 0x99AA_BBCC, 0xDDEE_FF00];
        let uuid = format_uuid(&raw);
        assert_eq!(uuid.len(), 36);
        assert_eq!(uuid, "11223344-7788-5566-ccbb-aa9900ffeedd");
        assert_eq!(
            format_uuid(&[1, 2, 3, 4]),
            "00000001-0002-0000-0300-000004000000"
        );
        let template = template_from_build(&BuildEntry {
            primary: 1,
            secondary: 3,
            attributes: vec![AttributeEntry { id: 17, base_points: 10, total_points: 12 }],
            skills: vec![1, 2, 3, 4, 5, 6, 7, 8],
        });
        assert_eq!(template.primary, 1);
        assert_eq!(template.secondary, 3);
        assert_eq!(template.attributes_count, 1);
        assert_eq!(template.attribute_ids[0], 17);
        assert_eq!(template.attribute_values[0], 10);
        assert_eq!(template.skills, [1, 2, 3, 4, 5, 6, 7, 8]);
    }
}
