//! What an engine has to offer. Only approved adapters implement it: nothing a
//! client sends is ever executed.
use serde_json::Value;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::AtomicU8;

pub struct InputFile {
    pub name: String,
    pub path: PathBuf,
    pub content_type: String,
}

pub struct Execution {
    /// `operationId@version`
    pub operation: String,
    /// What the pinned version of the operation gives to its engine, or null.
    pub definition: Value,
    pub parameters: Value,
    pub inputs: Vec<InputFile>,
    /// The only directory the provider writes its results in.
    pub outputs: PathBuf,
    /// 0 to 99, reported to the server while running.
    pub progress: Arc<AtomicU8>,
}

pub struct Output {
    pub output_name: String,
    /// Plain file name inside `outputs`.
    pub file: String,
    pub content_type: String,
}

/// One of the categories the server knows.
#[derive(Debug, Clone)]
pub struct ProviderError {
    pub code: &'static str,
    pub retryable: bool,
}

pub type Running<'a> = Pin<Box<dyn Future<Output = Result<Vec<Output>, ProviderError>> + 'a>>;

pub trait Provider: Send + Sync {
    fn operations(&self) -> Vec<String>;

    /// Dropping the future cancels the work: an implementation that starts
    /// processes must kill them then.
    fn execute<'a>(&'a self, execution: &'a Execution) -> Running<'a>;
}
