//! Renders a composition with Remotion. A process of its own for each job, ended
//! with it, browser included. The composition is read as data by the components
//! of this agent: nothing in it becomes code, a path or an address.
use crate::data::DataDir;
use crate::installer::{self, Kind};
use crate::link::Shared;
use crate::provider::{Execution, Output, Provider, ProviderError, Running};
use crate::store::Store;
use crate::{governor, log, win, workspace};
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

pub const PROVIDER: &str = "remotion";
/// The input of the operation, and the prefix of those the server adds for the
/// media it names.
const COMPOSITION: &str = "composition";
const ASSET: &str = "asset:";
/// Written next to the installed packages, where Node finds them.
const SOURCES: [(&str, &str); 3] = [
    ("runner.mjs", include_str!("render/runner.mjs")),
    ("index.jsx", include_str!("render/index.jsx")),
    ("Declarative.jsx", include_str!("render/Declarative.jsx")),
];

const INVALID: ProviderError = error("VALIDATION_ERROR", false);
const UNAVAILABLE: ProviderError = error("PROVIDER_UNAVAILABLE", true);
const CRASH: ProviderError = error("PROVIDER_CRASH", true);
const MEMORY: ProviderError = error("RESOURCE_EXHAUSTED", true);
const INTERNAL: ProviderError = error("INTERNAL_ERROR", true);

const fn error(code: &'static str, retryable: bool) -> ProviderError {
    ProviderError { code, retryable }
}

pub struct Render {
    data: DataDir,
    shared: Shared,
}

struct Installation {
    root: PathBuf,
    node: PathBuf,
    browser: PathBuf,
}

impl Render {
    pub fn new(data: DataDir, shared: Shared) -> Self {
        Self { data, shared }
    }

    fn installation(&self) -> Option<Installation> {
        let version = installer::active(&self.data, PROVIDER)?;
        let root = installer::directory(&self.data, Kind::Provider, PROVIDER, &version)?;
        Some(Installation {
            node: installer::program(&root, "node")?,
            browser: installer::program(&root, "browser")?,
            root,
        })
    }
}

impl Provider for Render {
    fn operations(&self) -> Vec<String> {
        if self.installation().is_none() {
            return Vec::new();
        }
        self.shared
            .offers()
            .iter()
            .filter(|offer| offer["providerId"] == PROVIDER)
            .filter_map(|offer| offer["operation"].as_str().map(str::to_owned))
            .collect()
    }

    fn execute<'a>(&'a self, execution: &'a Execution) -> Running<'a> {
        Box::pin(async move {
            let installation = self.installation().ok_or(UNAVAILABLE)?;
            let log = self.data.logs().join("remotion.log");
            let concurrency = Store::open(&self.data.database())
                .ok()
                .and_then(|store| governor::setting(&store, "renderConcurrency"));
            run(&installation, execution, &log, concurrency).await
        })
    }
}

// The media the server accepts. Anything else is refused before it is opened.
fn extension(content_type: &str) -> Option<&'static str> {
    Some(match content_type {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "audio/wav" => "wav",
        "audio/mpeg" => "mp3",
        "audio/flac" => "flac",
        "audio/ogg" => "ogg",
        _ => return None,
    })
}

