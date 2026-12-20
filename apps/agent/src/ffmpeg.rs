//! Converts and assembles media with FFmpeg. The operation id picks one of a
//! closed list of command lines; parameters only choose among the values written
//! here, and arguments are given one by one: there is no shell. Each input is
//! read with the format its type announces, never a guessed one, and from a file
//! only. What comes out is checked with ffprobe.
use crate::data::DataDir;
use crate::installer::{self, Kind};
use crate::link::Shared;
use crate::provider::{Execution, InputFile, Output, Provider, ProviderError, Running};
use crate::{win, workspace};
use serde_json::Value;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

pub const PROVIDER: &str = "ffmpeg";
const NO_WINDOW: u32 = 0x0800_0000;
/// Beyond these an input is refused before anything is decoded.
const MAX_SECONDS: f64 = 4.0 * 3600.0;
const MAX_PIXELS: u64 = 7680 * 4320;
const MAX_CLIPS: usize = 20;
const MAX_FRAMES: u64 = 100;

const INVALID: ProviderError = error("VALIDATION_ERROR", false);
const UNAVAILABLE: ProviderError = error("PROVIDER_UNAVAILABLE", true);
const CRASH: ProviderError = error("PROVIDER_CRASH", true);
const MEMORY: ProviderError = error("RESOURCE_EXHAUSTED", true);
const INTERNAL: ProviderError = error("INTERNAL_ERROR", true);

const fn error(code: &'static str, retryable: bool) -> ProviderError {
    ProviderError { code, retryable }
}

pub struct Ffmpeg {
    data: DataDir,
    shared: Shared,
}

/// The two programs of an installed version.
struct Tools {
    ffmpeg: PathBuf,
    ffprobe: PathBuf,
}

/// The archive unpacks into a folder named after the build.
fn tools(root: &Path) -> Option<Tools> {
    std::fs::read_dir(root.join("ffmpeg"))
        .ok()?
        .flatten()
        .map(|entry| entry.path().join("bin"))
        .map(|bin| Tools {
            ffmpeg: bin.join("ffmpeg.exe"),
            ffprobe: bin.join("ffprobe.exe"),
        })
        .find(|tools| tools.ffmpeg.is_file() && tools.ffprobe.is_file())
}

impl Ffmpeg {
    pub fn new(data: DataDir, shared: Shared) -> Self {
        Self { data, shared }
    }

    fn installation(&self) -> Option<Tools> {
        let version = installer::active(&self.data, PROVIDER)?;
        tools(&installer::directory(
            &self.data,
            Kind::Provider,
            PROVIDER,
            &version,
        )?)
    }
}

impl Provider for Ffmpeg {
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
            let tools = self.installation().ok_or(UNAVAILABLE)?;
            let log = self.data.logs().join("ffmpeg.log");
            run(&tools, execution, &log).await
        })
    }
}

/// How FFmpeg must read an input of this type.
fn demuxer(content_type: &str) -> Option<&'static str> {
    Some(match content_type {
        "video/mp4" => "mov",
        "video/webm" => "matroska",
        "audio/wav" => "wav",
        "audio/mpeg" => "mp3",
        "audio/flac" => "flac",
        "audio/ogg" => "ogg",
        _ => return None,
    })
}

/// The options in front of every input, for FFmpeg and ffprobe alike.
fn input(file: &InputFile) -> Result<Vec<OsString>, ProviderError> {
    let format = demuxer(&file.content_type).ok_or(INVALID)?;
    let mut args: Vec<OsString> = ["-protocol_whitelist", "file", "-f", format, "-i"]
        .map(OsString::from)
        .to_vec();
    args.push(file.path.clone().into_os_string());
    Ok(args)
}

#[derive(Debug, Default, Clone)]
struct Media {
    seconds: f64,
    video: Option<(String, u64, u64)>,
    audio: Option<(String, u64)>,
}

