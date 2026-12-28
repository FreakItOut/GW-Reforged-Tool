//! ReforgedBridge protocol core (HTTP/1.1 + RFC6455 WebSocket, auth, discovery, rings, DTOs).
//!
//! Pure std + serde/serde_json; no async runtime. Shared by the injected GWCA bridge DLL, the mock
//! server and the unit tests. The data source is decoupled: callers update [`state::BridgeState`]
//! and provide an [`actions::ActionDispatcher`]; the server engine handles HTTP/WS/clients.

pub mod actions;
pub mod discovery;
pub mod http;
pub mod logging;
pub mod model;
pub mod port;
pub mod server;
pub mod state;
pub mod util;
pub mod ws;

pub const PROTOCOL_VERSION: u32 = 1;
pub const BRIDGE_VERSION: &str = "1.0.0";
pub const DEFAULT_RANGE: u32 = 1500;
pub const DEFAULT_MAX_ENTITIES: u32 = 200;
pub const MIN_RANGE: u32 = 200;
pub const MAX_RANGE: u32 = 5000;
pub const MIN_ENTITIES: u32 = 10;
pub const MAX_ENTITIES: u32 = 500;
pub const EVENT_RING_CAP: usize = 500;
pub const CHAT_RING_CAP: usize = 300;
pub use model::ALL_CAPABILITIES;
