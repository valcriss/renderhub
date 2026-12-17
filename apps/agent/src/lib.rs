//! Core of the RenderHub agent: a background program of the user's session, never a service.
#[cfg(windows)]
pub mod autostart;
#[cfg(windows)]
pub mod background;
#[cfg(windows)]
pub mod credential;
pub mod data;
#[cfg(windows)]
pub mod link;
pub mod log;
pub mod store;
#[cfg(windows)]
mod system;
#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use win::{hide_input, keep_standard_handles};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