/// Reads what `ffprobe -show_streams -show_format -of json` answers.
fn media(answer: &Value) -> Media {
    let number = |value: &Value| value.as_str().and_then(|v| v.parse::<f64>().ok());
    let mut found = Media::default();
    let mut longest = 0.0_f64;
    for stream in answer["streams"].as_array().into_iter().flatten() {
        let codec = stream["codec_name"].as_str().unwrap_or_default().to_owned();
        // A cover picture inside a sound file is not a video.
        if stream["codec_type"] == "video" && stream["disposition"]["attached_pic"] != 1 {
            let size = |name: &str| stream[name].as_u64().unwrap_or(0);
            found
                .video
                .get_or_insert((codec, size("width"), size("height")));
            if let Some(seconds) = number(&stream["duration"]) {
                found.seconds = found.seconds.max(seconds);
            }
        } else if stream["codec_type"] == "audio" {
            let channels = stream["channels"].as_u64().unwrap_or(0);
            found.audio.get_or_insert((codec, channels));
            longest = longest.max(number(&stream["duration"]).unwrap_or(0.0));
        }
    }
    // The picture sets the length of a video; some files only give a global one.
    if found.seconds <= 0.0 {
        let whole = number(&answer["format"]["duration"]).unwrap_or(0.0);
        found.seconds = if whole > 0.0 { whole } else { longest };
    }
    found
}

/// What one produced file has to be.
#[derive(Debug, PartialEq)]
struct Expected {
    codec: &'static str,
    size: Option<(u64, u64)>,
    seconds: Option<f64>,
}

#[derive(Debug)]
struct Plan {
    /// Tried in order: the video card first when asked, then the processor.
    commands: Vec<Vec<OsString>>,
    /// The result: one file, or a numbered series.
    file: String,
    series: bool,
    content_type: &'static str,
    expected: Expected,
    /// The length of what is produced, to tell the progress.
    seconds: f64,
}

fn words(list: &[&str]) -> Vec<OsString> {
    list.iter().map(OsString::from).collect()
}

fn choice<'a>(
    parameters: &'a Value,
    name: &str,
    allowed: &[&'a str],
) -> Result<&'a str, ProviderError> {
    match &parameters[name] {
        Value::Null => Ok(allowed[0]),
        value => value
            .as_str()
            .filter(|found| allowed.contains(found))
            .ok_or(INVALID),
    }
}

fn whole(parameters: &Value, name: &str, default: u64) -> Result<u64, ProviderError> {
    match &parameters[name] {
        Value::Null => Ok(default),
        value => value.as_u64().ok_or(INVALID),
    }
}

/// A side of a picture: even, as the encoder needs.
fn side(parameters: &Value, name: &str, default: u64) -> Result<u64, ProviderError> {
    let value = whole(parameters, name, default)?;
    ((16..=3840).contains(&value) && value % 2 == 0)
        .then_some(value)
        .ok_or(INVALID)
}

fn sound(format: &str) -> (&'static str, &'static str, &'static [&'static str]) {
    match format {
        "mp3" => ("audio/mpeg", "mp3", &["-c:a", "libmp3lame", "-q:a", "2"]),
        "flac" => ("audio/flac", "flac", &["-c:a", "flac"]),
        "ogg" => ("audio/ogg", "opus", &["-c:a", "libopus", "-b:a", "128k"]),
        _ => ("audio/wav", "pcm_s16le", &["-c:a", "pcm_s16le"]),
    }
}

/// Filling `width` x `height`: with bars, or cropped. Pixels end up square.
fn fit(width: u64, height: u64, cover: bool) -> String {
    let square = "scale=trunc(iw*sar/2)*2:ih,setsar=1";
    if cover {
        format!(
            "{square},scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},setsar=1"
        )
    } else {
        format!(
            "{square},scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,\
             pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1"
        )
    }
}

/// The H.264 encoders to try, with the settings compared in SP-10.
fn encoders(parameters: &Value) -> Result<Vec<Vec<OsString>>, ProviderError> {
    let high = choice(parameters, "quality", &["standard", "high"])? == "high";
    let processor = words(&[
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        if high { "18" } else { "23" },
    ]);
    let card = words(&[
        "-c:v",
        "h264_nvenc",
        "-preset",
        "p5",
        "-rc",
        "vbr",
        "-cq",
        if high { "23" } else { "28" },
        "-b:v",
        "0",
    ]);
    Ok(match choice(parameters, "encoder", &["auto", "cpu"])? {
        "cpu" => vec![processor],
        _ => vec![card, processor],
    })
}

