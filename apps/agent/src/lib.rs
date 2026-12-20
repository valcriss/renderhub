//! Core of the RenderHub agent: a background program of the user's session, never a service.

// The test engine can never reach a released binary.
#[cfg(all(feature = "mock-provider", not(debug_assertions)))]
compile_error!("mock-provider is for tests: it cannot be built in release");

#[cfg(windows)]
pub mod autostart;
#[cfg(windows)]
pub mod background;
mod cache;
#[cfg(windows)]
mod comfy;
#[cfg(windows)]
pub mod credential;
pub mod data;
#[cfg(windows)]
pub mod executor;
mod ffmpeg;
#[cfg(windows)]
pub mod governor;
#[cfg(windows)]
pub mod installer;
#[cfg(windows)]
pub mod link;
pub mod log;
#[cfg(windows)]
mod meter;
#[cfg(all(windows, feature = "mock-provider"))]
mod mock;
pub mod provider;
mod render;
pub mod resources;
#[cfg(windows)]
mod speech;
pub mod store;
#[cfg(windows)]
mod system;
mod transcribe;
#[cfg(windows)]
pub mod update;
#[cfg(windows)]
mod win;
#[cfg(windows)]
pub mod workspace;
#[cfg(windows)]
pub use win::{hide_input, keep_standard_handles};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Shown beside the version, so that a test build is never taken for a normal one.
pub const BUILD_NOTE: &str = if cfg!(feature = "mock-provider") {
    " (test engine)"
} else {
    ""
};
