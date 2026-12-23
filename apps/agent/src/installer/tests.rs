use super::*;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Default)]
struct Served {
    files: HashMap<String, Vec<u8>>,
    requests: Vec<(String, Option<usize>)>,
    /// Answers cut in the middle before this many requests are served in full.
    cuts: u32,
}

/// A file host on this computer: it honours ranges and can drop a connection.
async fn host(served: Arc<Mutex<Served>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut head = Vec::new();
            let mut byte = [0; 1];
            while !head.ends_with(b"\r\n\r\n") && socket.read(&mut byte).await.unwrap_or(0) == 1 {
                head.push(byte[0]);
            }
            let head = String::from_utf8_lossy(&head).to_lowercase();
            let name = head.split_whitespace().nth(1).unwrap_or("/")[1..].to_owned();
            let from = head
                .split("range: bytes=")
                .nth(1)
                .and_then(|rest| rest.split('-').next()?.parse::<usize>().ok());
            let (answer, body) = {
                let mut served = served.lock().unwrap();
                served.requests.push((name.clone(), from));
                let cut = served.cuts > 0;
                served.cuts = served.cuts.saturating_sub(1);
                match served.files.get(&name) {
                    None => ("404 Not Found".to_owned(), Vec::new()),
                    Some(content) => {
                        let start = from.unwrap_or(0);
                        let status = if from.is_some() {
                            "206 Partial Content"
                        } else {
                            "200 OK"
                        };
                        let mut body = content[start..].to_vec();
                        let announced = body.len();
                        if cut {
                            body.truncate(announced / 2);
                        }
                        (format!("{status}\r\ncontent-length: {announced}"), body)
                    }
                }
            };
            let head = format!("HTTP/1.1 {answer}\r\nconnection: close\r\n\r\n");
            let _ = socket.write_all(head.as_bytes()).await;
            let _ = socket.write_all(&body).await;
            let _ = socket.shutdown().await;
        }
    });
    address
}