/// One command per encoder, around what they have in common.
fn videos(
    parameters: &Value,
    before: &[OsString],
    after: &[OsString],
    file: &str,
) -> Result<Vec<Vec<OsString>>, ProviderError> {
    Ok(encoders(parameters)?
        .into_iter()
        .map(|encoder| {
            let mut args = before.to_vec();
            args.extend(encoder);
            args.extend(words(&[
                "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k",
            ]));
            args.extend(after.iter().cloned());
            args.extend(words(&["-movflags", "+faststart", "-f", "mp4", file]));
            args
        })
        .collect())
}

/// The command lines of an operation. `name` is the declared output.
fn plan(
    action: &str,
    parameters: &Value,
    inputs: &[(&InputFile, Media)],
    name: &str,
) -> Result<Plan, ProviderError> {
    let (first, probed) = inputs.first().ok_or(INVALID)?;
    if action != "video-concat" && inputs.len() != 1 {
        return Err(INVALID);
    }
    if inputs.len() > MAX_CLIPS {
        return Err(INVALID);
    }
    for (_, found) in inputs {
        let large = found
            .video
            .as_ref()
            .is_some_and(|(_, w, h)| w.saturating_mul(*h) > MAX_PIXELS);
        if found.seconds <= 0.0 || found.seconds > MAX_SECONDS || large {
            return Err(INVALID);
        }
    }
    let reads_picture = !matches!(action, "audio-convert");
    if reads_picture && inputs.iter().any(|(_, found)| found.video.is_none()) {
        return Err(INVALID);
    }
    // More than two channels are mixed down: MP3 takes no more.
    let downmix = probed.audio.as_ref().is_some_and(|(_, c)| *c > 2);
    let maps = words(&["-map", "0:v:0", "-map", "0:a:0?"]);
    let video = |filter: Option<String>, size: Option<(u64, u64)>| -> Result<Plan, ProviderError> {
        let file = format!("{name}.mp4");
        let mut before = input(first)?;
        before.extend(maps.clone());
        if let Some(filter) = filter {
            before.extend(words(&["-vf", &filter]));
        }
        let after = if downmix {
            words(&["-ac", "2"])
        } else {
            Vec::new()
        };
        Ok(Plan {
            commands: videos(parameters, &before, &after, &file)?,
            file,
            series: false,
            content_type: "video/mp4",
            expected: Expected {
                codec: "h264",
                size,
                seconds: Some(probed.seconds),
            },
            seconds: probed.seconds,
        })
    };

    match action {
        "video-convert" => video(Some("scale=trunc(iw/2)*2:trunc(ih/2)*2".to_owned()), None),
        "video-resize" => {
            let width = side(parameters, "width", 1280)?;
            let height = side(parameters, "height", 720)?;
            let cover = choice(parameters, "fit", &["contain", "cover"])? == "cover";
            video(Some(fit(width, height, cover)), Some((width, height)))
        }
        "audio-convert" | "extract-audio" => {
            if probed.audio.is_none() {
                return Err(INVALID);
            }
            let format = choice(parameters, "format", &["wav", "mp3", "flac", "ogg"])?;
            let (content_type, codec, encoder) = sound(format);
            let file = format!("{name}.{format}");
            let mut args = input(first)?;
            args.extend(words(&["-map", "0:a:0", "-vn"]));
            args.extend(words(encoder));
            if downmix {
                args.extend(words(&["-ac", "2"]));
            }
            args.extend(words(&[&file]));
            // A video may carry a sound shorter than its picture.
            let seconds = (action == "audio-convert").then_some(probed.seconds);
            Ok(Plan {
                commands: vec![args],
                file,
                series: false,
                content_type,
                expected: Expected {
                    codec,
                    size: None,
                    seconds,
                },
                seconds: probed.seconds,
            })
        }
        "extract-frames" => {
            let every = match &parameters["everySeconds"] {
                Value::Null => 1.0,
                value => value.as_f64().ok_or(INVALID)?,
            };
            let most = whole(parameters, "maxFrames", 10)?;
            if !(0.04..=3600.0).contains(&every) || !(1..=MAX_FRAMES).contains(&most) {
                return Err(INVALID);
            }
            let (content_type, extension, codec) =
                match choice(parameters, "format", &["png", "jpeg"])? {
                    "jpeg" => ("image/jpeg", "jpg", "mjpeg"),
                    _ => ("image/png", "png", "png"),
                };
            let file = format!("{name}-%03d.{extension}");
            let mut args = input(first)?;
            // The first picture, then one each time the interval has passed.
            let filter = format!(
                "select=isnan(prev_selected_t)+gte(t-prev_selected_t\\,{:.3})",
                every - 0.001
            );
            args.extend(words(&[
                "-map",
                "0:v:0",
                "-vf",
                &filter,
                "-fps_mode",
                "vfr",
            ]));
            args.extend(words(&["-frames:v", &most.to_string()]));
            if extension == "jpg" {
                args.extend(words(&["-q:v", "2"]));
            }
            args.extend(words(&[&file]));
            Ok(Plan {
                commands: vec![args],
                file,
                series: true,
                content_type,
                expected: Expected {
                    codec,
                    size: None,
                    seconds: None,
                },
                seconds: probed.seconds.min(every * most as f64),
            })
        }
        "video-concat" => {
            let width = side(parameters, "width", 1920)?;
            let height = side(parameters, "height", 1080)?;
            let fps = whole(parameters, "fps", 30)?;
            if ![24, 25, 30, 50, 60].contains(&fps) {
                return Err(INVALID);
            }
            let mut before = Vec::new();
            let mut graph = String::new();
            let mut joined = String::new();
            let mut total = 0.0;
            // Every clip is brought to one size, rate and sound before joining:
            // copying streams of different kinds gives a broken file (SP-14).
            for (index, (file, found)) in inputs.iter().enumerate() {
                before.extend(input(file)?);
                let length = found.seconds;
                total += length;
                graph.push_str(&format!(
                    "[{index}:v:0]{},fps={fps},format=yuv420p[v{index}];",
                    fit(width, height, false)
                ));
                // A clip without sound, or with a shorter one, is completed by silence.
                let source = if found.audio.is_some() {
                    format!("[{index}:a:0]aresample=48000,aformat=channel_layouts=stereo,apad")
                } else {
                    "anullsrc=r=48000:cl=stereo".to_owned()
                };
                graph.push_str(&format!("{source},atrim=0:{length:.6}[a{index}];"));
                joined.push_str(&format!("[v{index}][a{index}]"));
            }
            graph.push_str(&format!("{joined}concat=n={}:v=1:a=1[v][a]", inputs.len()));
            before.extend(words(&[
                "-filter_complex",
                &graph,
                "-map",
                "[v]",
                "-map",
                "[a]",
            ]));
            let file = format!("{name}.mp4");
            Ok(Plan {
                commands: videos(parameters, &before, &[], &file)?,
                file,
                series: false,
                content_type: "video/mp4",
                expected: Expected {
                    codec: "h264",
                    size: Some((width, height)),
                    seconds: Some(total),
                },
                seconds: total,
            })
        }
        _ => Err(INTERNAL),
    }
}

