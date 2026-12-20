//! Transcribes French speech with Whisper, to a text or to subtitles. A process
//! of its own for each job, ended with it: the video memory is free afterwards.
use crate::data::DataDir;
use crate::installer::{self, Kind};
use crate::link::Shared;
use crate::provider::{Execution, Output, Provider, ProviderError, Running};
use crate::win;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

mod subtitles;

pub const PROVIDER: &str = "whisper";
/// The input both operations declare.
const AUDIO: &str = "audio";
const RUNNER: &str = include_str!("transcribe/runner.py");

const INVALID: ProviderError = error("VALIDATION_ERROR", false);
const UNAVAILABLE: ProviderError = error("PROVIDER_UNAVAILABLE", true);
const CRASH: ProviderError = error("PROVIDER_CRASH", true);
const MEMORY: ProviderError = error("RESOURCE_EXHAUSTED", true);
const MISSING: ProviderError = error("MODEL_MISSING", false);
const INTERNAL: ProviderError = error("INTERNAL_ERROR", true);

const fn error(code: &'static str, retryable: bool) -> ProviderError {
    ProviderError { code, retryable }
}

/// The closed list: what each operation writes.
#[derive(Debug, Clone, Copy)]
enum Action {
    Transcript,
    Subtitles,
}

impl Action {
    fn of(operation: &str) -> Option<Self> {
        match operation.split('@').next()? {
            "whisper.transcribe" => Some(Self::Transcript),
            "whisper.generate-subtitles" => Some(Self::Subtitles),
            _ => None,
        }
    }
}

pub struct Transcribe {
    data: DataDir,
    shared: Shared,
}

impl Transcribe {
    pub fn new(data: DataDir, shared: Shared) -> Self {
        Self { data, shared }
    }

    fn root(&self) -> Option<PathBuf> {
        let version = installer::active(&self.data, PROVIDER)?;
        installer::directory(&self.data, Kind::Provider, PROVIDER, &version)
    }

    fn locate(&self, definition: &Value) -> Result<(PathBuf, PathBuf), ProviderError> {
        let root = self.root().ok_or(UNAVAILABLE)?;
        let python = root.join("env").join("Scripts").join("python.exe");
        if !python.is_file() {
            return Err(UNAVAILABLE);
        }
        let models = installer::models(&self.data, &definition["models"]).ok_or(MISSING)?;
        Ok((python, models.into_iter().next().ok_or(MISSING)?))
    }
}

impl Provider for Transcribe {
    fn operations(&self) -> Vec<String> {
        if self.root().is_none() {
            return Vec::new();
        }
        self.shared
            .offers()
            .iter()
            .filter(|offer| offer["providerId"] == PROVIDER)
            .filter(|offer| installer::models(&self.data, &offer["models"]).is_some())
            .filter_map(|offer| offer["operation"].as_str().map(str::to_owned))
            .filter(|operation| Action::of(operation).is_some())
            .collect()
    }

    fn execute<'a>(&'a self, execution: &'a Execution) -> Running<'a> {
        Box::pin(async move {
            let (python, model) = self.locate(&execution.definition)?;
            let log = self.data.logs().join("whisper.log");
            run(&python, &model, execution, &log).await
        })
    }
}

/// Writes what the runner needs in `work`; returns it with the file it must write.
fn prepare(
    execution: &Execution,
    model: &Path,
    work: &Path,
) -> Result<(PathBuf, PathBuf), ProviderError> {
    let recording = execution
        .inputs
        .iter()
        .find(|input| input.name == AUDIO)
        .ok_or(INVALID)?;
    let extension = match recording.content_type.as_str() {
        "audio/wav" => "wav",
        "audio/mpeg" => "mp3",
        "audio/flac" => "flac",
        "audio/ogg" => "ogg",
        _ => return Err(INVALID),
    };
    let audio = work.join(format!("audio.{extension}"));
    std::fs::copy(&recording.path, &audio).map_err(|_| INTERNAL)?;
    let heard = work.join("heard.json");
    let request = json!({ "model": model, "audio": audio, "output": heard });
    let path = work.join("request.json");
    std::fs::write(&path, request.to_string()).map_err(|_| INTERNAL)?;
    Ok((path, heard))
}