/// Gathers the media under names of our own and writes what the runner needs.
fn prepare(
    execution: &Execution,
    browser: &Path,
    work: &Path,
    concurrency: Option<u64>,
) -> Result<(Value, Output), ProviderError> {
    // Left by an interrupted try.
    let public = work.join("public");
    for stale in [&public, &work.join("bundle")] {
        let _ = std::fs::remove_dir_all(stale);
    }
    std::fs::create_dir_all(&public).map_err(|_| INTERNAL)?;
    std::fs::create_dir_all(work.join("temp")).map_err(|_| INTERNAL)?;
    let mut media = Map::new();
    let mut composition = None;
    for (index, input) in execution.inputs.iter().enumerate() {
        if input.name == COMPOSITION {
            composition = Some(&input.path);
        } else if let Some(id) = input.name.strip_prefix(ASSET) {
            let kind = extension(&input.content_type).ok_or(INVALID)?;
            let file = format!("asset-{index}.{kind}");
            std::fs::copy(&input.path, public.join(&file)).map_err(|_| INTERNAL)?;
            media.insert(id.to_owned(), Value::String(file));
        }
    }

    let name = execution.definition["output"].as_str().ok_or(INTERNAL)?;
    let file = format!("{name}.mp4");
    if execution.definition["contentType"] != "video/mp4" || !workspace::plain_name(&file) {
        return Err(INTERNAL);
    }
    // Only known values reach the runner. Older versions declare no parameter.
    let choice = |name: &str, allowed: &[&'static str], default: &'static str| match &execution
        .parameters[name]
    {
        Value::Null => Ok(default),
        value => allowed
            .iter()
            .find(|known| value == **known)
            .copied()
            .ok_or(INVALID),
    };
    let request = json!({
        "profile": choice("profile", &["preview", "standard", "high"], "standard")?,
        "encoder": choice("encoder", &["cpu", "auto"], "cpu")?,
        "concurrency": concurrency,
        "composition": composition.ok_or(INVALID)?,
        "media": media,
        "publicDir": public,
        "bundle": work.join("bundle"),
        "browser": browser,
        "output": execution.outputs.join(&file),
    });
    Ok((
        request,
        Output {
            output_name: name.to_owned(),
            file,
            content_type: "video/mp4".to_owned(),
        },
    ))
}

async fn run(
    installation: &Installation,
    execution: &Execution,
    log: &Path,
    concurrency: Option<u64>,
) -> Result<Vec<Output>, ProviderError> {
    let work = execution.outputs.parent().ok_or(INTERNAL)?.join("render");
    let (mut request, output) = prepare(execution, &installation.browser, &work, concurrency)?;
    let sources = installation.root.join("render");
    std::fs::create_dir_all(&sources).map_err(|_| INTERNAL)?;
    for (name, source) in SOURCES {
        std::fs::write(sources.join(name), source).map_err(|_| INTERNAL)?;
    }
    let path = work.join("request.json");
    loop {
        std::fs::write(&path, request.to_string()).map_err(|_| INTERNAL)?;
        match attempt(installation, execution, &sources, &path, &work, log).await? {
            Some(0) if execution.outputs.join(&output.file).is_file() => return Ok(vec![output]),
            Some(3) => return Err(MEMORY),
            Some(4) => return Err(INVALID),
            Some(5) if request["encoder"] != "cpu" => {
                // Said, so that a slower job is not a mystery.
                if let Some(logs) = log.parent() {
                    log::write(logs, "remotion: NVENC failed, encoded by the processor");
                }
                request["encoder"] = "cpu".into();
            }
            _ => return Err(CRASH),
        }
    }
}

/// One run of the runner, from a clean state: its exit code.
async fn attempt(
    installation: &Installation,
    execution: &Execution,
    sources: &Path,
    request: &Path,
    work: &Path,
    log: &Path,
) -> Result<Option<i32>, ProviderError> {
    let _ = std::fs::remove_dir_all(work.join("bundle"));
    // The log of the last run only.
    let file = std::fs::File::create(log).map_err(|_| INTERNAL)?;

    let mut command = Command::new(&installation.node);
    command
        .arg(sources.join("runner.mjs"))
        .arg(request)
        .current_dir(work)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(file)
        .kill_on_drop(true)
        // No console window for the background agent.
        .creation_flags(0x0800_0000);
    // Nothing of the personal Node settings of the user applies.
    command.env_remove("NODE_PATH").env_remove("NODE_OPTIONS");
    // Frames and audio pieces leave with the attempt.
    command
        .env("TEMP", work.join("temp"))
        .env("TMP", work.join("temp"));
    let mut child = command.spawn().map_err(|_| UNAVAILABLE)?;
    // Node starts a browser and encoders: all end with the job.
    let _group = win::Group::holding(child.raw_handle().ok_or(CRASH)?).map_err(|_| INTERNAL)?;
    let mut lines = BufReader::new(child.stdout.take().ok_or(INTERNAL)?).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(value) = line
            .strip_prefix("progress ")
            .and_then(|v| v.parse::<u8>().ok())
        {
            execution.progress.store(value.min(99), Ordering::Relaxed);
        }
    }
    Ok(child.wait().await.map_err(|_| CRASH)?.code())
}

#[cfg(test)]
mod tests;