/// True when the file is what the plan announced.
fn conforms(found: &Media, expected: &Expected, content_type: &str) -> bool {
    let codec = if content_type.starts_with("audio/") {
        found.audio.as_ref().map(|(codec, _)| codec.as_str())
    } else {
        found.video.as_ref().map(|(codec, _, _)| codec.as_str())
    };
    let size = expected.size.is_none_or(
        |(width, height)| matches!(found.video, Some((_, w, h)) if (w, h) == (width, height)),
    );
    // Encoders round to their own frames: half a second, or one hundredth.
    let length = expected
        .seconds
        .is_none_or(|seconds| (found.seconds - seconds).abs() <= (seconds / 100.0).max(0.5));
    codec == Some(expected.codec) && size && length
}

async fn probe(tools: &Tools, source: Vec<OsString>) -> Result<Media, ProviderError> {
    let output = Command::new(&tools.ffprobe)
        .args([
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
        ])
        .args(source)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .creation_flags(NO_WINDOW)
        .output()
        .await
        .map_err(|_| UNAVAILABLE)?;
    if !output.status.success() {
        return Err(INVALID);
    }
    let answer = serde_json::from_slice(&output.stdout).map_err(|_| INVALID)?;
    Ok(media(&answer))
}

/// What a failed run says about its cause.
fn failure(log: &str) -> ProviderError {
    let log = log.to_ascii_lowercase();
    if log.contains("cannot allocate memory") || log.contains("out of memory") {
        MEMORY
    } else if log.contains("invalid data found") || log.contains("error while decoding") {
        INVALID
    } else {
        CRASH
    }
}

