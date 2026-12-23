use super::*;
use crate::provider::InputFile;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::Arc;
use std::sync::atomic::AtomicU8;

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("renderhub-comfy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(path.join("outputs")).unwrap();
        Self(path)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn execution(folder: &Folder, definition: Value, parameters: Value) -> Execution {
    Execution {
        operation: "comfyui.fictional@1.0.0".into(),
        definition,
        parameters,
        inputs: Vec::new(),
        outputs: folder.0.join("outputs"),
        progress: Arc::new(AtomicU8::new(0)),
    }
}

fn definition() -> Value {
    json!({
        "output": "image",
        "contentType": "image/png",
        "workflow": {
            "1": { "class_type": "CLIPTextEncode", "inputs": { "text": "kept", "clip": ["9", 1] } },
            "2": { "class_type": "LoadImage", "inputs": { "image": "none.png" } },
        },
        "mapping": [
            { "parameter": "prompt", "nodeId": "1", "input": "text" },
            { "parameter": "source", "nodeId": "2", "input": "image" },
        ],
    })
}

#[test]
fn only_mapped_literals_are_replaced() {
    let folder = Folder::new();
    let source = folder.0.join("0");
    std::fs::write(&source, b"fictional").unwrap();
    let mut job = execution(&folder, definition(), json!({ "prompt": "a house" }));
    job.inputs.push(InputFile {
        name: "source".into(),
        path: source,
        content_type: "image/png".into(),
    });
    let workflow = prepare(&job, &folder.0).unwrap();
    assert_eq!(workflow["1"]["inputs"]["text"], "a house");
    assert_eq!(workflow["1"]["inputs"]["clip"], json!(["9", 1]));
    assert_eq!(workflow["2"]["inputs"]["image"], "input-0.png");
    assert!(folder.0.join("input-0.png").is_file());

    // A video input is written with its own extension.
    job.inputs[0].content_type = "video/mp4".into();
    assert_eq!(
        prepare(&job, &folder.0).unwrap()["2"]["inputs"]["image"],
        "input-0.mp4"
    );
    assert!(folder.0.join("input-0.mp4").is_file());
    job.inputs[0].content_type = "image/png".into();

    // An absent parameter keeps the value of the workflow.
    job.parameters = json!({});
    assert_eq!(
        prepare(&job, &folder.0).unwrap()["1"]["inputs"]["text"],
        "kept"
    );
    // A value shaped like a link between nodes is refused, as is a mapping onto one.
    job.parameters = json!({ "prompt": ["9", 0] });
    assert_eq!(
        prepare(&job, &folder.0).unwrap_err().code,
        "VALIDATION_ERROR"
    );
    job.parameters = json!({ "prompt": "text" });
    job.definition["mapping"][0]["input"] = json!("clip");
    assert_eq!(
        prepare(&job, &folder.0).unwrap_err().code,
        "VALIDATION_ERROR"
    );
}

/// Answers like the ComfyUI API, one connection per request.
fn fake(status: u16, submitted: Value, history: Value) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream: TcpStream = stream.unwrap();
            let mut request = [0; 8192];
            let read = stream.read(&mut request).unwrap_or(0);
            let submit = request[..read].starts_with(b"POST /prompt");
            let (status, body) = if submit {
                (status, submitted.to_string())
            } else {
                (200, history.to_string())
            };
            let _ = write!(
                stream,
                "HTTP/1.1 {status} Fake\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    base
}

async fn submit(status: u16, submitted: Value, history: Value) -> Result<Value, &'static str> {
    let folder = Folder::new();
    let job = execution(&folder, definition(), json!({}));
    let client = Client::builder().no_proxy().build().unwrap();
    let base = fake(status, submitted, history);
    follow(&client, &base, &json!({}), &job, || true)
        .await
        .map_err(|failure| failure.code)
}

#[tokio::test]
async fn a_prompt_is_followed_to_its_history() {
    let accepted = json!({ "prompt_id": "abc" });
    let entry = json!({ "abc": { "outputs": {} } });
    let found = submit(200, accepted, entry).await.unwrap();
    assert_eq!(found, json!({ "outputs": {} }));
    let missing =
        json!({ "node_errors": { "4": { "errors": [{ "type": "value_not_in_list" }] } } });
    assert_eq!(submit(400, missing, json!({})).await, Err("MODEL_MISSING"));
    let refused = submit(400, json!({ "error": "bad" }), json!({})).await;
    assert_eq!(refused, Err("VALIDATION_ERROR"));
}

#[test]
fn the_saved_image_becomes_the_declared_output() {
    let folder = Folder::new();
    let job = execution(&folder, definition(), json!({}));
    std::fs::write(folder.0.join("a_00001_.png"), b"png").unwrap();
    let image = |name: &str, kind: &str| json!({ "filename": name, "subfolder": "", "type": kind });
    let history = |images: Value| json!({ "status": { "status_str": "success" }, "outputs": { "7": { "images": images } } });
    let code = |history: &Value| {
        collect(history, &folder.0, &job)
            .map(|_| ())
            .map_err(|f| f.code)
    };

    for refused in [
        image("../escape.png", "output"),
        image("a_00001_.png", "temp"),
    ] {
        assert_eq!(code(&history(json!([refused]))), Err("INTERNAL_ERROR"));
    }
    assert_eq!(
        code(&history(json!([image("a_00001_.png", "output")]))),
        Ok(())
    );
    assert!(folder.0.join("outputs").join("image.png").is_file());

    // A video is read where ComfyUI lists it, under "images".
    let mut video = execution(&folder, definition(), json!({}));
    video.definition["output"] = json!("video");
    video.definition["contentType"] = json!("video/mp4");
    std::fs::write(folder.0.join("a_00001_.mp4"), b"mp4").unwrap();
    let listed = history(json!([image("a_00001_.mp4", "output")]));
    assert!(collect(&listed, &folder.0, &video).is_ok());
    assert!(folder.0.join("outputs").join("video.mp4").is_file());

    let failed = |text: &str| json!({ "status": { "status_str": "error", "messages": [["execution_error", { "exception_type": text }]] } });
    assert_eq!(
        code(&failed("torch.OutOfMemoryError")),
        Err("RESOURCE_EXHAUSTED")
    );
    assert_eq!(code(&failed("RuntimeError")), Err("INTERNAL_ERROR"));
}

