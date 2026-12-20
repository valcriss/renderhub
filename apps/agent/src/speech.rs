//! Speaks with Qwen3-TTS or Chatterbox in the voice of a recording. A process of its own for
//! each job, ended with it: the video memory is free afterwards. The text goes
//! through a file, never through a command line.
use crate::data::DataDir;
use crate::installer::{self, Kind};
use crate::link::Shared;
use crate::provider::{Execution, Output, Provider, ProviderError, Running};
use crate::{win, workspace};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

pub const PROVIDERS: [&str; 2] = ["qwen3tts", "chatterbox"];
/// The input the server adds to a speech job.
const REFERENCE: &str = "voice.reference";
const RUNNER: &str = include_str!("speech/runner.py");

const INVALID: ProviderError = error("VALIDATION_ERROR", false);
const UNAVAILABLE: ProviderError = error("PROVIDER_UNAVAILABLE", true);
const CRASH: ProviderError = error("PROVIDER_CRASH", true);
const MEMORY: ProviderError = error("RESOURCE_EXHAUSTED", true);
const MISSING: ProviderError = error("MODEL_MISSING", false);
const INTERNAL: ProviderError = error("INTERNAL_ERROR", true);

const fn error(code: &'static str, retryable: bool) -> ProviderError {
    ProviderError { code, retryable }
}

pub struct Speech {
    data: DataDir,
    shared: Shared,
}

impl Speech {
    pub fn new(data: DataDir, shared: Shared) -> Self {
        Self { data, shared }
    }

    fn root(&self, provider: &str) -> Option<PathBuf> {
        let version = installer::active(&self.data, provider)?;
        installer::directory(&self.data, Kind::Provider, provider, &version)
    }

    fn locate(&self, definition: &Value) -> Result<(PathBuf, PathBuf), ProviderError> {
        let provider = definition["providerId"]
            .as_str()
            .filter(|id| PROVIDERS.contains(id))
            .ok_or(INVALID)?;
        let root = self.root(provider).ok_or(UNAVAILABLE)?;
        let python = root.join("env").join("Scripts").join("python.exe");
        if !python.is_file() {
            return Err(UNAVAILABLE);
        }
        let models = installer::models(&self.data, &definition["models"]).ok_or(MISSING)?;
        Ok((python, models.into_iter().next().ok_or(MISSING)?))
    }
}

impl Provider for Speech {
    fn operations(&self) -> Vec<String> {
        self.shared
            .offers()
            .iter()
            .filter(|offer| {
                PROVIDERS
                    .iter()
                    .any(|id| offer["providerId"] == *id && self.root(id).is_some())
            })
            .filter(|offer| installer::models(&self.data, &offer["models"]).is_some())
            .filter_map(|offer| offer["operation"].as_str().map(str::to_owned))
            .collect()
    }

    fn execute<'a>(&'a self, execution: &'a Execution) -> Running<'a> {
        Box::pin(async move {
            let (python, model) = self.locate(&execution.definition)?;
            let provider = execution.definition["providerId"].as_str().ok_or(INVALID)?;
            let log = self.data.logs().join(format!("{provider}.log"));
            run(&python, &model, execution, &log).await
        })
    }
}

/// Writes what the runner needs in `work` and names the result it must produce.
fn prepare(
    execution: &Execution,
    model: &Path,
    work: &Path,
) -> Result<(PathBuf, Output), ProviderError> {
    let definition = &execution.definition;
    let voice = &definition["voice"];
    let segments = voice["segments"].as_array().filter(|list| !list.is_empty());
    let (Some(segments), Some(transcript), Some(seed)) = (
        segments,
        voice["referenceText"].as_str(),
        voice["seed"].as_u64(),
    ) else {
        return Err(INVALID);
    };
    let language = match voice["language"].as_str() {
        Some("fr") => "French",
        _ => return Err(INVALID),
    };
    let recording = execution
        .inputs
        .iter()
        .find(|input| input.name == REFERENCE)
        .ok_or(INVALID)?;
    let extension = match recording.content_type.as_str() {
        "audio/wav" => "wav",
        "audio/mpeg" => "mp3",
        "audio/flac" => "flac",
        "audio/ogg" => "ogg",
        _ => return Err(INVALID),
    };
    let reference = work.join(format!("reference.{extension}"));
    std::fs::copy(&recording.path, &reference).map_err(|_| INTERNAL)?;

    let name = definition["output"].as_str().ok_or(INTERNAL)?;
    let file = format!("{name}.wav");
    if definition["contentType"] != "audio/wav" || !workspace::plain_name(&file) {
        return Err(INTERNAL);
    }
    let request = json!({
        "provider": definition["providerId"],
        "model": model,
        "reference": reference,
        "referenceText": transcript,
        "language": language,
        "segments": segments,
        "seed": seed,
        "output": execution.outputs.join(&file),
    });
    let path = work.join("request.json");
    std::fs::write(&path, request.to_string()).map_err(|_| INTERNAL)?;
    Ok((
        path,
        Output {
            output_name: name.to_owned(),
            file,
            content_type: "audio/wav".to_owned(),
        },
    ))
}

async fn run(
    python: &Path,
    model: &Path,
    execution: &Execution,
    log: &Path,
) -> Result<Vec<Output>, ProviderError> {
    let work = execution.outputs.parent().ok_or(INTERNAL)?.join("speech");
    std::fs::create_dir_all(&work).map_err(|_| INTERNAL)?;
    let (request, output) = prepare(execution, model, &work)?;
    let script = work.join("runner.py");
    std::fs::write(&script, RUNNER).map_err(|_| INTERNAL)?;
    // The log of the last job only.
    let file = std::fs::File::create(log).map_err(|_| INTERNAL)?;

    let mut command = Command::new(python);
    command
        .arg("-I")
        .args(["-X", "utf8"])
        .arg(&script)
        .arg(&request)
        .current_dir(&work)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(file)
        .kill_on_drop(true)
        // No console window for the background agent.
        .creation_flags(0x0800_0000);
    // Downloads are the business of the installer, never of a job.
    command.env("HF_HUB_OFFLINE", "1");
    let mut child = command.spawn().map_err(|_| UNAVAILABLE)?;
    // A virtual environment starts a second process: both end with the job.
    let _group = win::Group::holding(child.raw_handle().ok_or(CRASH)?).map_err(|_| INTERNAL)?;
    let mut lines = BufReader::new(child.stdout.take().ok_or(INTERNAL)?).lines();
    // Libraries print too: only the progress lines of the runner are read.
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(value) = line
            .strip_prefix("progress ")
            .and_then(|v| v.parse::<u8>().ok())
        {
            execution.progress.store(value.min(99), Ordering::Relaxed);
        }
    }
    match child.wait().await.map_err(|_| CRASH)?.code() {
        Some(0) if execution.outputs.join(&output.file).is_file() => Ok(vec![output]),
        Some(3) => Err(MEMORY),
        Some(4) => Err(INVALID),
        _ => Err(CRASH),
    }
}

#[cfg(test)]
mod tests;
