//! Runs one approved ComfyUI workflow. A process of its own for each job, on the
//! loopback interface: stopping it frees the video memory and ends a cancelled job.
//! A value of the client only replaces a literal named by the mapping.
use crate::data::DataDir;
use crate::installer::{self, Kind};
use crate::link::Shared;
use crate::provider::{Execution, Output, Provider, ProviderError, Running};
use crate::{win, workspace};
use reqwest::Client;
use serde_json::{Value, json};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::process::{Child, Command};
use tokio::time::{Instant, sleep};

pub const PROVIDER: &str = "comfyui";
const START_LIMIT: Duration = Duration::from_secs(300);
const POLL: Duration = Duration::from_millis(500);

const INVALID: ProviderError = error("VALIDATION_ERROR", false);
const UNAVAILABLE: ProviderError = error("PROVIDER_UNAVAILABLE", true);
const CRASH: ProviderError = error("PROVIDER_CRASH", true);
const MEMORY: ProviderError = error("RESOURCE_EXHAUSTED", true);
const MISSING: ProviderError = error("MODEL_MISSING", false);
const INTERNAL: ProviderError = error("INTERNAL_ERROR", true);

const fn error(code: &'static str, retryable: bool) -> ProviderError {
    ProviderError { code, retryable }
}

/// Where an installed ComfyUI and the models of a job are.
pub struct Launch {
    pub python: PathBuf,
    pub main: PathBuf,
    /// One directory per model, each laid out as ComfyUI expects (`checkpoints/...`).
    pub models: Vec<PathBuf>,
}

pub struct ComfyUi {
    data: DataDir,
    shared: Shared,
}

impl ComfyUi {
    pub fn new(data: DataDir, shared: Shared) -> Self {
        Self { data, shared }
    }

    fn model_directories(&self, models: &Value) -> Option<Vec<PathBuf>> {
        models
            .as_array()?
            .iter()
            .map(|model| {
                let id = model["modelId"].as_str()?;
                let version = model["version"].as_str()?;
                let directory = installer::directory(&self.data, Kind::Model, id, version)?;
                directory
                    .join("installed.json")
                    .is_file()
                    .then_some(directory)
            })
            .collect()
    }

    fn root(&self) -> Option<PathBuf> {
        let version = installer::active(&self.data, PROVIDER)?;
        installer::directory(&self.data, Kind::Provider, PROVIDER, &version)
    }

    fn locate(&self, definition: &Value) -> Result<Launch, ProviderError> {
        let root = self.root().ok_or(UNAVAILABLE)?;
        let python = root.join("env").join("Scripts").join("python.exe");
        // A source archive unpacks into a folder of its own.
        let main = std::iter::once(root.clone())
            .chain(
                std::fs::read_dir(&root)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|entry| entry.path()),
            )
            .map(|directory| directory.join("main.py"))
            .find(|path| path.is_file())
            .ok_or(UNAVAILABLE)?;
        if !python.is_file() {
            return Err(UNAVAILABLE);
        }
        let models = self
            .model_directories(&definition["models"])
            .ok_or(MISSING)?;
        Ok(Launch {
            python,
            main,
            models,
        })
    }
}

impl Provider for ComfyUi {
    /// What the server offers that this computer can run now.
    fn operations(&self) -> Vec<String> {
        if self.root().is_none() {
            return Vec::new();
        }
        self.shared
            .offers()
            .iter()
            .filter(|offer| offer["providerId"] == PROVIDER)
            .filter(|offer| self.model_directories(&offer["models"]).is_some())
            .filter_map(|offer| offer["operation"].as_str().map(str::to_owned))
            .collect()
    }

    fn execute<'a>(&'a self, execution: &'a Execution) -> Running<'a> {
        Box::pin(async move {
            let launch = self.locate(&execution.definition)?;
            run(&launch, execution, &self.data.logs().join("comfyui.log")).await
        })
    }
}

