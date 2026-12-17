//! Small helpers around the Windows API.
use std::ffi::OsStr;
use std::io;
use std::os::windows::ffi::OsStrExt;
use windows_sys::Win32::Foundation::{
    CloseHandle, HANDLE, HANDLE_FLAG_INHERIT, SetHandleInformation,
};
use windows_sys::Win32::System::Console::{
    ENABLE_ECHO_INPUT, GetConsoleMode, GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE,
    STD_OUTPUT_HANDLE, SetConsoleMode,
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

/// Restores the console when dropped.
pub struct HiddenInput(Option<(HANDLE, u32)>);

/// Stops the console from showing what is typed. Does nothing without a console.
pub fn hide_input() -> HiddenInput {
    let mut mode = 0;
    // SAFETY: both calls only fail on a handle that is not a console.
    unsafe {
        let input = GetStdHandle(STD_INPUT_HANDLE);
        if GetConsoleMode(input, &raw mut mode) == 0
            || SetConsoleMode(input, mode & !ENABLE_ECHO_INPUT) == 0
        {
            return HiddenInput(None);
        }
        HiddenInput(Some((input, mode)))
    }
}

impl Drop for HiddenInput {
    fn drop(&mut self) {
        if let Some((input, mode)) = self.0 {
            // SAFETY: the handle and the mode come from the same console.
            unsafe { SetConsoleMode(input, mode) };
        }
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

/// Processes that end together, also if the agent itself dies.
pub struct Group(HANDLE);

// SAFETY: the handle is only closed, once, by its owner.
unsafe impl Send for Group {}
// SAFETY: no method uses it through a shared reference.
unsafe impl Sync for Group {}

impl Group {
    /// Takes a started process: what it starts afterwards belongs to the group.
    pub fn holding(process: std::os::windows::io::RawHandle) -> io::Result<Self> {
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };
        // SAFETY: no attribute and no name.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let group = Self(handle);
        // SAFETY: the structure is plain data, zero meaning no limit.
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the structure and its size match the class.
        let ok = unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                u32::try_from(size_of_val(&limits)).unwrap_or(0),
            ) != 0
                && AssignProcessToJobObject(handle, process) != 0
        };
        if ok {
            Ok(group)
        } else {
            Err(io::Error::last_os_error())
        }
    }
}

impl Drop for Group {
    fn drop(&mut self) {
        // SAFETY: opened by `holding`.
        unsafe { CloseHandle(self.0) };
    }
}

/// Bytes this user can still write on the volume of `directory`.
pub fn free_space(directory: &std::path::Path) -> std::io::Result<u64> {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path = wide(&*directory.to_string_lossy());
    let mut free = 0;
    // SAFETY: the path is null terminated and only the first counter is asked.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &raw mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(free)
    }
}
