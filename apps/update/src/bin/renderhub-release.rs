//! Tool of whoever publishes a version of the agent: the key and the signature.
use renderhub_update::{Outcome, hex, public_key, sign};
use std::path::Path;
use std::process::ExitCode;

const USAGE: &str = "usage:
  keygen <private key file>
  public <private key file>
  sign <release directory> <version> <private key file>";

#[cfg(windows)]
fn random() -> Outcome<[u8; 32]> {
    use windows_sys::Win32::Security::Cryptography::{
        BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
    };
    let mut bytes = [0u8; 32];
    // SAFETY: the buffer is valid for the length given; no algorithm handle is needed.
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            bytes.as_mut_ptr(),
            32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    (status == 0)
        .then_some(bytes)
        .ok_or_else(|| "no random source".to_owned())
}

#[cfg(not(windows))]
fn random() -> Outcome<[u8; 32]> {
    Err("keys are generated on Windows".into())
}

fn run(words: &[String]) -> Outcome<String> {
    let read =
        |path: &str| std::fs::read_to_string(path).map_err(|error| format!("{path}: {error}"));
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["keygen", file] => {
            let key = hex(&random()?);
            let mut options = std::fs::OpenOptions::new();
            // Never over an existing key: it could not be rebuilt.
            let mut output = options
                .write(true)
                .create_new(true)
                .open(file)
                .map_err(|e| e.to_string())?;
            std::io::Write::write_all(&mut output, key.as_bytes()).map_err(|e| e.to_string())?;
            Ok(format!("public key: {}", public_key(&key)?))
        }
        ["public", file] => Ok(format!("public key: {}", public_key(&read(file)?)?)),
        ["sign", release, number, key] => {
            sign(Path::new(release), number, &read(key)?)?;
            Ok("signed".into())
        }
        _ => Err(USAGE.into()),
    }
}
fn main() -> ExitCode {
    let words: Vec<String> = std::env::args().skip(1).collect();
    match run(&words) {
        Ok(message) => {
            println!("{message}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("renderhub-release: {error}");
            ExitCode::FAILURE
        }
    }
}