/// The workflow of the operation with the values of this job written in.
fn prepare(execution: &Execution, inputs: &Path) -> Result<Value, ProviderError> {
    let definition = &execution.definition;
    let mut workflow = definition["workflow"].clone();
    for entry in definition["mapping"].as_array().into_iter().flatten() {
        let (Some(parameter), Some(node), Some(input)) = (
            entry["parameter"].as_str(),
            entry["nodeId"].as_str(),
            entry["input"].as_str(),
        ) else {
            return Err(INVALID);
        };
        let file = execution.inputs.iter().position(|f| f.name == parameter);
        let value = if let Some(index) = file {
            let extension = match execution.inputs[index].content_type.as_str() {
                "image/png" => "png",
                "image/jpeg" => "jpg",
                "image/webp" => "webp",
                "video/mp4" => "mp4",
                _ => return Err(INVALID),
            };
            let name = format!("input-{index}.{extension}");
            std::fs::copy(&execution.inputs[index].path, inputs.join(&name))
                .map_err(|_| INTERNAL)?;
            json!(name)
        } else {
            match execution.parameters.get(parameter) {
                // Left to the value of the workflow.
                None => continue,
                Some(value) if value.is_array() || value.is_object() => return Err(INVALID),
                Some(value) => value.clone(),
            }
        };
        let target = workflow
            .get_mut(node)
            .and_then(|node| node.get_mut("inputs"))
            .and_then(|inputs| inputs.get_mut(input))
            .filter(|target| !target.is_array() && !target.is_object())
            .ok_or(INVALID)?;
        *target = value;
    }
    Ok(workflow)
}

fn command(
    launch: &Launch,
    work: &Path,
    port: u16,
    log: std::fs::File,
) -> std::io::Result<Command> {
    let mut paths = String::new();
    for (index, models) in launch.models.iter().enumerate() {
        // A JSON string is a valid YAML string.
        let base = json!(models.to_string_lossy());
        paths.push_str(&format!("model{index}:\n  base_path: {base}\n"));
        for kind in [
            "checkpoints",
            "clip_vision",
            "diffusion_models",
            "frame_interpolation",
            "latent_upscale_models",
            "loras",
            "text_encoders",
            "upscale_models",
            "vae",
        ] {
            paths.push_str(&format!("  {kind}: {kind}\n"));
        }
    }
    let config = work.join("models.yaml");
    std::fs::write(&config, paths)?;

    let mut command = Command::new(&launch.python);
    command
        .arg("-s")
        .arg(&launch.main)
        .args(["--listen", "127.0.0.1", "--port", &port.to_string()])
        // No code but ComfyUI itself, and no call to a paid service.
        .args(["--disable-all-custom-nodes", "--disable-api-nodes"])
        .args([
            "--disable-auto-launch",
            "--database-url",
            "sqlite:///:memory:",
        ]);
    for (option, folder) in [
        ("--input-directory", "in"),
        ("--output-directory", "out"),
        ("--temp-directory", "temp"),
        ("--user-directory", "user"),
    ] {
        command.arg(option).arg(work.join(folder));
    }
    command
        .arg("--extra-model-paths-config")
        .arg(config)
        .current_dir(work)
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .kill_on_drop(true)
        // No console window for the background agent.
        .creation_flags(0x0800_0000);
    // Nothing of the personal Python settings of the user applies.
    for name in ["PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP"] {
        command.env_remove(name);
    }
    // Downloads are the business of the installer, never of a job.
    command.env("HF_HUB_OFFLINE", "1");
    Ok(command)
}

pub(crate) async fn run(
    launch: &Launch,
    execution: &Execution,
    log: &Path,
) -> Result<Vec<Output>, ProviderError> {
    let work = execution.outputs.parent().ok_or(INTERNAL)?.join("comfyui");
    for folder in ["in", "out", "temp", "user"] {
        std::fs::create_dir_all(work.join(folder)).map_err(|_| INTERNAL)?;
    }
    let workflow = prepare(execution, &work.join("in"))?;
    // The port is free now; nothing reserves it until ComfyUI listens.
    let port = TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .map_err(|_| UNAVAILABLE)?
        .port();
    // The log of the last job only.
    let file = std::fs::File::create(log).map_err(|_| INTERNAL)?;
    let mut child = command(launch, &work, port, file)
        .and_then(|mut command| command.spawn())
        .map_err(|_| UNAVAILABLE)?;
    // A virtual environment starts a second process: both end with the job.
    let _group = win::Group::holding(child.raw_handle().ok_or(CRASH)?).map_err(|_| INTERNAL)?;
    let base = format!("http://127.0.0.1:{port}");
    let outcome = drive(&base, &workflow, &work.join("out"), execution, &mut child).await;
    let _ = child.kill().await;
    outcome
}

