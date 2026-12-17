//! Core of the RenderHub agent: a background program of the user's session, never a service.
#[cfg(windows)]
pub mod autostart;
#[cfg(windows)]
pub mod background;
#[cfg(windows)]
pub mod credential;
pub mod data;
#[cfg(windows)]
pub mod executor;
#[cfg(windows)]
pub mod installer;
#[cfg(windows)]
pub mod link;
pub mod log;
#[cfg(all(windows, feature = "mock-provider"))]
mod mock;
pub mod provider;
pub mod store;
#[cfg(windows)]
mod system;
#[cfg(windows)]
mod win;
#[cfg(windows)]
pub mod workspace;
#[cfg(windows)]
pub use win::{hide_input, keep_standard_handles};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
