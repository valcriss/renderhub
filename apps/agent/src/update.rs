//! The update of this agent, asked by the server: signed by the key of the project,
//! downloaded once no job runs, then installed by a copy of this program that can
//! stop it, swap the files and come back to the former version.
use crate::data::DataDir;
use crate::link::Shared;
use crate::store::Store;
use crate::{VERSION, autostart, log, workspace};
use renderhub_update::{Agent, Applied, Outcome, Places};
use serde_json::{Value, json};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

/// The public key of the releases, in hexadecimal. Empty: this build takes no update.
const PUBLIC_KEY: &str = match option_env!("RENDERHUB_UPDATE_KEY") {
    Some(key) => key,
    None => include_str!("../release-key.pub"),
};
const RUN_ONCE: &str = r"Software\Microsoft\Windows\CurrentVersion\RunOnce";
const RECOVERY: &str = "RenderHubAgentRecover";
const ATTEMPTED: &str = "update_attempted";
const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

fn directory(data: &DataDir) -> PathBuf {
    data.root().join("updates")
}

fn report_path(data: &DataDir) -> PathBuf {
    directory(data).join("report.json")
}

/// Kept on disk until the server has it: the updater writes one while no agent runs.
fn report(data: &DataDir, deployment: &str, state: &str, error: Option<&str>) {
    let mut value = json!({ "deploymentId": deployment, "state": state });
    if let Some(error) = error {
        value["error"] = json!(error);
    }
    let written = std::fs::create_dir_all(directory(data))
        .and_then(|()| std::fs::write(report_path(data), value.to_string()));
    if let Err(error) = written {
        log::write(&data.logs(), &format!("update report not written: {error}"));
    }
}

pub(crate) fn report_to_send(data: &DataDir) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(report_path(data)).ok()?).ok()
}

pub(crate) fn report_sent(data: &DataDir, sent: &Value) {
    if report_to_send(data).as_ref() == Some(sent) {
        let _ = std::fs::remove_file(report_path(data));
    }
}

pub(crate) fn in_progress(data: &DataDir) -> bool {
    renderhub_update::in_progress(&directory(data))
}

