//! Deterministic engine for tests. Only built with the `mock-provider` feature,
//! which a release build refuses.
//!
//! Operations: `mock.render` (PNG), `mock.audio` (WAV), `mock.video` (an MP4
//! header, not playable). Parameters: `durationMs`, `sizeBytes` and `fault`
//! (`crash`, `oom`, `invalid`, `unavailable`, `hang`). The same parameters and
//! inputs always give the same bytes.
use crate::provider::{Execution, Output, Provider, ProviderError, Running};
use sha2::{Digest, Sha256};
use std::io::{self, Read};
use std::sync::atomic::Ordering;
use std::time::Duration;

pub struct Mock;

/// Operation, output name, file and content type.
const KINDS: [(&str, &str, &str, &str); 3] = [
    ("mock.render@1.0.0", "image", "result.png", "image/png"),
    ("mock.audio@1.0.0", "audio", "result.wav", "audio/wav"),
    ("mock.video@1.0.0", "video", "result.mp4", "video/mp4"),
];

fn fault(name: &str) -> Option<ProviderError> {
    let (code, retryable) = match name {
        "crash" => ("PROVIDER_CRASH", true),
        "oom" => ("RESOURCE_EXHAUSTED", true),
        // The connection to the engine is lost in the middle of the work.
        "unavailable" => ("PROVIDER_UNAVAILABLE", true),
        "invalid" => ("VALIDATION_ERROR", false),
        _ => return None,
    };
    Some(ProviderError { code, retryable })
}

fn seed(execution: &Execution) -> io::Result<Vec<u8>> {
    let mut hash = Sha256::new();
    // The keys of a JSON object are kept sorted: equal parameters give equal text.
    hash.update(execution.parameters.to_string());
    for input in &execution.inputs {
        let mut file = std::fs::File::open(&input.path)?;
        let mut buffer = vec![0; 64 * 1024];
        loop {
            let read = file.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            hash.update(&buffer[..read]);
        }
    }
    Ok(hash.finalize().to_vec())
}

fn filler(seed: &[u8], length: usize) -> impl Iterator<Item = u8> {
    seed.iter().copied().cycle().take(length)
}

// The checksum of PNG chunks.
fn crc32(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(!0, |crc, byte| {
        (0..8).fold(crc ^ u32::from(*byte), |crc, _| {
            (crc >> 1) ^ (0xEDB8_8320 & 0_u32.wrapping_sub(crc & 1))
        })
    })
}

fn chunk(png: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    let start = png.len() + 4;
    png.extend(u32::try_from(data.len()).unwrap_or(0).to_be_bytes());
    png.extend(kind);
    png.extend(data);
    let crc = crc32(&png[start..]);
    png.extend(crc.to_be_bytes());
}

/// A valid 1×1 grey image, padded to `size` by a chunk that viewers ignore.
fn png(seed: &[u8], size: usize) -> Vec<u8> {
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    chunk(&mut png, b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
    // One line: no filter, then the pixel, in an uncompressed zlib stream.
    let pixel = seed.first().copied().unwrap_or(0);
    let low = u32::from(pixel) + 1;
    let adler = ((low + 1) << 16 | low).to_be_bytes();
    let mut data = vec![0x78, 0x01, 0x01, 0x02, 0x00, 0xFD, 0xFF, 0x00, pixel];
    data.extend(adler);
    // What is there, this frame of 12 bytes, the data chunk and the end still need.
    if let Some(padding) = size.checked_sub(png.len() + 12 + (12 + data.len()) + 12) {
        chunk(
            &mut png,
            b"mOck",
            &filler(seed, padding).collect::<Vec<u8>>(),
        );
    }
    chunk(&mut png, b"IDAT", &data);
    chunk(&mut png, b"IEND", &[]);
    png
}

/// Valid 8 bit mono PCM at 8 kHz.
fn wav(seed: &[u8], size: usize) -> Vec<u8> {
    let samples = u32::try_from(size.saturating_sub(44).max(1)).unwrap_or(1);
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + samples).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16_u32.to_le_bytes());
    // PCM, one channel.
    wav.extend([1, 0, 1, 0]);
    // Samples and bytes per second.
    wav.extend(8000_u32.to_le_bytes());
    wav.extend(8000_u32.to_le_bytes());
    // One byte per sample of 8 bits.
    wav.extend([1, 0, 8, 0]);
    wav.extend(b"data");
    wav.extend(samples.to_le_bytes());
    wav.extend(filler(seed, samples as usize));
    wav
}

