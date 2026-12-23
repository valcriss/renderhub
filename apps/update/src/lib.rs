//! An update of the agent in the user's session: a release signed with the key of
//! the project, a swap of the two programs, a health check, and the way back.
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::path::Path;

/// Nothing else can be written by a release, whatever it says.
pub const PROGRAMS: [&str; 2] = ["renderhub-agent.exe", "renderhub-agentw.exe"];
pub const PLATFORM: &str = "windows-x86_64";
pub const MANIFEST: &str = "release.json";
pub const SIGNATURE: &str = "release.sig";
const JOURNAL: &str = "update.json";
const STAGING: &str = "staging";
const BACKUP: &str = "backup";
/// The local state the new version may migrate: copied while the agent is stopped.
const STATE: [&str; 3] = ["state.db", "state.db-wal", "state.db-shm"];

pub type Outcome<T> = Result<T, String>;

fn at<T>(path: &Path, result: std::io::Result<T>) -> Outcome<T> {
    result.map_err(|error| format!("{}: {error}", path.display()))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex<const N: usize>(text: &str) -> Outcome<[u8; N]> {
    let text = text.trim();
    let mut bytes = [0; N];
    if text.len() != 2 * N || !text.is_ascii() {
        return Err(format!("{} hexadecimal characters expected", 2 * N));
    }
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * index..2 * index + 2], 16)
            .map_err(|_| "not hexadecimal".to_owned())?;
    }
    Ok(bytes)
}

fn digest(path: &Path) -> Outcome<(u64, String)> {
    let data = at(path, fs::read(path))?;
    Ok((data.len() as u64, hex(&Sha256::digest(&data))))
}

/// `major.minor.patch`, without prefix.
pub fn version(text: &str) -> Outcome<(u64, u64, u64)> {
    let parts: Vec<_> = text.split('.').map(str::parse::<u64>).collect();
    match parts.as_slice() {
        [Ok(major), Ok(minor), Ok(patch)] => Ok((*major, *minor, *patch)),
        _ => Err(format!("not a version: {text}")),
    }
}

/// Writes `release.json` for the programs of a directory, and its signature.
pub fn sign(release: &Path, number: &str, private_key: &str) -> Outcome<()> {
    version(number)?;
    let key = SigningKey::from_bytes(&unhex(private_key)?);
    let mut files = Vec::new();
    for name in PROGRAMS {
        let (size, sha256) = digest(&release.join(name))?;
        files.push(json!({ "name": name, "size": size, "sha256": sha256 }));
    }
    let manifest = json!({ "version": number, "platform": PLATFORM, "files": files }).to_string();
    at(release, fs::write(release.join(MANIFEST), &manifest))?;
    let signature = key.sign(manifest.as_bytes());
    at(
        release,
        fs::write(release.join(SIGNATURE), hex(&signature.to_bytes())),
    )
}

pub fn public_key(private_key: &str) -> Outcome<String> {
    Ok(hex(SigningKey::from_bytes(&unhex(private_key)?)
        .verifying_key()
        .as_bytes()))
}

