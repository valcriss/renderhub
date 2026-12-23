//! Installs what the administrator wants on this computer, apart from any job.
//!
//! `providers/<id>/<version>/` and `models/<id>/<version>/` count only once
//! `installed.json` is written. Until then they are staging: nothing reads them,
//! and their partial files are resumed. An installed version is never removed
//! here, so going back to it needs no download.
use crate::data::DataDir;
use crate::executor::{Api, describe, hex};
use crate::link::{Shared, State};
use crate::store::Store;
use crate::workspace::{self, plain_name};
use crate::{log, win};
use reqwest::header::RANGE;
use reqwest::{Client, StatusCode, Url};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::Duration;
use tokio::process::Command;
use tokio::time::{sleep, timeout};

const POLL: Duration = Duration::from_secs(60);
/// How often the server hears of a download in progress.
const PROGRESS_EVERY: Duration = Duration::from_secs(5);
const DOWNLOAD_TRIES: u32 = 5;
const STEP_TIMEOUT: Duration = Duration::from_secs(3600);
/// Kept free beside the files themselves.
const DISK_MARGIN: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Provider,
    Model,
}

impl Kind {
    fn folder(self) -> &'static str {
        match self {
            Self::Provider => "providers",
            Self::Model => "models",
        }
    }

    fn id_field(self) -> &'static str {
        match self {
            Self::Provider => "providerId",
            Self::Model => "modelId",
        }
    }

    fn manifest_id(self, manifest: &Value) -> &str {
        let field = match self {
            Self::Provider => "providerId",
            Self::Model => "id",
        };
        manifest[field].as_str().unwrap_or_default()
    }
}

/// A code the server shows: never a path nor a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Failure(pub &'static str);

impl Failure {
    /// Downloading again would end the same way: only a new configuration helps.
    fn is_final(self) -> bool {
        matches!(self.0, "CHECKSUM_MISMATCH" | "UNSAFE_MANIFEST")
    }
}

const UNSAFE: Failure = Failure("UNSAFE_MANIFEST");

fn io_failure(_: io::Error) -> Failure {
    Failure("INSTALL_IO")
}

/// The same rule as the server: a path that cannot leave its directory.
fn safe_path(relative: &str) -> Option<PathBuf> {
    let device = |part: &str| {
        let stem = part
            .split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
            || (stem.len() == 4
                && (stem.starts_with("com") || stem.starts_with("lpt"))
                && stem.ends_with(|c: char| c.is_ascii_digit()))
    };
    relative
        .split('/')
        .map(|part| {
            let allowed = !part.is_empty()
                && !part.ends_with(['.', ' '])
                && !device(part)
                && part
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || " ._+()-".contains(c));
            allowed.then_some(part)
        })
        .collect()
}

fn directory_name(id: &str) -> Option<String> {
    // ':' is allowed in identifiers and not in Windows names.
    let name = id.replace(':', "~");
    plain_name(&name.replace('~', "-")).then_some(name)
}

fn home(data: &DataDir, kind: Kind, id: &str) -> Option<PathBuf> {
    Some(data.root().join(kind.folder()).join(directory_name(id)?))
}

pub fn directory(data: &DataDir, kind: Kind, id: &str, version: &str) -> Option<PathBuf> {
    plain_name(version).then_some(())?;
    Some(home(data, kind, id)?.join(version))
}

