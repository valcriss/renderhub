//! A small rotating log. Never write a secret in it.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

const MAX_BYTES: u64 = 5 * 1024 * 1024;

#[cfg(windows)]
pub fn now() -> String {
    // SAFETY: GetSystemTime only fills the structure it is given.
    let time = unsafe {
        let mut time = std::mem::zeroed();
        windows_sys::Win32::System::SystemInformation::GetSystemTime(&mut time);
        time
    };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        time.wYear, time.wMonth, time.wDay, time.wHour, time.wMinute, time.wSecond
    )
}

#[cfg(not(windows))]
pub fn now() -> String {
    format!("{:?}", std::time::SystemTime::now())
}

/// A failure to log never stops the agent.
pub fn write(directory: &Path, message: &str) {
    let path = directory.join("agent.log");
    if fs::metadata(&path).is_ok_and(|file| file.len() > MAX_BYTES) {
        let _ = fs::rename(&path, directory.join("agent.log.1"));
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{} {message}", now());
    }
}
