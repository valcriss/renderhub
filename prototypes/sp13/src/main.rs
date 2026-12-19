//! Command of the prototype. It runs from outside the directory it updates.
use renderhub_sp13_update::{
    Agent, Applied, Outcome, Places, apply, hex, public_key, recover, sign,
};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::Duration;

const USAGE: &str = "usage:
  keygen <private key file>
  sign <release directory> <version> <private key file>
  apply <install directory> <data directory> <release directory> <public key>
  recover <install directory> <data directory>";

struct Installed {
    program: PathBuf,
    data: PathBuf,
}

impl Installed {
    fn output(&self, command: &str) -> Outcome<String> {
        let output = Command::new(&self.program)
            .arg("--data-dir")
            .arg(&self.data)
            .arg(command)
            .stdin(Stdio::null())
            .output()
            .map_err(|error| format!("{command}: {error}"))?;
        if !output.status.success() {
            return Err(format!("{command}: the agent answered {}", output.status));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }
}

impl Agent for Installed {
    fn installed_version(&self) -> Outcome<String> {
        let text = self.output("version")?;
        let number = text.split_whitespace().nth(1);
        number
            .map(str::to_owned)
            .ok_or_else(|| "no version".to_owned())
    }

    fn is_running(&self) -> Outcome<bool> {
        Ok(self.output("status")?.contains("running: yes"))
    }

    fn stop(&self) -> Outcome<()> {
        self.output("stop").map(drop)
    }

    fn start(&self) -> Outcome<()> {
        // Nothing is piped: the agent it leaves behind would keep the pipe open.
        let status = Command::new(&self.program)
            .arg("--data-dir")
            .arg(&self.data)
            .arg("start")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|error| format!("start: {error}"))?;
        status
            .success()
            .then_some(())
            .ok_or_else(|| "the agent did not start".to_owned())
    }

    fn check_alive(&self) -> Outcome<()> {
        for _ in 0..10 {
            std::thread::sleep(Duration::from_millis(500));
            if !self.is_running()? {
                return Err("the agent stopped just after its start".into());
            }
        }
        Ok(())
    }
}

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
        ["sign", release, number, key] => {
            sign(Path::new(release), number, &read(key)?)?;
            Ok("signed".into())
        }
        [command @ ("apply" | "recover"), install, data, rest @ ..] => {
            let (install, data) = (Path::new(install), Path::new(data));
            let agent = Installed {
                program: install.join("renderhub-agent.exe"),
                data: data.to_owned(),
            };
            let (state, updates) = (data.join("agent"), data.join("updates"));
            let places = Places {
                install,
                state: &state,
                updates: &updates,
            };
            match (*command, rest) {
                ("apply", [release, public]) => {
                    match apply(&places, Path::new(release), public, &agent)? {
                        Applied::Updated(number) => Ok(format!("updated to {number}")),
                        Applied::RolledBack(reason) => Err(format!("rolled back: {reason}")),
                    }
                }
                ("recover", []) => Ok(match recover(&places, &agent)? {
                    true => "former version restored".into(),
                    false => "nothing to recover".into(),
                }),
                _ => Err(USAGE.into()),
            }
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
            eprintln!("sp13: {error}");
            ExitCode::FAILURE
        }
    }
}
