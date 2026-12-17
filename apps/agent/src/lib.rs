//! Core of the RenderHub agent: a background program of the user's session, never a service.
#[cfg(windows)]
pub mod autostart;
#[cfg(windows)]
pub mod background;
pub mod data;
pub mod log;
pub mod store;
#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use win::keep_standard_handles;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
