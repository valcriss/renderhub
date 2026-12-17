//! What the agent says about its machine.
use serde_json::{Value, json};
use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

pub fn description() -> String {
    let key = crate::win::wide(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let name = crate::win::wide("CurrentBuildNumber");
    let mut buffer = [0_u16; 16];
    let mut size = u32::try_from(size_of_val(&buffer)).unwrap_or(0);
    // SAFETY: `size` is the capacity of `buffer` in bytes.
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &raw mut size,
        )
    };
    let build = String::from_utf16_lossy(&buffer)
        .trim_end_matches('\0')
        .to_owned();
    if status == 0 && build.chars().all(|c| c.is_ascii_digit()) {
        format!("Windows build {build} x64")
    } else {
        "Windows x64".to_owned()
    }
}

/// Ready only with an engine: without one the agent takes no job.
pub fn inventory(operations: &[String]) -> Value {
    // SAFETY: the structure announces its own size and is only filled.
    let memory = unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = u32::try_from(size_of::<MEMORYSTATUSEX>()).unwrap_or(0);
        (GlobalMemoryStatusEx(&raw mut status) != 0).then_some(status.ullTotalPhys)
    };
    json!({
        "ready": !operations.is_empty(),
        "operations": operations,
        "cpus": std::thread::available_parallelism().map_or(0, std::num::NonZero::get),
        "memoryBytes": memory,
    })
}
