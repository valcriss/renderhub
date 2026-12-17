//! Small helpers around the Windows API.
use std::ffi::OsStr;
use std::io;
use std::os::windows::ffi::OsStrExt;
use windows_sys::Win32::Foundation::{
    CloseHandle, HANDLE, HANDLE_FLAG_INHERIT, SetHandleInformation,
};
use windows_sys::Win32::System::Console::{
    GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, EVENT_MODIFY_STATE, OpenEventW, SetEvent,
};

pub fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}

/// Windows hands every inheritable handle to a child. Without this, the background
/// process would keep the pipes of a script open, and the script would wait for it.
pub fn keep_standard_handles() {
    for which in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        // SAFETY: a missing or invalid handle only makes the call fail.
        unsafe { SetHandleInformation(GetStdHandle(which), HANDLE_FLAG_INHERIT, 0) };
    }
}

/// An event of the user's session, named after the data directory, that asks its agent to stop.
pub struct StopEvent(pub HANDLE);

fn event_name(directory: &std::path::Path) -> Vec<u16> {
    // FNV-1a: stable from one build to another, unlike the standard hasher.
    let path = directory.to_string_lossy().to_lowercase();
    let hash = path.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    });
    wide(format!("Local\\RenderHubAgent-{hash:016x}"))
}

impl StopEvent {
    pub fn create(directory: &std::path::Path) -> io::Result<Self> {
        let name = event_name(directory);
        // SAFETY: the name is a terminated string that outlives the call.
        let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, name.as_ptr()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle))
    }

    /// False when no agent listens.
    pub fn signal(directory: &std::path::Path) -> bool {
        let name = event_name(directory);
        // SAFETY: as above; the handle is closed by the drop of `event`.
        let handle = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
        if handle.is_null() {
            return false;
        }
        let event = Self(handle);
        // SAFETY: the handle is open.
        unsafe { SetEvent(event.0) != 0 }
    }
}

impl Drop for StopEvent {
    fn drop(&mut self) {
        // SAFETY: the handle is owned and closed once.
        unsafe { CloseHandle(self.0) };
    }
}