fn read(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn write_atomically(path: &Path, value: &Value) -> io::Result<()> {
    let temporary = path.with_extension("tmp");
    let mut file = std::fs::File::create(&temporary)?;
    file.write_all(value.to_string().as_bytes())?;
    file.sync_all()?;
    std::fs::rename(temporary, path)
}

/// What is installed, as `(id, version)`.
pub fn installed(data: &DataDir, kind: Kind) -> Vec<(String, String)> {
    let children = |path: PathBuf| {
        std::fs::read_dir(path)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
    };
    children(data.root().join(kind.folder()))
        .flat_map(children)
        .filter_map(|version| {
            let marker = read(&version.join("installed.json"))?;
            Some((
                marker["id"].as_str()?.to_owned(),
                marker["version"].as_str()?.to_owned(),
            ))
        })
        .collect()
}

/// The directories of the models a job names, or None if one is not installed.
pub(crate) fn models(data: &DataDir, models: &Value) -> Option<Vec<PathBuf>> {
    models
        .as_array()?
        .iter()
        .map(|model| {
            let id = model["modelId"].as_str()?;
            let version = model["version"].as_str()?;
            let directory = directory(data, Kind::Model, id, version)?;
            directory
                .join("installed.json")
                .is_file()
                .then_some(directory)
        })
        .collect()
}

/// A file of an installed version that its manifest named for the adapter.
pub(crate) fn program(root: &Path, field: &str) -> Option<PathBuf> {
    let marker = read(&root.join("installed.json"))?;
    let path = root.join(safe_path(marker[field].as_str()?)?);
    path.is_file().then_some(path)
}

/// The version of a provider that runs. It only ever names a complete one.
pub fn active(data: &DataDir, provider: &str) -> Option<String> {
    let found = read(&home(data, Kind::Provider, provider)?.join("active.json"))?;
    found["version"].as_str().map(str::to_owned)
}

fn activate(data: &DataDir, provider: &str, version: &str) -> Result<(), Failure> {
    if active(data, provider).as_deref() == Some(version) {
        return Ok(());
    }
    let home = home(data, Kind::Provider, provider).ok_or(UNSAFE)?;
    write_atomically(&home.join("active.json"), &json!({ "version": version })).map_err(io_failure)
}

/// HTTPS, or this computer: the checksum protects the content, this protects the request.
fn source(value: &Value) -> Option<Url> {
    let url = Url::parse(value.as_str()?).ok()?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    (url.scheme() == "https" || (url.scheme() == "http" && local)).then_some(url)
}

pub fn client() -> Result<Client, reqwest::Error> {
    // Release hosts redirect to their storage: followed, but never to a weaker scheme.
    let redirects = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() < 5 && attempt.url().scheme() == "https" {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .redirect(redirects)
        .build()
}

async fn matches(path: PathBuf, size: u64, sha256: String) -> bool {
    // Hashing gigabytes must not hold the thread of the heartbeats.
    tokio::task::spawn_blocking(move || {
        std::fs::metadata(&path).is_ok_and(|file| file.len() == size)
            && describe(&path).is_ok_and(|found| found == (size, sha256))
    })
    .await
    .unwrap_or(false)
}

/// Appends what is missing to `part`.
async fn transfer(
    client: &Client,
    url: Url,
    part: &Path,
    size: u64,
    seen: &(dyn Fn(u64) + Sync),
) -> Result<(), Failure> {
    let network = |_| Failure("DOWNLOAD_FAILED");
    let have = std::fs::metadata(part).map_or(0, |file| file.len());
    if have == size {
        return Ok(());
    }
    let mut request = client.get(url);
    if have > 0 && have < size {
        request = request.header(RANGE, format!("bytes={have}-"));
    }
    let mut answer = request.send().await.map_err(network)?;
    let resumed = answer.status() == StatusCode::PARTIAL_CONTENT;
    if !answer.status().is_success() {
        return Err(Failure("DOWNLOAD_FAILED"));
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(resumed)
        .truncate(!resumed)
        .open(part)
        .map_err(io_failure)?;
    let mut total = if resumed { have } else { 0 };
    seen(total);
    while let Some(chunk) = answer.chunk().await.map_err(network)? {
        total += chunk.len() as u64;
        if total > size {
            drop(file);
            let _ = std::fs::remove_file(part);
            return Err(Failure("CHECKSUM_MISMATCH"));
        }
        file.write_all(&chunk).map_err(io_failure)?;
        seen(total);
    }
    if total < size {
        return Err(Failure("DOWNLOAD_FAILED"));
    }
    file.sync_all().map_err(io_failure)
}

/// How far the download of the item being installed got, in bytes.
#[derive(Debug, Default)]
pub struct Progress {
    done: AtomicU64,
    total: AtomicU64,
}

impl Progress {
    /// The bytes received and expected, while some are still missing.
    pub fn downloading(&self) -> Option<(u64, u64)> {
        let (done, total) = (self.done.load(Relaxed), self.total.load(Relaxed));
        (done < total).then_some((done, total))
    }
}

async fn fetch(
    client: &Client,
    file: &Value,
    root: &Path,
    seen: &(dyn Fn(u64) + Sync),
) -> Result<PathBuf, Failure> {
    let relative = safe_path(file["relativePath"].as_str().unwrap_or_default()).ok_or(UNSAFE)?;
    let url = source(&file["url"]).ok_or(UNSAFE)?;
    let size = file["sizeBytes"].as_u64().ok_or(UNSAFE)?;
    let sha256 = file["sha256"].as_str().ok_or(UNSAFE)?.to_owned();
    let target = root.join(relative);
    if matches(target.clone(), size, sha256.clone()).await {
        seen(size);
        return Ok(target);
    }
    std::fs::create_dir_all(target.parent().ok_or(UNSAFE)?).map_err(io_failure)?;
    let mut part = target.clone().into_os_string();
    part.push(".part");
    let part = PathBuf::from(part);
    let mut tries = 0;
    loop {
        match transfer(client, url.clone(), &part, size, seen).await {
            Ok(()) => break,
            Err(Failure("DOWNLOAD_FAILED")) if tries < DOWNLOAD_TRIES => {
                tries += 1;
                sleep(Duration::from_secs(u64::from(tries))).await;
            }
            Err(failure) => return Err(failure),
        }
    }
    if !matches(part.clone(), size, sha256).await {
        let _ = std::fs::remove_file(&part);
        return Err(Failure("CHECKSUM_MISMATCH"));
    }
    std::fs::rename(part, &target).map_err(io_failure)?;
    Ok(target)
}

/// One program, its arguments given one by one: there is no shell anywhere.
async fn step(mut command: Command, log: &Path, code: &'static str) -> Result<(), Failure> {
    let output = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log)
        .map_err(io_failure)?;
    command
        .stdin(Stdio::null())
        .stdout(output.try_clone().map_err(io_failure)?)
        .stderr(output)
        .kill_on_drop(true)
        // No console window for the background agent.
        .creation_flags(0x0800_0000);
    // Nothing of the personal Python settings of the user applies.
    for name in [
        "PYTHONPATH",
        "PYTHONHOME",
        "PYTHONSTARTUP",
        "PIP_INDEX_URL",
        "PIP_EXTRA_INDEX_URL",
    ] {
        command.env_remove(name);
    }
    command.env("PIP_CONFIG_FILE", "NUL");
    let status = timeout(STEP_TIMEOUT, command.status()).await;
    match status {
        Ok(Ok(status)) if status.success() => Ok(()),
        _ => Err(Failure(code)),
    }
}

async fn extract(archive: &Path, log: &Path) -> Result<(), Failure> {
    // The tar of Windows reads zip and tar.gz, and refuses entries leaving the target.
    let system = std::env::var_os("SystemRoot").ok_or(Failure("EXTRACTION_FAILED"))?;
    let mut command = Command::new(Path::new(&system).join("System32").join("tar.exe"));
    command
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(archive.parent().ok_or(UNSAFE)?);
    step(command, log, "EXTRACTION_FAILED").await
}

/// A virtual environment made of the files of the manifest only, then imported.
async fn environment(root: &Path, python: &Value, log: &Path) -> Result<(), Failure> {
    let inside = |value: &Value| {
        value
            .as_str()
            .and_then(safe_path)
            .map(|relative| root.join(relative))
    };
    let interpreter = inside(&python["interpreter"]).ok_or(UNSAFE)?;
    let env = root.join("env");
    // A half built environment is never completed.
    match std::fs::remove_dir_all(&env) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(io_failure(error)),
        _ => {}
    }
    let mut create = Command::new(interpreter);
    create.args(["-I", "-m", "venv"]).arg(&env);
    step(create, log, "ENVIRONMENT_FAILED").await?;
    let venv = env.join("Scripts").join("python.exe");
    if !python["requirements"].is_null() {
        let requirements = inside(&python["requirements"]).ok_or(UNSAFE)?;
        let wheels = inside(&python["wheels"]).ok_or(UNSAFE)?;
        let mut install = Command::new(&venv);
        // No index, every file pinned by its hash, nothing built from sources.
        install
            .args([
                "-I",
                "-m",
                "pip",
                "--isolated",
                "--disable-pip-version-check",
                "install",
            ])
            .args([
                "--no-index",
                "--require-hashes",
                "--only-binary=:all:",
                "--find-links",
            ])
            .arg(wheels)
            .arg("-r")
            .arg(requirements);
        // The file lists every package: a declared dependency that the engine
        // does not need and that has no wheel is left out.
        if python["completeLock"] == true {
            install.arg("--no-deps");
        }
        step(install, log, "ENVIRONMENT_FAILED").await?;
    }
    let modules: Vec<&str> = python["imports"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let identifier = |name: &&str| {
        !name.is_empty()
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
    };
    if !modules.iter().all(identifier) {
        return Err(UNSAFE);
    }
    if !modules.is_empty() {
        let mut check = Command::new(&venv);
        check
            .args(["-I", "-c"])
            .arg(format!("import {}", modules.join(", ")));
        step(check, log, "HEALTH_CHECK_FAILED").await?;
    }
    Ok(())
}

/// A folder npm would write to, and nothing else: `node_modules/(@scope/)name`,
/// possibly nested.
fn package_folder(path: &str) -> Option<PathBuf> {
    let mut parts = path.split('/').peekable();
    let plain = |name: &str| plain_name(name) && !name.starts_with('.');
    loop {
        (parts.next()? == "node_modules").then_some(())?;
        let mut name = parts.next()?;
        if let Some(scope) = name.strip_prefix('@') {
            plain(scope).then_some(())?;
            name = parts.next()?;
        }
        plain(name).then_some(())?;
        if parts.peek().is_none() {
            return Some(path.split('/').collect());
        }
    }
}

/// npm packages unpacked where Node looks for them: none of their scripts runs.
async fn packages(root: &Path, node: &Value, log: &Path) -> Result<(), Failure> {
    let inside = |value: &Value| {
        value
            .as_str()
            .and_then(safe_path)
            .map(|relative| root.join(relative))
    };
    let interpreter = inside(&node["interpreter"]).ok_or(UNSAFE)?;
    // A half built tree is never completed.
    match std::fs::remove_dir_all(root.join("node_modules")) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(io_failure(error)),
        _ => {}
    }
    let system = std::env::var_os("SystemRoot").ok_or(Failure("EXTRACTION_FAILED"))?;
    let tar = Path::new(&system).join("System32").join("tar.exe");
    for module in node["modules"].as_array().into_iter().flatten() {
        let archive = inside(&module["archive"]).ok_or(UNSAFE)?;
        let folder = module["path"]
            .as_str()
            .and_then(package_folder)
            .ok_or(UNSAFE)?;
        let target = root.join(folder);
        std::fs::create_dir_all(&target).map_err(io_failure)?;
        let mut command = Command::new(&tar);
        // The single top folder of a package is not part of it.
        command
            .arg("-xzf")
            .arg(archive)
            .arg("-C")
            .arg(target)
            .arg("--strip-components=1");
        step(command, log, "EXTRACTION_FAILED").await?;
    }
    let modules: Vec<&str> = node["imports"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let package = |name: &&str| {
        !name.is_empty()
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "@/._-".contains(c))
    };
    if !modules.iter().all(package) {
        return Err(UNSAFE);
    }
    if !modules.is_empty() {
        let script: String = modules
            .iter()
            .map(|name| format!("await import('{name}');"))
            .collect();
        let mut check = Command::new(interpreter);
        check
            .args(["--input-type=module", "-e"])
            .arg(script)
            .current_dir(root)
            .env_remove("NODE_PATH")
            .env_remove("NODE_OPTIONS");
        step(check, log, "HEALTH_CHECK_FAILED").await?;
    }
    Ok(())
}

/// Installs one manifest. `idle` says that no job runs: environments and
/// activations wait for it, downloads do not.
pub async fn install(
    data: &DataDir,
    client: &Client,
    kind: Kind,
    manifest: &Value,
    idle: &dyn Fn() -> bool,
    progress: &Progress,
) -> Result<(), Failure> {
    let id = kind.manifest_id(manifest);
    let version = manifest["version"].as_str().unwrap_or_default();
    let root = directory(data, kind, id, version).ok_or(UNSAFE)?;
    let wait = async || {
        while !idle() {
            sleep(Duration::from_secs(1)).await;
        }
    };
    if !root.join("installed.json").is_file() {
        let files: Vec<&Value> = manifest["files"].as_array().into_iter().flatten().collect();
        std::fs::create_dir_all(&root).map_err(io_failure)?;
        // What is already there is counted again: the estimate errs on the safe side.
        let needed = files
            .iter()
            .filter_map(|file| file["sizeBytes"].as_u64())
            .fold(DISK_MARGIN, u64::saturating_add);
        if win::free_space(&root).map_err(io_failure)? < needed {
            return Err(Failure("INSUFFICIENT_DISK"));
        }
        let mut archives = Vec::new();
        let expected = needed - DISK_MARGIN;
        progress.done.store(0, Relaxed);
        progress.total.store(expected, Relaxed);
        // What the files before the current one weigh.
        let mut before = 0;
        for file in files {
            let seen = |received: u64| progress.done.store(before + received, Relaxed);
            let path = fetch(client, file, &root, &seen).await?;
            before += file["sizeBytes"].as_u64().unwrap_or(0);
            if file["extract"].as_bool() == Some(true) {
                archives.push(path);
            }
        }
        wait().await;
        let log = root.join("install.log");
        for archive in archives {
            extract(&archive, &log).await?;
        }
        if kind == Kind::Provider && !manifest["python"].is_null() {
            environment(&root, &manifest["python"], &log).await?;
        }
        let mut marker = json!({ "id": id, "version": version });
        let node = &manifest["node"];
        if kind == Kind::Provider && !node.is_null() {
            packages(&root, node, &log).await?;
            // What the adapter starts, relative to this directory.
            marker["node"] = node["interpreter"].clone();
            marker["browser"] = node["browser"].clone();
        }
        write_atomically(&root.join("installed.json"), &marker).map_err(io_failure)?;
    }
    if kind == Kind::Provider {
        wait().await;
        activate(data, id, version)?;
    }
    Ok(())
}

/// What the server is told: installed items, and those being installed or failed.
pub fn report(data: &DataDir, shared: &Shared, kind: Kind) -> Vec<Value> {
    let entry = |id: &str, version: &str, state: &str| json!({ kind.id_field(): id, "version": version, "state": state });
    let mut list: Vec<Value> = installed(data, kind)
        .iter()
        .map(|(id, version)| entry(id, version, "installed"))
        .collect();
    for ((found, id, version), failure) in shared.installs() {
        if found == kind {
            let state = if failure.is_some() {
                "failed"
            } else {
                "installing"
            };
            let mut value = entry(&id, &version, state);
            if let Some(failure) = failure {
                value["error"] = json!(failure.0);
            } else if let Some((done, total)) = shared.progress.downloading() {
                value["doneBytes"] = json!(done);
                value["totalBytes"] = json!(total);
            }
            list.push(value);
        }
    }
    list
}

struct Reconciliation<'a> {
    data: &'a DataDir,
    shared: &'a Shared,
    store: &'a Store,
    client: Client,
}

