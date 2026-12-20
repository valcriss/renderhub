use super::*;
use crate::provider::InputFile;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::AtomicU8;

fn execution(root: &Path, voice: Value) -> Execution {
    let outputs = root.join("outputs");
    std::fs::create_dir_all(&outputs).unwrap();
    let recording = root.join("input-0");
    std::fs::write(&recording, b"fictional recording").unwrap();
    Execution {
        operation: "qwen3tts.text-to-speech@1.0.0".into(),
        definition: json!({ "providerId": "qwen3tts", "output": "audio", "contentType": "audio/wav", "voice": voice }),
        parameters: json!({}),
        inputs: vec![InputFile {
            name: REFERENCE.into(),
            path: recording,
            content_type: "audio/mpeg".into(),
        }],
        outputs,
        progress: Arc::new(AtomicU8::new(0)),
    }
}

fn voice(segments: Value) -> Value {
    json!({ "segments": segments, "referenceText": "Phrase fictive.", "language": "fr", "seed": 7 })
}

#[test]
fn the_text_of_a_job_reaches_the_runner_through_a_file() {
    let root = std::env::temp_dir().join(format!("renderhub-speech-{}", std::process::id()));
    let work = root.join("speech");
    std::fs::create_dir_all(&work).unwrap();
    let text = "\"; rm -rf / & échantillon";
    let (path, output) = prepare(
        &execution(&root, voice(json!([text]))),
        &root.join("model"),
        &work,
    )
    .unwrap();
    let request: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(request["provider"], "qwen3tts");
    assert_eq!(request["segments"], json!([text]));
    assert_eq!(request["language"], "French");
    assert_eq!(request["seed"], 7);
    assert!(
        request["reference"]
            .as_str()
            .unwrap()
            .ends_with("reference.mp3")
    );
    assert_eq!(output.file, "audio.wav");

    let mut job = execution(&root, voice(json!([text])));
    job.operation = "chatterbox.text-to-speech@1.0.0".into();
    job.definition["providerId"] = json!("chatterbox");
    let (path, _) = prepare(&job, &root.join("model"), &work).unwrap();
    let request: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(request["provider"], "chatterbox");
    job.inputs.clear();
    assert!(prepare(&job, &root, &work).is_err());

    let empty = prepare(&execution(&root, voice(json!([]))), &root, &work);
    assert_eq!(empty.err().unwrap().code, "VALIDATION_ERROR");
    std::fs::remove_dir_all(root).unwrap();
}