pub struct Release {
    pub version: String,
    /// Name, size and SHA-256 of each program.
    pub files: Vec<(&'static str, u64, String)>,
}

/// Nothing of the manifest is read before its signature is verified.
pub fn verify(release: &Path, public: &str) -> Outcome<Release> {
    let manifest = at(release, fs::read(release.join(MANIFEST)))?;
    let signature = at(release, fs::read_to_string(release.join(SIGNATURE)))?;
    verify_manifest(&manifest, &signature, public)
}

/// The same check before anything is downloaded.
pub fn verify_manifest(manifest: &[u8], signature: &str, public: &str) -> Outcome<Release> {
    let key = VerifyingKey::from_bytes(&unhex(public)?).map_err(|_| "invalid public key")?;
    key.verify_strict(manifest, &Signature::from_bytes(&unhex(signature)?))
        .map_err(|_| "the signature does not match the release".to_owned())?;
    let value: Value = serde_json::from_slice(manifest).map_err(|error| error.to_string())?;
    if value["platform"] != PLATFORM {
        return Err("the release is for another platform".into());
    }
    let number = value["version"].as_str().unwrap_or_default().to_owned();
    version(&number)?;
    let listed = value["files"].as_array().cloned().unwrap_or_default();
    if listed.len() != PROGRAMS.len() {
        return Err("the release must list exactly the programs of the agent".into());
    }
    let mut files = Vec::new();
    for name in PROGRAMS {
        let file = listed.iter().find(|file| file["name"] == name);
        let file = file.ok_or_else(|| format!("{name} is missing from the release"))?;
        let size = file["size"].as_u64().ok_or("a size is missing")?;
        let sha256 = file["sha256"].as_str().ok_or("a checksum is missing")?;
        files.push((name, size, sha256.to_owned()));
    }
    Ok(Release {
        version: number,
        files,
    })
}

/// The running agent, as the updater sees it. The real one runs its commands.
pub trait Agent {
    fn installed_version(&self) -> Outcome<String>;
    fn is_running(&self) -> Outcome<bool>;
    fn stop(&self) -> Outcome<()>;
    fn start(&self) -> Outcome<()>;
    /// Fails when the agent just started does not stay up.
    fn check_alive(&self) -> Outcome<()>;
    /// Told the result of a swap while the lock is still held.
    fn finished(&self, _result: &Outcome<Applied>) {}
}

#[derive(Debug, PartialEq)]
pub enum Applied {
    Updated(String),
    /// The former version is back; why the new one was refused.
    RolledBack(String),
}

fn journal(updates: &Path, state: &str, from: &str, to: &str, was_running: bool) -> Outcome<()> {
    let record = json!({ "state": state, "from": from, "to": to, "wasRunning": was_running });
    let temporary = updates.join("update.json.tmp");
    let mut file = at(&temporary, File::create(&temporary))?;
    at(
        &temporary,
        std::io::Write::write_all(&mut file, record.to_string().as_bytes()),
    )?;
    at(&temporary, file.sync_all())?;
    at(updates, fs::rename(&temporary, updates.join(JOURNAL)))
}

pub fn last_update(updates: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(updates.join(JOURNAL)).ok()?).ok()
}

fn copy_state(from: &Path, to: &Path) -> Outcome<()> {
    at(to, fs::create_dir_all(to))?;
    for name in STATE {
        let source = from.join(name);
        let target = to.join(name);
        if source.exists() {
            at(&source, fs::copy(&source, &target))?;
        } else if target.exists() {
            // A file the former version did not have would be read with its database.
            at(&target, fs::remove_file(&target))?;
        }
    }
    Ok(())
}

pub struct Places<'a> {
    pub install: &'a Path,
    /// Where the agent keeps its database.
    pub state: &'a Path,
    /// Kept by the updater: journal, staged release and backup.
    pub updates: &'a Path,
}

fn lock(updates: &Path) -> Outcome<File> {
    at(updates, fs::create_dir_all(updates))?;
    let path = updates.join("update.lock");
    let file = at(&path, File::create(&path))?;
    file.try_lock()
        .map_err(|_| "another update is in progress".to_owned())?;
    Ok(file)
}

fn restore(places: &Places, agent: &dyn Agent, was_running: bool) -> Outcome<()> {
    // Whatever the new version did, it must not hold the data directory.
    let _ = agent.stop();
    let backup = places.updates.join(BACKUP);
    for name in PROGRAMS {
        let saved = backup.join(name);
        if saved.exists() {
            let current = places.install.join(name);
            if current.exists() {
                // A program still running can be renamed, not overwritten.
                let aside = places.updates.join(format!("{name}.failed"));
                let _ = fs::remove_file(&aside);
                at(&current, fs::rename(&current, &aside))?;
            }
            at(&saved, fs::copy(&saved, &current))?;
        }
    }
    copy_state(&backup.join("state"), places.state)?;
    if was_running {
        // Started is enough: the way back must not depend on the server.
        agent.start()?;
    }
    Ok(())
}