fn sandbox(name: &str) -> DataDir {
    let root = std::env::temp_dir().join(format!("renderhub-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    DataDir::open(&root).unwrap()
}

fn file(base: &str, name: &str, content: &[u8]) -> Value {
    json!({ "url": format!("{base}/{name}"), "relativePath": name,
            "sha256": checksum(content), "sizeBytes": content.len() })
}

fn model(version: &str, files: &[Value]) -> Value {
    json!({ "id": "fictional:model", "version": version, "files": files })
}

const IDLE: &dyn Fn() -> bool = &|| true;

#[tokio::test]
async fn a_cut_download_resumes_and_an_installed_model_is_not_fetched_again() {
    let data = sandbox("resume");
    let weights: Vec<u8> = (0..200_000_u32).map(|i| i.to_le_bytes()[0]).collect();
    let served = Arc::new(Mutex::new(Served {
        files: HashMap::from([("w.bin".to_owned(), weights.clone())]),
        cuts: 1,
        ..Served::default()
    }));
    let base = host(served.clone()).await;
    let manifest = model("1.0.0", &[file(&base, "w.bin", &weights)]);
    let client = client().unwrap();
    let progress = Progress::default();
    install(&data, &client, Kind::Model, &manifest, IDLE, &progress)
        .await
        .unwrap();
    // Every byte is counted once, the resumed ones included.
    assert_eq!(progress.done.load(Relaxed), 200_000);
    assert_eq!(progress.total.load(Relaxed), 200_000);
    assert_eq!(progress.downloading(), None);

    let asked = served.lock().unwrap().requests.clone();
    assert_eq!(
        asked,
        [
            ("w.bin".to_owned(), None),
            ("w.bin".to_owned(), Some(100_000))
        ]
    );
    let root = directory(&data, Kind::Model, "fictional:model", "1.0.0").unwrap();
    assert_eq!(std::fs::read(root.join("w.bin")).unwrap(), weights);
    assert_eq!(
        installed(&data, Kind::Model),
        [("fictional:model".into(), "1.0.0".into())]
    );

    install(
        &data,
        &client,
        Kind::Model,
        &manifest,
        IDLE,
        &Progress::default(),
    )
    .await
    .unwrap();
    assert_eq!(served.lock().unwrap().requests.len(), 2);
    std::fs::remove_dir_all(data.root()).unwrap();
}

#[tokio::test]
async fn a_wrong_content_is_never_installed_and_the_previous_version_stays_active() {
    let data = sandbox("rollback");
    let served = Arc::new(Mutex::new(Served {
        files: HashMap::from([("engine.bin".to_owned(), b"fictional engine".to_vec())]),
        ..Served::default()
    }));
    let base = host(served.clone()).await;
    let provider = |version: &str, content: &[u8]| {
        json!({ "providerId": "fictional", "version": version,
                "files": [file(&base, "engine.bin", content)] })
    };
    let client = client().unwrap();
    let good = provider("1.0.0", b"fictional engine");
    install(
        &data,
        &client,
        Kind::Provider,
        &good,
        IDLE,
        &Progress::default(),
    )
    .await
    .unwrap();
    assert_eq!(active(&data, "fictional").as_deref(), Some("1.0.0"));

    // The manifest announces another content of the same size.
    let tampered = provider("2.0.0", b"fictional ENGINE");
    let refused = install(
        &data,
        &client,
        Kind::Provider,
        &tampered,
        IDLE,
        &Progress::default(),
    )
    .await;
    assert_eq!(refused, Err(Failure("CHECKSUM_MISMATCH")));
    assert_eq!(active(&data, "fictional").as_deref(), Some("1.0.0"));
    assert_eq!(installed(&data, Kind::Provider).len(), 1);
    let root = directory(&data, Kind::Provider, "fictional", "2.0.0").unwrap();
    assert!(!root.join("engine.bin").exists() && !root.join("engine.bin.part").exists());

    let missing = model("1.0.0", &[file(&base, "absent.bin", b"x")]);
    let absent = install(
        &data,
        &client,
        Kind::Model,
        &missing,
        IDLE,
        &Progress::default(),
    )
    .await;
    assert_eq!(absent, Err(Failure("DOWNLOAD_FAILED")));
    std::fs::remove_dir_all(data.root()).unwrap();
}

#[tokio::test]
async fn a_manifest_cannot_write_outside_nor_fetch_in_clear() {
    let data = sandbox("unsafe");
    let client = client().unwrap();
    for (name, url) in [
        ("../outside", "https://example.invalid/x"),
        ("a/../../b", "https://example.invalid/x"),
        ("nul.txt", "https://example.invalid/x"),
        ("x.bin", "http://example.invalid/x"),
    ] {
        let manifest = model(
            "1.0.0",
            &[json!({ "url": url, "relativePath": name,
            "sha256": checksum(b"x"), "sizeBytes": 1 })],
        );
        let refused = install(
            &data,
            &client,
            Kind::Model,
            &manifest,
            IDLE,
            &Progress::default(),
        )
        .await;
        assert_eq!(refused, Err(UNSAFE), "{name}");
    }
    let escaping = json!({ "id": "..", "version": "1.0.0", "files": [] });
    assert_eq!(
        install(
            &data,
            &client,
            Kind::Model,
            &escaping,
            IDLE,
            &Progress::default()
        )
        .await,
        Err(UNSAFE)
    );
    let huge = model(
        "2.0.0",
        &[
            json!({ "url": "https://example.invalid/x", "relativePath": "x",
        "sha256": checksum(b"x"), "sizeBytes": u64::MAX / 2 }),
        ],
    );
    let full = install(
        &data,
        &client,
        Kind::Model,
        &huge,
        IDLE,
        &Progress::default(),
    )
    .await;
    assert_eq!(full, Err(Failure("INSUFFICIENT_DISK")));
    std::fs::remove_dir_all(data.root()).unwrap();
}

/// A real virtual environment, from a wheel made here: no network. It needs an
/// interpreter, given by `RENDERHUB_TEST_PYTHON`.
#[tokio::test]
#[ignore = "needs RENDERHUB_TEST_PYTHON"]
async fn an_environment_is_built_from_the_verified_files_only() {
    let python = std::env::var("RENDERHUB_TEST_PYTHON").unwrap();
    let data = sandbox("venv");
    // A wheel is a zip: the tar of Windows writes it.
    let source = data.root().join("wheel-source");
    let info = source.join("fictional-1.0.dist-info");
    std::fs::create_dir_all(&info).unwrap();
    std::fs::write(source.join("fictional.py"), "VALUE = 1\n").unwrap();
    std::fs::write(
        info.join("METADATA"),
        "Metadata-Version: 2.1\nName: fictional\nVersion: 1.0\n",
    )
    .unwrap();
    std::fs::write(
        info.join("WHEEL"),
        "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
    )
    .unwrap();
    std::fs::write(info.join("RECORD"), "").unwrap();
    let archive = data.root().join("wheel.zip");
    let tar = Path::new(&std::env::var_os("SystemRoot").unwrap())
        .join("System32")
        .join("tar.exe");
    let zipped = std::process::Command::new(tar)
        .args(["-a", "-cf"])
        .arg(&archive)
        .arg("-C")
        .arg(&source)
        .args(["fictional.py", "fictional-1.0.dist-info"])
        .status()
        .unwrap();
    assert!(zipped.success());
    let wheel = std::fs::read(&archive).unwrap();
    let wheel_name = "fictional-1.0-py3-none-any.whl";
    let lock = format!("fictional==1.0 --hash=sha256:{}\n", checksum(&wheel)).into_bytes();
    let served = Arc::new(Mutex::new(Served {
        files: HashMap::from([
            (format!("wheels/{wheel_name}"), wheel.clone()),
            ("requirements.lock".to_owned(), lock.clone()),
        ]),
        ..Served::default()
    }));
    let base = host(served).await;
    let client = client().unwrap();
    // The interpreter normally comes with the files; here the one of the machine is
    // reached by a junction inside the version directory.
    let interpreter = Path::new(&python);
    let provider = |version: &str, imports: &str| {
        let root = directory(&data, Kind::Provider, "fictional", version).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        let linked = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(root.join("runtime"))
            .arg(interpreter.parent().unwrap())
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(linked.success());
        json!({ "providerId": "fictional", "version": version,
            "files": [file(&base, &format!("wheels/{wheel_name}"), &wheel),
                      file(&base, "requirements.lock", &lock)],
            "python": { "interpreter": "runtime/python.exe", "requirements": "requirements.lock",
                        "wheels": "wheels", "imports": [imports] } })
    };
    let good = provider("1.0.0", "fictional");
    install(
        &data,
        &client,
        Kind::Provider,
        &good,
        IDLE,
        &Progress::default(),
    )
    .await
    .unwrap();
    assert_eq!(active(&data, "fictional").as_deref(), Some("1.0.0"));
    let root = directory(&data, Kind::Provider, "fictional", "1.0.0").unwrap();
    assert!(root.join("env/Lib/site-packages/fictional.py").is_file());

    let broken = provider("2.0.0", "absent_module");
    let refused = install(
        &data,
        &client,
        Kind::Provider,
        &broken,
        IDLE,
        &Progress::default(),
    )
    .await;
    assert_eq!(refused, Err(Failure("HEALTH_CHECK_FAILED")));
    assert_eq!(active(&data, "fictional").as_deref(), Some("1.0.0"));
    // The junctions go first: removing the tree must never follow them.
    for version in ["1.0.0", "2.0.0"] {
        let root = directory(&data, Kind::Provider, "fictional", version).unwrap();
        std::fs::remove_dir(root.join("runtime")).unwrap();
    }
    std::fs::remove_dir_all(data.root()).unwrap();
}

#[test]
fn a_package_is_only_written_where_npm_would_put_it() {
    for good in [
        "node_modules/react",
        "node_modules/@remotion/renderer",
        "node_modules/a/node_modules/@b/c",
    ] {
        assert!(package_folder(good).is_some(), "{good}");
    }
    for bad in [
        "node_modules",
        "render/react",
        "node_modules/..",
        "node_modules/.bin",
        "node_modules/a/b",
        "node_modules/@a",
        "node_modules/a/node_modules",
        r"node_modules/a\..\..",
        "node_modules/c:x",
    ] {
        assert!(package_folder(bad).is_none(), "{bad}");
    }
}