/// A link of the server: encrypted, or on this computer.
fn allowed(link: &str) -> bool {
    reqwest::Url::parse(link).is_ok_and(|url| {
        url.scheme() == "https"
            || (url.scheme() == "http"
                && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
    })
}

async fn fetch(link: &str, size: u64, target: &Path) -> Result<(), String> {
    if !allowed(link) {
        return Err("the link of a program is not encrypted".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| error.to_string())?;
    // The errors carry the signed link: only their nature is kept.
    let failed = |error: reqwest::Error| error.without_url().to_string();
    let mut answer = client.get(link).send().await.map_err(failed)?;
    if !answer.status().is_success() {
        return Err(format!("the storage answered {}", answer.status()));
    }
    let mut content = Vec::new();
    while let Some(part) = answer.chunk().await.map_err(failed)? {
        if content.len() as u64 + part.len() as u64 > size {
            return Err("a program is larger than announced".into());
        }
        content.extend_from_slice(&part);
    }
    std::fs::write(target, content).map_err(|error| error.to_string())
}

/// Puts the release asked by the server on disk, once its signature and version are sure.
async fn stage(data: &DataDir, offer: &Value) -> Result<PathBuf, (&'static str, String)> {
    let key = PUBLIC_KEY.trim();
    if key.is_empty() {
        return Err(("UPDATE_KEY_MISSING", "this build takes no update".into()));
    }
    let text = |name: &str| offer[name].as_str().unwrap_or_default();
    let (manifest, signature) = (text("manifest"), text("signature"));
    let release = renderhub_update::verify_manifest(manifest.as_bytes(), signature, key)
        .map_err(|error| ("UPDATE_SIGNATURE", error))?;
    let newer =
        renderhub_update::version(&release.version).ok() > renderhub_update::version(VERSION).ok();
    if !newer {
        let message = format!("{} is not newer than {VERSION}", release.version);
        return Err(("UPDATE_NOT_NEWER", message));
    }
    // The version was parsed: it names a directory safely.
    let target = directory(data).join(format!("release-{}", release.version));
    let written = |error: std::io::Error| ("UPDATE_DOWNLOAD", error.to_string());
    std::fs::create_dir_all(&target).map_err(written)?;
    for (name, size, _) in &release.files {
        let link = offer["files"]
            .as_array()
            .and_then(|files| files.iter().find(|file| file["name"] == *name))
            .and_then(|file| file["url"].as_str())
            .unwrap_or_default();
        fetch(link, *size, &target.join(name))
            .await
            .map_err(|error| ("UPDATE_DOWNLOAD", error))?;
    }
    std::fs::write(target.join(renderhub_update::MANIFEST), manifest).map_err(written)?;
    std::fs::write(target.join(renderhub_update::SIGNATURE), signature).map_err(written)?;
    Ok(target)
}

/// Starts the copy of this program that installs the release.
fn launch(data: &DataDir, release: &Path, deployment: &str) -> std::io::Result<()> {
    let current = std::env::current_exe()?;
    let install = current
        .parent()
        .ok_or_else(|| std::io::Error::other("no directory"))?;
    let updater = directory(data).join("renderhub-updater.exe");
    std::fs::copy(install.join(renderhub_update::PROGRAMS[0]), &updater)?;
    Command::new(updater)
        .arg("--data-dir")
        .arg(data.root())
        .args(["update", "apply"])
        .arg(install)
        .arg(release)
        .arg(deployment)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .map(drop)
}

/// Waits for an update asked by the server, and hands it to the updater.
pub(crate) async fn run(data: &DataDir, shared: &Shared) {
    let mut handled = String::new();
    loop {
        tokio::select! {
            () = shared.update_hint.notified() => {}
            () = tokio::time::sleep(Duration::from_secs(5)) => {}
        }
        let Some(offer) = shared.update() else {
            continue;
        };
        let deployment = offer["deploymentId"].as_str().unwrap_or_default();
        // The job in progress ends first; the server gives no other one meanwhile.
        if deployment.is_empty()
            || deployment == handled
            || in_progress(data)
            || !workspace::pending(data).is_empty()
        {
            continue;
        }
        let Ok(store) = Store::open(&data.database()) else {
            continue;
        };
        deployment.clone_into(&mut handled);
        // Never twice by itself: a version that breaks the agent would loop.
        if store.get(ATTEMPTED).ok().flatten().as_deref() == Some(deployment) {
            if report_to_send(data).is_none() {
                report(data, deployment, "failed", Some("UPDATE_INTERRUPTED"));
                shared.sync_hint.notify_one();
            }
            continue;
        }
        report(data, deployment, "downloading", None);
        shared.sync_hint.notify_one();
        let outcome = match stage(data, &offer).await {
            Ok(release) => {
                report(data, deployment, "installing", None);
                shared.sync_hint.notify_one();
                // Leaves the synchronisation the time to send it before the stop.
                tokio::time::sleep(Duration::from_secs(2)).await;
                store
                    .set(ATTEMPTED, deployment)
                    .map_err(|error| error.to_string())
                    .and_then(|()| {
                        launch(data, &release, deployment).map_err(|error| error.to_string())
                    })
                    .map_err(|error| ("UPDATE_LAUNCH", error))
            }
            Err(error) => Err(error),
        };
        if let Err((code, message)) = outcome {
            log::write(&data.logs(), &format!("update refused: {code}: {message}"));
            report(data, deployment, "failed", Some(code));
            shared.sync_hint.notify_one();
        }
    }
}

/// The installed agent, driven by its own commands.
struct Installed<'a> {
    data: &'a DataDir,
    program: PathBuf,
    deployment: &'a str,
}

impl Installed<'_> {
    fn command(&self, command: &str) -> Command {
        let mut built = Command::new(&self.program);
        built
            .arg("--data-dir")
            .arg(self.data.root())
            .arg(command)
            .stdin(Stdio::null());
        built
    }

    fn output(&self, command: &str) -> Outcome<String> {
        let output = self
            .command(command)
            .output()
            .map_err(|error| format!("{command}: {error}"))?;
        if !output.status.success() {
            return Err(format!("{command}: the agent answered {}", output.status));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }
}

impl Agent for Installed<'_> {
    fn installed_version(&self) -> Outcome<String> {
        let text = self.output("version")?;
        let number = text.split_whitespace().nth(1);
        number
            .map(str::to_owned)
            .ok_or_else(|| "no version".to_owned())
    }

    fn is_running(&self) -> Outcome<bool> {
        self.data.is_running().map_err(|error| error.to_string())
    }

    fn stop(&self) -> Outcome<()> {
        self.output("stop").map(drop)
    }

    fn start(&self) -> Outcome<()> {
        // Nothing is piped: the agent it leaves behind would keep the pipe open.
        let status = self
            .command("start")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|error| format!("start: {error}"))?;
        status
            .success()
            .then_some(())
            .ok_or_else(|| "the agent did not start".to_owned())
    }

    /// Up, and connected to the server.
    fn check_alive(&self) -> Outcome<()> {
        let mut connected = 0;
        for _ in 0..120 {
            std::thread::sleep(Duration::from_millis(500));
            if !self.is_running()? {
                return Err("the agent stopped just after its start".into());
            }
            let status = self.output("status")?;
            let online = ["link: online", "link: version_mismatch"]
                .iter()
                .any(|line| status.contains(line));
            connected = if online { connected + 1 } else { 0 };
            if connected == 10 {
                return Ok(());
            }
        }
        Err("the agent does not reach the server".into())
    }

    // Under the lock: the agent started meanwhile reads it once the update is over.
    fn finished(&self, result: &Outcome<Applied>) {
        match result {
            // The server sees the version: there is nothing to say.
            Ok(Applied::Updated(number)) => {
                log::write(&self.data.logs(), &format!("updated to {number}"));
                let _ = std::fs::remove_file(report_path(self.data));
            }
            Ok(Applied::RolledBack(reason)) => {
                log::write(&self.data.logs(), &format!("update rolled back: {reason}"));
                report(
                    self.data,
                    self.deployment,
                    "rolled_back",
                    Some("UPDATE_ROLLED_BACK"),
                );
            }
            Err(error) => {
                log::write(&self.data.logs(), &format!("update failed: {error}"));
                report(self.data, self.deployment, "failed", Some("UPDATE_FAILED"));
            }
        }
    }
}

