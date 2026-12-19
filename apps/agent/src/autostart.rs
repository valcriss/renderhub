//! Start at the opening of the user's session: a value of the user's own Run key.
//! No elevation, no service, no scheduled task.
use crate::win::wide;
use std::io;
use std::path::Path;
use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW,
};

pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const VALUE: &str = "RenderHubAgent";

pub fn command(executable: &Path, data_dir: &Path) -> String {
    format!(
        "\"{}\" --data-dir \"{}\"",
        executable.display(),
        // A trailing backslash would escape the closing quote.
        data_dir.display().to_string().trim_end_matches('\\')
    )
}

fn check(status: u32) -> io::Result<()> {
    if status == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(status.cast_signed()))
    }
}

pub fn enable(key: &str, command: &str) -> io::Result<()> {
    set(key, VALUE, command)
}

pub(crate) fn set(key: &str, name: &str, command: &str) -> io::Result<()> {
    let (key, name, data) = (wide(key), wide(name), wide(command));
    let size = u32::try_from(size_of_val(data.as_slice())).map_err(io::Error::other)?;
    // SAFETY: every pointer is a terminated buffer of the announced size.
    check(unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            REG_SZ,
            data.as_ptr().cast(),
            size,
        )
    })
}

pub fn disable(key: &str) -> io::Result<()> {
    remove(key, VALUE)
}

pub(crate) fn remove(key: &str, name: &str) -> io::Result<()> {
    let (key, name) = (wide(key), wide(name));
    // SAFETY: terminated strings.
    match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()) } {
        ERROR_FILE_NOT_FOUND => Ok(()),
        status => check(status),
    }
}

/// The registered command, if the start is enabled.
pub fn current(key: &str) -> io::Result<Option<String>> {
    let (key, name) = (wide(key), wide(VALUE));
    let mut buffer = [0_u16; 2048];
    let mut size = u32::try_from(size_of_val(&buffer)).map_err(io::Error::other)?;
    // SAFETY: `size` is the capacity of `buffer` in bytes.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &raw mut size,
        )
    };
    if status == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    check(status)?;
    let text = String::from_utf16_lossy(&buffer[..size as usize / 2]);
    Ok(Some(text.trim_end_matches('\0').to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::Registry::RegDeleteTreeW;

    #[test]
    fn registers_reads_and_removes_the_command() {
        // A throwaway key: the real Run key is never touched by the tests.
        let key = format!(r"Software\RenderHubTest-{}", std::process::id());
        let line = command(
            Path::new(r"C:\Program Files\RenderHub\renderhub-agentw.exe"),
            Path::new("D:\\données fictives\\"),
        );
        assert!(line.ends_with("--data-dir \"D:\\données fictives\""));
        assert_eq!(current(&key).unwrap(), None);
        enable(&key, &line).unwrap();
        assert_eq!(current(&key).unwrap(), Some(line));
        disable(&key).unwrap();
        disable(&key).unwrap();
        assert_eq!(current(&key).unwrap(), None);
        let key = wide(&key);
        // SAFETY: terminated string naming the key created above.
        unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, key.as_ptr()) };
    }
}