// `from` is given: once the programs are swapped, the former version cannot be asked.
fn swap(
    places: &Places,
    release: &Release,
    agent: &dyn Agent,
    from: &str,
    was_running: bool,
) -> Outcome<()> {
    for name in PROGRAMS {
        let current = places.install.join(name);
        let aside = places.updates.join(format!("{name}.previous"));
        let _ = fs::remove_file(&aside);
        at(&current, fs::rename(&current, &aside))?;
        at(
            &current,
            fs::rename(places.updates.join(STAGING).join(name), &current),
        )?;
    }
    journal(
        places.updates,
        "checking",
        from,
        &release.version,
        was_running,
    )?;
    let installed = agent.installed_version()?;
    if installed != release.version {
        return Err(format!("the new program reports version {installed}"));
    }
    if was_running {
        agent.start()?;
        agent.check_alive()?;
    }
    Ok(())
}

/// Updates the programs, or leaves the former ones in place and says why.
pub fn apply(places: &Places, release: &Path, public: &str, agent: &dyn Agent) -> Outcome<Applied> {
    let _lock = lock(places.updates)?;
    let found = verify(release, public)?;
    let from = agent.installed_version()?;
    // An old release stays validly signed: it must not be installable over a newer one.
    if version(&found.version)? <= version(&from)? {
        return Err(format!("{} is not newer than {from}", found.version));
    }
    let staging = places.updates.join(STAGING);
    at(&staging, fs::create_dir_all(&staging))?;
    for (name, size, sha256) in &found.files {
        let target = staging.join(name);
        at(&target, fs::copy(release.join(name), &target))?;
        // Checked on the copy that will be installed, not on the source.
        if digest(&target)? != (*size, sha256.clone()) {
            return Err(format!("{name} does not match the release"));
        }
    }
    let was_running = agent.is_running()?;
    agent.stop()?;
    let backup = places.updates.join(BACKUP);
    let _ = fs::remove_dir_all(&backup);
    at(&backup, fs::create_dir_all(&backup))?;
    for name in PROGRAMS {
        at(
            &backup,
            fs::copy(places.install.join(name), backup.join(name)),
        )?;
    }
    copy_state(places.state, &backup.join("state"))?;
    journal(
        places.updates,
        "swapping",
        &from,
        &found.version,
        was_running,
    )?;
    let result = match swap(places, &found, agent, &from, was_running) {
        Ok(()) => {
            journal(
                places.updates,
                "committed",
                &from,
                &found.version,
                was_running,
            )?;
            Ok(Applied::Updated(found.version))
        }
        Err(reason) => restore(places, agent, was_running)
            .map_err(|error| format!("{reason}; and the rollback failed: {error}"))
            .and_then(|()| {
                journal(
                    places.updates,
                    "rolled_back",
                    &from,
                    &found.version,
                    was_running,
                )
            })
            .map(|()| Applied::RolledBack(reason)),
    };
    agent.finished(&result);
    result
}

/// Whether an update holds the lock of this directory.
pub fn in_progress(updates: &Path) -> bool {
    updates.is_dir() && lock(updates).is_err()
}

/// An update cut short, by a logoff or a power cut, goes back to the former version.
pub fn recover(places: &Places, agent: &dyn Agent) -> Outcome<bool> {
    let _lock = lock(places.updates)?;
    let Some(record) = last_update(places.updates) else {
        return Ok(false);
    };
    if !matches!(record["state"].as_str(), Some("swapping" | "checking")) {
        return Ok(false);
    }
    let was_running = record["wasRunning"] == true;
    restore(places, agent, was_running)?;
    let text = |name: &str| record[name].as_str().unwrap_or_default().to_owned();
    journal(
        places.updates,
        "rolled_back",
        &text("from"),
        &text("to"),
        was_running,
    )?;
    Ok(true)
}
