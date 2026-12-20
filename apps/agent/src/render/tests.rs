use super::*;
use crate::provider::InputFile;
use std::sync::Arc;
use std::sync::atomic::AtomicU8;

fn execution(root: &Path, assets: &[(&str, &str)]) -> Execution {
    let outputs = root.join("outputs");
    std::fs::create_dir_all(&outputs).unwrap();
    let input = |index: usize, name: &str, kind: &str| {
        let path = root.join(format!("input-{index}"));
        std::fs::write(&path, b"fictional media").unwrap();
        InputFile {
            name: name.into(),
            path,
            content_type: kind.into(),
        }
    };
    let mut inputs = vec![input(0, COMPOSITION, "application/json")];
    for (index, (name, kind)) in assets.iter().enumerate() {
        inputs.push(input(index + 1, name, kind));
    }
    Execution {
        operation: "remotion.video@1.0.0".into(),
        definition: json!({ "output": "video", "contentType": "video/mp4" }),
        parameters: json!({}),
        inputs,
        outputs,
        progress: Arc::new(AtomicU8::new(0)),
    }
}

#[test]
fn media_are_renamed_whatever_their_identifier_says() {
    let root = std::env::temp_dir().join(format!("renderhub-render-{}", std::process::id()));
    let work = root.join("render");
    let job = execution(&root, &[("asset:..:..:escape", "image/png")]);
    let (path, output) = prepare(&job, &root.join("browser.exe"), &work).unwrap();
    let request: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(request["media"], json!({ "..:..:escape": "asset-1.png" }));
    assert!(work.join("public").join("asset-1.png").is_file());
    assert_eq!(output.file, "video.mp4");

    let playlist = execution(&root, &[("asset:a", "application/vnd.apple.mpegurl")]);
    let refused = prepare(&playlist, &root, &work);
    assert_eq!(refused.err().unwrap().code, "VALIDATION_ERROR");
    std::fs::remove_dir_all(root).unwrap();
}