/// The boxes that identify an MP4 file, and no picture.
fn mp4(seed: &[u8], size: usize) -> Vec<u8> {
    let mut mp4 = 24_u32.to_be_bytes().to_vec();
    mp4.extend(b"ftypisom\0\0\0\0isommp41");
    let free = size.saturating_sub(24).max(8);
    mp4.extend(u32::try_from(free).unwrap_or(8).to_be_bytes());
    mp4.extend(b"free");
    mp4.extend(filler(seed, free - 8));
    mp4
}

impl Provider for Mock {
    fn operations(&self) -> Vec<String> {
        KINDS.iter().map(|kind| kind.0.to_owned()).collect()
    }

    fn execute<'a>(&'a self, execution: &'a Execution) -> Running<'a> {
        Box::pin(async move {
            let number =
                |name: &str, default: u64| execution.parameters[name].as_u64().unwrap_or(default);
            let asked = execution.parameters["fault"].as_str().unwrap_or_default();
            let steps = (number("durationMs", 100) / 100).max(1);
            for step in 0..steps {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let percent = u8::try_from(step * 100 / steps).unwrap_or(99);
                execution.progress.store(percent, Ordering::Relaxed);
            }
            if asked == "hang" {
                // Only a cancellation or the time limit ends it.
                std::future::pending::<()>().await;
            }
            if let Some(error) = fault(asked) {
                return Err(error);
            }
            let internal = ProviderError {
                code: "INTERNAL_ERROR",
                retryable: true,
            };
            let &(_, output_name, file, content_type) = KINDS
                .iter()
                .find(|kind| kind.0 == execution.operation)
                .ok_or(ProviderError {
                    code: "PROVIDER_UNAVAILABLE",
                    retryable: true,
                })?;
            let seed = seed(execution).map_err(|_| internal.clone())?;
            let size = usize::try_from(number("sizeBytes", 128)).unwrap_or(128);
            let bytes = match content_type {
                "audio/wav" => wav(&seed, size),
                "video/mp4" => mp4(&seed, size),
                _ => png(&seed, size),
            };
            std::fs::write(execution.outputs.join(file), bytes).map_err(|_| internal)?;
            Ok(vec![Output {
                output_name: output_name.to_owned(),
                file: file.to_owned(),
                content_type: content_type.to_owned(),
            }])
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::sync::Arc;
    use std::sync::atomic::AtomicU8;

    async fn run(operation: &str, parameters: Value) -> Result<Vec<u8>, &'static str> {
        let outputs = std::env::temp_dir().join(format!("renderhub-mock-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&outputs).unwrap();
        let execution = Execution {
            operation: operation.to_owned(),
            definition: Value::Null,
            parameters,
            inputs: Vec::new(),
            outputs: outputs.clone(),
            progress: Arc::new(AtomicU8::new(0)),
        };
        let result = Mock.execute(&execution).await;
        let bytes = result
            .map(|produced| std::fs::read(outputs.join(&produced[0].file)).unwrap())
            .map_err(|error| error.code);
        std::fs::remove_dir_all(outputs).unwrap();
        bytes
    }

    #[tokio::test]
    async fn outputs_depend_only_on_the_request() {
        // The reference value of the CRC-32 used by PNG.
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        for (operation, ..) in KINDS {
            let first = run(operation, json!({ "sizeBytes": 500 })).await.unwrap();
            assert_eq!(first.len(), 500, "{operation}");
            assert_eq!(
                run(operation, json!({ "sizeBytes": 500 })).await.unwrap(),
                first
            );
            let other = run(operation, json!({ "sizeBytes": 500, "durationMs": 100 })).await;
            assert_ne!(other.unwrap(), first);
        }
        // Too small for padding: still an image.
        let smallest = run(KINDS[0].0, json!({ "sizeBytes": 8 })).await.unwrap();
        assert_eq!(smallest.len(), 70);
    }

    #[tokio::test]
    async fn each_fault_has_its_category() {
        for (name, code) in [
            ("crash", "PROVIDER_CRASH"),
            ("oom", "RESOURCE_EXHAUSTED"),
            ("invalid", "VALIDATION_ERROR"),
            ("unavailable", "PROVIDER_UNAVAILABLE"),
        ] {
            assert_eq!(run(KINDS[0].0, json!({ "fault": name })).await, Err(code));
        }
        let hang = run(KINDS[0].0, json!({ "fault": "hang" }));
        assert!(
            tokio::time::timeout(Duration::from_millis(400), hang)
                .await
                .is_err()
        );
    }
}
