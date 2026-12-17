//! Deterministic engine for tests. Only built with the `mock-provider` feature,
//! never in a released agent.
use crate::provider::{Execution, Output, Provider, ProviderError, Running};
use std::sync::atomic::Ordering;
use std::time::Duration;

pub struct Mock;

impl Provider for Mock {
    fn operations(&self) -> Vec<String> {
        vec!["mock.render@1.0.0".to_owned()]
    }

    fn execute<'a>(&'a self, execution: &'a Execution) -> Running<'a> {
        Box::pin(async move {
            let number =
                |name: &str, default: u64| execution.parameters[name].as_u64().unwrap_or(default);
            let steps = (number("durationMs", 100) / 100).max(1);
            for step in 0..steps {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let percent = u8::try_from(step * 100 / steps).unwrap_or(99);
                execution.progress.store(percent, Ordering::Relaxed);
            }
            if execution.parameters["fail"].as_bool() == Some(true) {
                return Err(ProviderError {
                    code: "PROVIDER_CRASH",
                    retryable: true,
                });
            }
            let failed = |_| ProviderError {
                code: "INTERNAL_ERROR",
                retryable: true,
            };
            let mut seed = Vec::new();
            for input in &execution.inputs {
                seed.extend(std::fs::read(&input.path).map_err(failed)?);
            }
            if seed.is_empty() {
                seed = (0..=255).collect();
            }
            let size = usize::try_from(number("sizeBytes", 64).max(8)).unwrap_or(64);
            let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
            bytes.extend(seed.iter().cycle().take(size - bytes.len()));
            std::fs::write(execution.outputs.join("result.png"), bytes).map_err(failed)?;
            Ok(vec![Output {
                output_name: "image".to_owned(),
                file: "result.png".to_owned(),
                content_type: "image/png".to_owned(),
            }])
        })
    }
}