fn with_places<T>(data: &DataDir, install: &Path, work: impl FnOnce(&Places) -> T) -> T {
    let (state, updates) = (data.root().join("agent"), directory(data));
    work(&Places {
        install,
        state: &state,
        updates: &updates,
    })
}

/// Run by the copy of the program. A logoff in the middle is undone at the next logon.
pub fn apply(data: &DataDir, install: &Path, release: &Path, deployment: &str) -> Outcome<()> {
    let agent = Installed {
        data,
        program: install.join(renderhub_update::PROGRAMS[0]),
        deployment,
    };
    let updater = std::env::current_exe().map_err(|error| error.to_string())?;
    let recovery = format!(
        "{} update recover \"{}\"",
        autostart::command(&updater, data.root()),
        install.display()
    );
    autostart::set(RUN_ONCE, RECOVERY, &recovery).map_err(|error| error.to_string())?;
    let result = with_places(data, install, |places| {
        renderhub_update::apply(places, release, PUBLIC_KEY.trim(), &agent)
    });
    let _ = autostart::remove(RUN_ONCE, RECOVERY);
    // Refused before anything changed: the agent may have been left running or not.
    if let Err(error) = &result {
        agent.finished(&Err(error.clone()));
        if !agent.is_running()? {
            agent.start()?;
        }
    }
    let _ = std::fs::remove_dir_all(release);
    result.map(drop)
}

pub fn recover(data: &DataDir, install: &Path) -> Outcome<bool> {
    let agent = Installed {
        data,
        program: install.join(renderhub_update::PROGRAMS[0]),
        deployment: "",
    };
    with_places(data, install, |places| {
        renderhub_update::recover(places, &agent)
    })
}
