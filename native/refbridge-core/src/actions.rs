//! Action dispatch abstraction: HTTP handlers call `ActionDispatcher::dispatch`; the injected
//! bridge forwards requests to the single GWCA worker thread with a reply timeout, the mock
//! handles them locally.

use crate::model::PartyMember;

#[derive(Debug, Clone)]
pub enum ActionRequest {
    ApplyBuild { code: String },
    SetCharacter { identifier: String },
    SetPartyLoadout { entries: Vec<PartyMember> },
}

#[derive(Debug, Clone)]
pub struct ActionReply {
    pub ok: bool,
    /// Error code string returned in `{ok:false,error}` (e.g. invalid_code/not_in_game/failed/not_found/conflict/unsupported).
    pub error: Option<String>,
    /// HTTP status to use for failures (default 400/409/503 depending on code).
    pub status: u16,
}

impl ActionReply {
    pub fn ok() -> Self {
        Self { ok: true, error: None, status: 200 }
    }

    pub fn fail(status: u16, code: &str) -> Self {
        Self { ok: false, error: Some(code.to_string()), status }
    }
}

pub trait ActionDispatcher: Send + Sync {
    fn dispatch(&self, request: ActionRequest) -> ActionReply;
}