/// The four shipped operations on a real ComfyUI and its GPU, run by hand:
/// RENDERHUB_COMFY_PYTHON, _MAIN, _MODELS, _MASK and _OUT name the engine, the
/// models, a 1024x1024 mask and an empty folder for the results.
#[tokio::test]
#[ignore = "needs a ComfyUI, its models and a GPU"]
async fn the_shipped_workflows_run_on_this_gpu() {
    let path =
        |name: &str| PathBuf::from(std::env::var(format!("RENDERHUB_COMFY_{name}")).unwrap());
    let launch = Launch {
        python: path("PYTHON"),
        main: path("MAIN"),
        models: vec![path("MODELS")],
    };
    let results = path("OUT");
    let prompt = "a tidy desk with a glass jar of coins and a paper notebook, soft morning light";
    let source = results.join("text-to-image.png");
    let cases = [
        ("text-to-image", json!({ "prompt": prompt, "seed": 7 })),
        (
            "image-to-image",
            json!({ "prompt": "the same desk as a watercolour painting", "strength": 0.6 }),
        ),
        (
            "image-inpaint",
            json!({ "prompt": "a small green plant in a pot" }),
        ),
        ("image-upscale", json!({})),
    ];
    for (name, parameters) in cases {
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../../catalog/comfyui/operations/{name}.json"));
        let manifest: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        let folder = Folder::new();
        let definition = json!({
            "workflow": manifest["workflow"], "mapping": manifest["mapping"], "output": "image",
            "contentType": "image/png",
        });
        let mut job = execution(&folder, definition, parameters);
        for (input, path) in [("sourceImage", &source), ("maskImage", &path("MASK"))] {
            if manifest["inputs"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["name"] == input)
            {
                job.inputs.push(InputFile {
                    name: input.into(),
                    path: path.clone(),
                    content_type: "image/png".into(),
                });
            }
        }
        let started = Instant::now();
        let produced = run(&launch, &job, &results.join(format!("{name}.log")))
            .await
            .unwrap_or_else(|failure| panic!("{name}: {}", failure.code));
        let target = results.join(format!("{name}.png"));
        std::fs::copy(job.outputs.join(&produced[0].file), &target).unwrap();
        let bytes = std::fs::read(&target).unwrap();
        let side = |at: usize| u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap());
        println!(
            "{name}: {} s, {}x{}, {} bytes",
            started.elapsed().as_secs(),
            side(16),
            side(20),
            bytes.len()
        );
    }
}

/// Runs the cases of a JSON file with the shipped operations and prints their
/// times, for a benchmark. Same variables as above, plus RENDERHUB_COMFY_CASES:
/// `[{ "name", "operation", "parameters", "source"?, "last"? }]`.
#[tokio::test]
#[ignore = "needs a ComfyUI, its models and a GPU"]
async fn measure_the_cases_of_a_file() {
    let path =
        |name: &str| PathBuf::from(std::env::var(format!("RENDERHUB_COMFY_{name}")).unwrap());
    let launch = Launch {
        python: path("PYTHON"),
        main: path("MAIN"),
        models: vec![path("MODELS")],
    };
    let results = path("OUT");
    let cases: Value = serde_json::from_slice(&std::fs::read(path("CASES")).unwrap()).unwrap();
    let now = || std::time::UNIX_EPOCH.elapsed().unwrap().as_secs();
    for case in cases.as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let operation = case["operation"].as_str().unwrap();
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../../catalog/comfyui/operations/{operation}.json"));
        let manifest: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        let folder = Folder::new();
        let definition = json!({
            "workflow": manifest["workflow"], "mapping": manifest["mapping"],
            "output": manifest["outputs"][0]["name"], "contentType": manifest["outputs"][0]["mimeTypes"][0],
        });
        let mut job = execution(&folder, definition, case["parameters"].clone());
        // The pictures of the case, in the order of the inputs of the operation.
        for (index, key) in ["source", "last"].into_iter().enumerate() {
            if let Some(source) = case[key].as_str() {
                let input = &manifest["inputs"][index];
                job.inputs.push(InputFile {
                    name: input["name"].as_str().unwrap().into(),
                    path: PathBuf::from(source),
                    content_type: input["mimeTypes"][0].as_str().unwrap().into(),
                });
            }
        }
        let start = now();
        let produced = run(&launch, &job, &results.join(format!("{name}.log"))).await;
        match produced {
            Ok(produced) => {
                let file = &produced[0].file;
                let extension = file.rsplit('.').next().unwrap();
                let target = results.join(format!("{name}.{extension}"));
                std::fs::copy(job.outputs.join(file), &target).unwrap();
                let size = std::fs::metadata(target).unwrap().len();
                println!("case {name} ok start {start} end {} bytes {size}", now());
            }
            Err(failure) => println!(
                "case {name} failed {} start {start} end {}",
                failure.code,
                now()
            ),
        }
    }
}
