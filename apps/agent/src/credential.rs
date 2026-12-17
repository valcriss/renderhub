//! The worker credential at rest: encrypted with DPAPI for this Windows user only.
use std::io;
use std::path::Path;
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};

fn dpapi(input: &[u8], protect: bool) -> io::Result<Vec<u8>> {
    let source = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(input.len()).map_err(io::Error::other)?,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // SAFETY: `source` describes `input`, which is only read; the optional arguments are null.
    let done = unsafe {
        if protect {
            CryptProtectData(
                &raw const source,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &raw mut output,
            )
        } else {
            CryptUnprotectData(
                &raw const source,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &raw mut output,
            )
        }
    };
    if done == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: on success the system allocated `cbData` bytes, freed once here.
    unsafe {
        let copy = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(copy)
    }
}

/// Replaces the file at once: a reader sees the old credential or the new one.
pub fn save(path: &Path, credential: &str) -> io::Result<()> {
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, dpapi(credential.as_bytes(), true)?)?;
    std::fs::rename(temporary, path)
}

/// `None` before the enrollment.
pub fn load(path: &Path) -> io::Result<Option<String>> {
    let sealed = match std::fs::read(path) {
        Ok(sealed) => sealed,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    String::from_utf8(dpapi(&sealed, false)?)
        .map(Some)
        .map_err(io::Error::other)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_never_holds_the_credential_in_clear() {
        let path = std::env::temp_dir().join(format!("renderhub-dpapi-{}", std::process::id()));
        let secret = "rhw_fictional_credential_for_tests";
        assert_eq!(load(&path).unwrap(), None);
        save(&path, secret).unwrap();
        let sealed = std::fs::read(&path).unwrap();
        assert!(
            !sealed
                .windows(8)
                .any(|part| secret.as_bytes().starts_with(part))
        );
        assert_eq!(load(&path).unwrap().as_deref(), Some(secret));
        std::fs::write(&path, b"damaged").unwrap();
        assert!(load(&path).is_err());
        std::fs::remove_file(path).unwrap();
    }
}