async fn encode(
    tools: &Tools,
    args: &[OsString],
    seconds: f64,
    execution: &Execution,
    log: &Path,
) -> Result<(), ProviderError> {
    // The log of the last run only.
    let file = std::fs::File::create(log).map_err(|_| INTERNAL)?;
    let mut command = Command::new(&tools.ffmpeg);
    command
        .args(["-hide_banner", "-nostdin", "-v", "error", "-y"])
        .args(["-progress", "pipe:1", "-nostats"])
        .args(args)
        .current_dir(&execution.outputs)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(file)
        .kill_on_drop(true)
        // No console window for the background agent.
        .creation_flags(NO_WINDOW);
    let mut child = command.spawn().map_err(|_| UNAVAILABLE)?;
    let _group = win::Group::holding(child.raw_handle().ok_or(CRASH)?).map_err(|_| INTERNAL)?;
    let mut lines = BufReader::new(child.stdout.take().ok_or(INTERNAL)?).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(done) = line
            .strip_prefix("out_time_us=")
            .and_then(|v| v.parse::<f64>().ok())
        {
            let percent = (done / 1_000_000.0 / seconds * 100.0).clamp(0.0, 99.0);
            execution.progress.store(percent as u8, Ordering::Relaxed);
        }
    }
    if child.wait().await.map_err(|_| CRASH)?.success() {
        Ok(())
    } else {
        Err(failure(&std::fs::read_to_string(log).unwrap_or_default()))
    }
}

/// The files of the plan that exist: the one, or the series from 001.
fn produced(plan: &Plan, outputs: &Path) -> Vec<String> {
    if !plan.series {
        return vec![plan.file.clone()]
            .into_iter()
            .filter(|file| outputs.join(file).is_file())
            .collect();
    }
    (1..=MAX_FRAMES)
        .map(|index| plan.file.replace("%03d", &format!("{index:03}")))
        .take_while(|file| outputs.join(file).is_file())
        .collect()
}

async fn run(
    tools: &Tools,
    execution: &Execution,
    log: &Path,
) -> Result<Vec<Output>, ProviderError> {
    let action = execution
        .operation
        .split_once('@')
        .and_then(|(id, _)| id.strip_prefix("ffmpeg."))
        .ok_or(INTERNAL)?;
    let name = execution.definition["output"].as_str().ok_or(INTERNAL)?;
    if !workspace::plain_name(name) {
        return Err(INTERNAL);
    }
    let mut inputs = Vec::new();
    for file in &execution.inputs {
        inputs.push((file, probe(tools, input(file)?).await?));
    }
    let plan = plan(action, &execution.parameters, &inputs, name)?;
    // Left by an interrupted try: a series is counted from what is there.
    for file in produced(&plan, &execution.outputs) {
        std::fs::remove_file(execution.outputs.join(file)).map_err(|_| INTERNAL)?;
    }

    let mut result = Err(INTERNAL);
    for (index, args) in plan.commands.iter().enumerate() {
        result = encode(tools, args, plan.seconds, execution, log).await;
        // The card may be absent, busy or unable to take this size.
        if result.is_ok() {
            // Said, so that a slower job is not a mystery.
            if index > 0
                && let Some(logs) = log.parent()
            {
                crate::log::write(logs, "ffmpeg: NVENC failed, encoded by the processor");
            }
            break;
        }
    }
    result?;

    let files = produced(&plan, &execution.outputs);
    if files.is_empty() {
        // Nothing was in the input at the asked interval.
        return Err(INVALID);
    }
    for file in &files {
        let written = InputFile {
            name: String::new(),
            path: execution.outputs.join(file),
            content_type: plan.content_type.to_owned(),
        };
        // Pictures are not among the inputs: read by the image reader.
        let source = if plan.series {
            let mut args = words(&["-protocol_whitelist", "file", "-f", "image2", "-i"]);
            args.push(written.path.clone().into_os_string());
            args
        } else {
            input(&written)?
        };
        // FFmpeg can succeed and still write something else than asked (SP-14).
        if !conforms(
            &probe(tools, source).await?,
            &plan.expected,
            plan.content_type,
        ) {
            return Err(CRASH);
        }
    }
    Ok(files
        .into_iter()
        .map(|file| Output {
            output_name: name.to_owned(),
            file,
            content_type: plan.content_type.to_owned(),
        })
        .collect())
}

#[cfg(test)]
mod tests;