/// Turns what was heard into the results of the operation.
fn finish(action: Action, heard: &Value, outputs: &Path) -> Result<Vec<Output>, ProviderError> {
    let mut words = subtitles::words(heard);
    subtitles::snap(&mut words, heard);
    // Sound, but nothing said: an empty file would look like a success.
    if words.is_empty() {
        return Err(INVALID);
    }
    let files = match action {
        Action::Transcript => {
            let round = |seconds: f64| (seconds * 1000.0).round() / 1000.0;
            let list = |items: &[subtitles::Timed]| -> Vec<Value> {
                items
                    .iter()
                    .map(|item| json!({ "start": round(item.start), "end": round(item.end), "text": item.text }))
                    .collect()
            };
            let segments = subtitles::segments(&words);
            let text: Vec<&str> = segments.iter().map(|item| item.text.as_str()).collect();
            let transcript = json!({
                "language": "fr", "durationSeconds": heard["durationSeconds"], "text": text.join(" "),
                "segments": list(&segments), "words": list(&words),
            });
            vec![(
                "transcript",
                "json",
                "application/json",
                transcript.to_string(),
            )]
        }
        Action::Subtitles => {
            let cues = subtitles::cues(&words);
            vec![
                ("srt", "srt", "application/x-subrip", subtitles::srt(&cues)),
                ("vtt", "vtt", "text/vtt", subtitles::vtt(&cues)),
            ]
        }
    };
    files
        .into_iter()
        .map(|(name, extension, content_type, text)| {
            let file = format!("{name}.{extension}");
            std::fs::write(outputs.join(&file), text).map_err(|_| INTERNAL)?;
            Ok(Output {
                output_name: name.to_owned(),
                file,
                content_type: content_type.to_owned(),
            })
        })
        .collect()
}

async fn run(
    python: &Path,
    model: &Path,
    execution: &Execution,
    log: &Path,
) -> Result<Vec<Output>, ProviderError> {
    let action = Action::of(&execution.operation).ok_or(INTERNAL)?;
    let work = execution.outputs.parent().ok_or(INTERNAL)?.join("whisper");
    std::fs::create_dir_all(&work).map_err(|_| INTERNAL)?;
    let (request, heard) = prepare(execution, model, &work)?;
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
        Some(0) => {
            let text = std::fs::read(&heard).map_err(|_| CRASH)?;
            let heard = serde_json::from_slice(&text).map_err(|_| CRASH)?;
            finish(action, &heard, &execution.outputs)
        }
        Some(3) => Err(MEMORY),
        Some(4) => Err(INVALID),
        _ => Err(CRASH),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_two_known_operations_write_their_files() {
        assert!(Action::of("whisper.translate@1.0.0").is_none());
        let outputs =
            std::env::temp_dir().join(format!("renderhub-whisper-{}", std::process::id()));
        std::fs::create_dir_all(&outputs).unwrap();
        let heard = json!({ "durationSeconds": 2.0, "pauses": [], "regions": [
            { "start": 0.0, "end": 2.0, "chunks": [{ "text": " Bonjour.", "timestamp": [0.1, 0.8] }] },
        ] });
        let action = Action::of("whisper.transcribe@1.0.0").unwrap();
        let written = finish(action, &heard, &outputs).unwrap();
        assert_eq!(written[0].file, "transcript.json");
        let text = std::fs::read(outputs.join("transcript.json")).unwrap();
        let transcript: Value = serde_json::from_slice(&text).unwrap();
        assert_eq!(transcript["text"], "Bonjour.");
        assert_eq!(transcript["words"][0]["start"], 0.1);

        let action = Action::of("whisper.generate-subtitles@1.0.0").unwrap();
        let written = finish(action, &heard, &outputs).unwrap();
        let names: Vec<&str> = written.iter().map(|o| o.output_name.as_str()).collect();
        assert_eq!(names, ["srt", "vtt"]);
        assert!(outputs.join("srt.srt").is_file());

        let nothing = json!({ "regions": [] });
        assert_eq!(
            finish(action, &nothing, &outputs).err().unwrap().code,
            "VALIDATION_ERROR"
        );
        std::fs::remove_dir_all(&outputs).unwrap();
    }
}
