use super::*;
use crate::provider::Execution;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::AtomicU8;

fn file(content_type: &str, path: &str) -> InputFile {
    InputFile {
        name: "video".to_owned(),
        path: PathBuf::from(path),
        content_type: content_type.to_owned(),
    }
}

fn clip(seconds: f64, audio: Option<u64>) -> Media {
    Media {
        seconds,
        video: Some(("h264".to_owned(), 1280, 720)),
        audio: audio.map(|channels| ("aac".to_owned(), channels)),
    }
}

fn line(args: &[OsString]) -> String {
    args.iter()
        .map(|a| a.to_string_lossy())
        .collect::<Vec<_>>()
        .join(" ")
}

fn planned(action: &str, parameters: Value, found: Media) -> Result<Plan, ProviderError> {
    let input = file("video/mp4", "in put;rm");
    plan(action, &parameters, &[(&input, found)], "out")
}

fn refused(result: Result<Plan, ProviderError>) -> &'static str {
    result.expect_err("refused").code
}

#[test]
fn inputs_are_read_as_their_type_says_and_only_from_a_file() {
    for (content_type, format) in [
        ("video/mp4", "mov"),
        ("video/webm", "matroska"),
        ("audio/wav", "wav"),
        ("audio/ogg", "ogg"),
    ] {
        let args = input(&file(content_type, "a b.mp4")).expect("accepted");
        assert_eq!(
            line(&args),
            format!("-protocol_whitelist file -f {format} -i a b.mp4")
        );
        // The path stays one argument, whatever it contains.
        assert_eq!(args.len(), 6);
    }
    for other in ["text/plain", "application/vnd.apple.mpegurl", "image/png"] {
        assert!(input(&file(other, "a")).is_err(), "{other}");
    }
}

#[test]
fn the_card_is_tried_first_and_the_processor_always_remains() {
    let auto = planned("video-convert", json!({}), clip(5.0, Some(2))).expect("planned");
    assert_eq!(auto.commands.len(), 2);
    assert!(line(&auto.commands[0]).contains("h264_nvenc -preset p5 -rc vbr -cq 28"));
    assert!(line(&auto.commands[1]).contains("libx264 -preset medium -crf 23"));
    let cpu = planned(
        "video-convert",
        json!({ "encoder": "cpu", "quality": "high" }),
        clip(5.0, Some(6)),
    )
    .expect("planned");
    assert_eq!(cpu.commands.len(), 1);
    let command = line(&cpu.commands[0]);
    assert!(command.contains("-crf 18"), "{command}");
    assert!(command.contains("-ac 2"), "{command}");
    assert!(command.ends_with("-f mp4 out.mp4"), "{command}");
}

#[test]
fn a_parameter_only_chooses_among_known_values() {
    for (action, parameters) in [
        ("video-convert", json!({ "encoder": "h264_amf" })),
        ("video-convert", json!({ "quality": "-f lavfi" })),
        ("video-resize", json!({ "width": 1281 })),
        ("video-resize", json!({ "height": 8000 })),
        ("video-resize", json!({ "width": "1280:-1,movie=x" })),
        ("video-resize", json!({ "fit": "stretch" })),
        ("audio-convert", json!({ "format": "aiff" })),
        ("extract-frames", json!({ "everySeconds": 0 })),
        ("extract-frames", json!({ "maxFrames": 101 })),
        ("video-concat", json!({ "fps": 31 })),
    ] {
        let found = refused(planned(action, parameters.clone(), clip(5.0, Some(2))));
        assert_eq!(found, "VALIDATION_ERROR", "{action} {parameters}");
    }
    assert_eq!(
        refused(planned("anything-else", json!({}), clip(5.0, None))),
        "INTERNAL_ERROR"
    );
}