fn alive(child: &mut Child) -> bool {
    matches!(child.try_wait(), Ok(None))
}

async fn drive(
    base: &str,
    workflow: &Value,
    produced: &Path,
    execution: &Execution,
    child: &mut Child,
) -> Result<Vec<Output>, ProviderError> {
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| INTERNAL)?;
    let started = Instant::now();
    let ready = format!("{base}/system_stats");
    while !client
        .get(&ready)
        .send()
        .await
        .is_ok_and(|answer| answer.status().is_success())
    {
        if !alive(child) {
            return Err(CRASH);
        }
        if started.elapsed() > START_LIMIT {
            return Err(UNAVAILABLE);
        }
        sleep(POLL).await;
    }
    let history = follow(&client, base, workflow, execution, || alive(child)).await?;
    collect(&history, produced, execution)
}

/// Submits the workflow and waits for its history entry.
async fn follow(
    client: &Client,
    base: &str,
    workflow: &Value,
    execution: &Execution,
    mut alive: impl FnMut() -> bool,
) -> Result<Value, ProviderError> {
    let answer = client
        .post(format!("{base}/prompt"))
        .json(&json!({ "prompt": workflow }))
        .send()
        .await
        .map_err(|_| CRASH)?;
    let accepted = answer.status().is_success();
    let body: Value = answer.json().await.map_err(|_| CRASH)?;
    if !accepted {
        // A file name ComfyUI does not know is a model that is not there.
        let missing = body.to_string().contains("value_not_in_list");
        return Err(if missing { MISSING } else { INVALID });
    }
    let id = body["prompt_id"]
        .as_str()
        .filter(|id| workspace::plain_name(id))
        .ok_or(CRASH)?;
    execution.progress.store(10, Ordering::Relaxed);
    loop {
        let answer = client.get(format!("{base}/history/{id}")).send().await;
        match answer {
            Ok(answer) => {
                let mut history: Value = answer.json().await.map_err(|_| CRASH)?;
                if history[id].is_object() {
                    return Ok(history[id].take());
                }
            }
            // Loading a model can keep ComfyUI from answering for a while.
            Err(_) if alive() => {}
            Err(_) => return Err(CRASH),
        }
        if !alive() {
            return Err(CRASH);
        }
        sleep(POLL).await;
    }
}

/// The first file the workflow saved, of the type the operation declares. ComfyUI
/// lists videos with the images.
fn collect(
    history: &Value,
    produced: &Path,
    execution: &Execution,
) -> Result<Vec<Output>, ProviderError> {
    if history["status"]["status_str"] == "error" {
        let detail = history["status"]["messages"].to_string().to_lowercase();
        let memory = detail.contains("out of memory") || detail.contains("outofmemory");
        return Err(if memory { MEMORY } else { INTERNAL });
    }
    let output = execution.definition["output"].as_str().ok_or(INTERNAL)?;
    let content_type = execution.definition["contentType"]
        .as_str()
        .ok_or(INTERNAL)?;
    let extension = match content_type {
        "image/png" => "png",
        "video/mp4" => "mp4",
        _ => return Err(INTERNAL),
    };
    let suffix = format!(".{extension}");
    let name = history["outputs"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(_, node)| node["images"].as_array())
        .flatten()
        .filter(|image| image["type"] == "output" && image["subfolder"] == "")
        .find_map(|image| image["filename"].as_str())
        .filter(|name| workspace::plain_name(name) && name.ends_with(&suffix))
        .ok_or(INTERNAL)?;
    let file = format!("{output}.{extension}");
    if !workspace::plain_name(&file) {
        return Err(INTERNAL);
    }
    std::fs::rename(produced.join(name), execution.outputs.join(&file)).map_err(|_| INTERNAL)?;
    Ok(vec![Output {
        output_name: output.to_owned(),
        file,
        content_type: content_type.to_owned(),
    }])
}

#[cfg(test)]
mod tests;