impl Reconciliation<'_> {
    /// Brings this computer to the wanted configuration, one item after another.
    async fn apply(&self, wanted: &Value) -> Result<(), crate::store::Error> {
        let revision = wanted["revision"].as_u64().unwrap_or(0).to_string();
        // A new revision gives every failed item another chance.
        if self.store.get("install_revision")?.as_deref() != Some(&revision) {
            self.shared.forget_installs();
            self.store.set("install_revision", &revision)?;
        }
        let idle = || workspace::pending(self.data).is_empty();
        let mut complete = true;
        for (kind, field) in [(Kind::Provider, "providers"), (Kind::Model, "models")] {
            for manifest in wanted[field].as_array().into_iter().flatten() {
                let id = kind.manifest_id(manifest).to_owned();
                let version = manifest["version"].as_str().unwrap_or_default().to_owned();
                let key = (kind, id.clone(), version.clone());
                if self
                    .shared
                    .install_failure(&key)
                    .is_some_and(Failure::is_final)
                {
                    complete = false;
                    continue;
                }
                let new = !installed(self.data, kind)
                    .iter()
                    .any(|(i, v)| *i == id && *v == version);
                if new {
                    self.shared.set_install(key.clone(), None);
                }
                let progress = self.shared.progress.clone();
                let mut work = std::pin::pin!(install(
                    self.data,
                    &self.client,
                    kind,
                    manifest,
                    &idle,
                    &progress
                ));
                let mut tick = tokio::time::interval(PROGRESS_EVERY);
                tick.tick().await;
                let outcome = loop {
                    tokio::select! {
                        outcome = &mut work => break outcome,
                        // Tells the server how far a long download got.
                        _ = tick.tick() => self.shared.sync_hint.notify_one(),
                    }
                };
                match outcome {
                    Ok(()) => {
                        self.shared.clear_install(&key);
                        if new {
                            self.note(&format!("installed {id} {version}"));
                        }
                    }
                    Err(failure) => {
                        complete = false;
                        self.shared.set_install(key, Some(failure));
                        self.note(&format!("installation of {id} {version}: {}", failure.0));
                    }
                }
                self.shared.sync_hint.notify_one();
            }
        }
        if complete && self.store.get("applied_revision")?.as_deref() != Some(&revision) {
            self.store.set("applied_revision", &revision)?;
            self.note(&format!("configuration {revision} applied"));
            self.shared.sync_hint.notify_one();
        }
        Ok(())
    }

    fn note(&self, message: &str) {
        log::write(&self.data.logs(), message);
    }
}

/// Follows the configuration for as long as the agent runs. A job never starts
/// a download: only this loop does.
pub async fn run(data: &DataDir, shared: &Shared) -> Result<(), crate::store::Error> {
    let store = Store::open(&data.database())?;
    let Ok(client) = client() else {
        return Ok(());
    };
    let work = Reconciliation {
        data,
        shared,
        store: &store,
        client,
    };
    loop {
        if shared.get() == State::Online
            && let Some(api) = Api::load(data, &store)
            && let Ok(wanted) = api.deployment().await
        {
            work.apply(&wanted).await?;
            shared.set_offers(&wanted["operations"]);
        }
        tokio::select! {
            () = sleep(POLL) => {}
            () = shared.config_hint.notified() => {}
        }
    }
}

/// The checksum of bytes, as manifests write it.
pub fn checksum(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

#[cfg(test)]
mod tests;