#[test]
fn an_unusable_input_is_refused_before_it_is_decoded() {
    let huge = Media {
        video: Some(("h264".to_owned(), 10_000, 10_000)),
        ..clip(5.0, None)
    };
    let sound_only = Media {
        video: None,
        ..clip(5.0, Some(2))
    };
    for found in [
        clip(0.0, None),
        clip(MAX_SECONDS + 1.0, None),
        huge,
        sound_only.clone(),
    ] {
        assert_eq!(
            refused(planned("video-convert", json!({}), found)),
            "VALIDATION_ERROR"
        );
    }
    assert_eq!(
        refused(planned("extract-audio", json!({}), clip(5.0, None))),
        "VALIDATION_ERROR"
    );
    assert!(planned("audio-convert", json!({}), sound_only).is_ok());
}

#[test]
fn clips_are_brought_to_one_shape_and_silence_completes_them() {
    let a = file("video/mp4", "a");
    let b = file("video/webm", "b");
    let inputs = [(&a, clip(5.0, Some(2))), (&b, clip(4.0, None))];
    let joined = plan(
        "video-concat",
        &json!({ "width": 640, "height": 360, "fps": 25, "encoder": "cpu" }),
        &inputs,
        "out",
    )
    .expect("planned");
    let command = line(&joined.commands[0]);
    assert!(command.contains("-f mov -i a -protocol_whitelist file -f matroska -i b"));
    assert!(command.contains("[0:a:0]aresample=48000"), "{command}");
    assert!(command.contains("anullsrc=r=48000:cl=stereo,atrim=0:4.000000[a1]"));
    assert!(command.contains("concat=n=2:v=1:a=1[v][a]"));
    assert_eq!(joined.expected.seconds, Some(9.0));
    assert_eq!(joined.expected.size, Some((640, 360)));
    let many: Vec<_> = (0..=MAX_CLIPS).map(|_| (&a, clip(1.0, None))).collect();
    assert!(plan("video-concat", &json!({}), &many, "out").is_err());
    assert!(plan("video-convert", &json!({}), &inputs, "out").is_err());
}

#[test]
fn a_result_that_is_not_the_announced_one_is_refused() {
    let expected = Expected {
        codec: "h264",
        size: Some((1280, 720)),
        seconds: Some(9.0),
    };
    assert!(conforms(&clip(9.03, None), &expected, "video/mp4"));
    // What copying two different clips gave in SP-14.
    assert!(!conforms(&clip(8.29, None), &expected, "video/mp4"));
    let small = Media {
        video: Some(("h264".to_owned(), 640, 360)),
        ..clip(9.0, None)
    };
    assert!(!conforms(&small, &expected, "video/mp4"));
    assert!(!conforms(&Media::default(), &expected, "video/mp4"));
}

#[test]
fn the_answer_of_ffprobe_is_read() {
    let found = media(&json!({
        "streams": [
            { "codec_type": "audio", "codec_name": "opus", "channels": 2 },
            { "codec_type": "video", "codec_name": "png", "disposition": { "attached_pic": 1 } },
        ],
        "format": { "duration": "12.5" },
    }));
    assert_eq!(found.seconds, 12.5);
    assert!(found.video.is_none());
    assert_eq!(found.audio, Some(("opus".to_owned(), 2)));
}

/// Every operation with real FFmpeg, on media it makes itself:
/// `RENDERHUB_TEST_FFMPEG=<folder of ffmpeg.exe> cargo test -p renderhub-agent ffmpeg -- --ignored`
#[tokio::test]
#[ignore = "needs FFmpeg: set RENDERHUB_TEST_FFMPEG"]
async fn every_operation_runs_with_a_real_ffmpeg() {
    let bin = PathBuf::from(std::env::var("RENDERHUB_TEST_FFMPEG").expect("folder of ffmpeg"));
    let tools = Tools {
        ffmpeg: bin.join("ffmpeg.exe"),
        ffprobe: bin.join("ffprobe.exe"),
    };
    let root = std::env::temp_dir().join(format!("renderhub-ffmpeg-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).expect("folder");
    let make = |args: &str| {
        let done = std::process::Command::new(&tools.ffmpeg)
            .args(["-v", "error", "-y"])
            .args(args.split(' '))
            .current_dir(&root)
            .status()
            .expect("started");
        assert!(done.success(), "{args}");
    };
    make(
        "-f lavfi -i testsrc2=size=640x360:rate=30 -f lavfi -i sine=frequency=440 -t 3 -pix_fmt yuv420p a.mp4",
    );
    make("-f lavfi -i testsrc2=size=321x241:rate=25 -t 2 -c:v libvpx -b:v 500k b.webm");
    // A playlist that names another file, under the name of a video.
    std::fs::write(
        root.join("trap.mp4"),
        "ffconcat version 1.0\nfile 'a.mp4'\n",
    )
    .expect("written");

    let run_one = async |action: &str, parameters: Value, files: &[(&str, &str)]| {
        let outputs = root.join(format!("{action}-{}", files[0].0));
        let _ = std::fs::remove_dir_all(&outputs);
        std::fs::create_dir_all(&outputs).expect("folder");
        let execution = Execution {
            operation: format!("ffmpeg.{action}@1.0.0"),
            definition: json!({ "providerId": "ffmpeg", "output": "out", "contentType": "video/mp4" }),
            parameters,
            inputs: files
                .iter()
                .map(|(name, kind)| InputFile {
                    name: "input".to_owned(),
                    path: root.join(name),
                    content_type: (*kind).to_owned(),
                })
                .collect(),
            outputs: outputs.clone(),
            progress: Arc::new(AtomicU8::new(0)),
        };
        let started = std::time::Instant::now();
        let result = run(&tools, &execution, &root.join("ffmpeg.log")).await;
        let report = result.as_ref().map_or_else(
            |error| error.code.to_owned(),
            |found| {
                let size: u64 = found
                    .iter()
                    .map(|o| std::fs::metadata(outputs.join(&o.file)).map_or(0, |m| m.len()))
                    .sum();
                format!("{} file(s), {size} bytes", found.len())
            },
        );
        println!(
            "{action} {}: {report} in {:?}",
            files[0].0,
            started.elapsed()
        );
        result
    };

    let a = ("a.mp4", "video/mp4");
    let b = ("b.webm", "video/webm");
    for (action, parameters, files) in [
        ("video-convert", json!({}), vec![b]),
        (
            "video-convert",
            json!({ "encoder": "cpu", "quality": "high" }),
            vec![a],
        ),
        (
            "video-resize",
            json!({ "width": 1080, "height": 1920 }),
            vec![a],
        ),
        (
            "video-resize",
            json!({ "width": 500, "height": 500, "fit": "cover" }),
            vec![b],
        ),
        (
            "video-concat",
            json!({ "width": 1280, "height": 720 }),
            vec![a, b],
        ),
        ("extract-audio", json!({ "format": "mp3" }), vec![a]),
    ] {
        run_one(action, parameters, &files).await.expect(action);
    }
    let sound = root.join("extract-audio-a.mp4").join("out.mp3");
    std::fs::copy(sound, root.join("c.mp3")).expect("copied");
    for format in ["wav", "flac", "ogg"] {
        let outputs = run_one(
            "audio-convert",
            json!({ "format": format }),
            &[("c.mp3", "audio/mpeg")],
        )
        .await
        .expect(format);
        assert_eq!(outputs[0].file, format!("out.{format}"));
    }
    for (format, every, most, count) in [
        ("png", 1.0, 10, 3),
        ("jpeg", 0.5, 4, 4),
        ("png", 60.0, 10, 1),
    ] {
        let parameters = json!({ "format": format, "everySeconds": every, "maxFrames": most });
        let frames = run_one("extract-frames", parameters, &[a])
            .await
            .expect(format);
        assert_eq!(frames.len(), count, "{format} every {every}");
    }
    // Refused: the trap, a damaged file, a video without sound to extract.
    std::fs::write(root.join("broken.mp4"), b"not a video at all").expect("written");
    for (action, name, kind) in [
        ("video-convert", "trap.mp4", "video/mp4"),
        ("video-resize", "broken.mp4", "video/mp4"),
        ("extract-audio", "b.webm", "video/webm"),
    ] {
        let error = run_one(action, json!({}), &[(name, kind)])
            .await
            .err()
            .expect(name);
        assert_eq!(error.code, "VALIDATION_ERROR", "{name}");
    }
    // Without a usable card the processor takes over.
    std::fs::remove_dir_all(&root).expect("cleaned");
}
