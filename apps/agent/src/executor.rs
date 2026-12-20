//! Runs one attempt at a time: inputs, computation, transfer, commit. A cut of the
//! network never loses a finished computation, and a refused attempt is dropped.
use crate::cache::Cache;
use crate::data::DataDir;
use crate::link::{self, Shared, State};
use crate::provider::{Execution, InputFile, Provider, ProviderError};
use crate::resources::Stop;
use crate::store::Store;
use crate::workspace::{self, Attempt, Produced};
use crate::{credential, log};
use reqwest::{Client, StatusCode, Url};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;
use tokio::time::{sleep, timeout};

const RENEW: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_secs(10);
const GUARD: Duration = Duration::from_secs(2);
const RETRY: Duration = Duration::from_secs(5);
/// The server reads the whole file to verify it.
const VERIFY_TIMEOUT: Duration = Duration::from_secs(600);
const PART_TIMEOUT: Duration = Duration::from_secs(900);
/// Transfers refused for another reason than the network.
const TRANSFER_TRIES: u32 = 10;

const ASSIGNED: u8 = 0;
const RUNNING: u8 = 1;
const UPLOADING: u8 = 2;

#[derive(Debug)]
enum Refusal {
    /// Worth trying again: network, server or storage away.
    Away,
    /// The attempt is no longer ours.
    Rejected,
    /// The server or the storage said no.
    No,
}

/// Why the work of an attempt ends without commit.
enum End {
    Fail(ProviderError),
    Rejected,
    Cancelled,
}

fn fail(code: &'static str) -> End {
    End::Fail(ProviderError {
        code,
        retryable: true,
    })
}

pub(crate) struct Api {
    client: Client,
    server: Url,
    secret: String,
}

impl Api {
    pub(crate) fn load(data: &DataDir, store: &Store) -> Option<Self> {
        let secret = credential::load(&link::credential_path(data)).ok()??;
        let server = link::server_url(&store.get("server_url").ok()??).ok()?;
        Some(Self {
            client: link::client().ok()?,
            server,
            secret,
        })
    }

    /// The manifests of what this computer should have.
    pub(crate) async fn deployment(&self) -> Result<Value, ()> {
        let url = link::endpoint(&self.server, "/api/v1/worker/deployment");
        let request = self.client.get(url).bearer_auth(&self.secret);
        let answer = request
            .send()
            .await
            .and_then(reqwest::Response::error_for_status);
        answer.map_err(|_| ())?.json().await.map_err(|_| ())
    }

    async fn post(
        &self,
        path: &str,
        body: &Value,
        limit: Option<Duration>,
    ) -> Result<Value, Refusal> {
        let url = link::endpoint(&self.server, &format!("/api/v1/worker{path}"));
        let mut request = self.client.post(url).bearer_auth(&self.secret);
        if !body.is_null() {
            request = request.json(body);
        }
        if let Some(limit) = limit {
            request = request.timeout(limit);
        }
        let answer = request.send().await.map_err(|_| Refusal::Away)?;
        let status = answer.status();
        if status == StatusCode::NO_CONTENT {
            return Ok(Value::Null);
        }
        if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
            return Err(Refusal::Away);
        }
        if status == StatusCode::UNAUTHORIZED {
            return Err(Refusal::Rejected);
        }
        let body: Value = answer.json().await.map_err(|_| Refusal::Away)?;
        if status.is_success() {
            Ok(body)
        } else if body["code"].as_str() == Some("attempt_rejected") {
            Err(Refusal::Rejected)
        } else {
            Err(Refusal::No)
        }
    }
}

/// A link to the storage: HTTPS, or this computer.
fn storage_url(value: &Value) -> Option<Url> {
    let url = Url::parse(value.as_str()?).ok()?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    (url.scheme() == "https" || (url.scheme() == "http" && local)).then_some(url)
}

fn transfer_client() -> Result<Client, reqwest::Error> {
    Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

pub(crate) fn hex(digest: &[u8]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn describe(path: &Path) -> std::io::Result<(u64, String)> {
    let mut file = std::fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 1 << 20];
    let mut size = 0;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            return Ok((size, hex(&hash.finalize())));
        }
        hash.update(&buffer[..read]);
        size += read as u64;
    }
}

fn input_file(item: &Value, path: PathBuf) -> InputFile {
    InputFile {
        name: item["name"].as_str().unwrap_or_default().to_owned(),
        content_type: item["contentType"].as_str().unwrap_or_default().to_owned(),
        path,
    }
}

const REMOVE_TRIES: u32 = 20;

struct Job<'a> {
    data: &'a DataDir,
    api: &'a Api,
    attempt: &'a Attempt,
    token: String,
    phase: AtomicU8,
    progress: Arc<AtomicU8>,
}

impl Job<'_> {
    fn log(&self, message: &str) {
        let id = &self.attempt.attempt_id;
        log::write(&self.data.logs(), &format!("attempt {id}: {message}"));
    }

    fn path(&self, suffix: &str) -> String {
        format!("/attempts/{}{suffix}", self.attempt.attempt_id)
    }

    /// Repeats as long as the server is away: the lease watcher ends the wait if needed.
    async fn call(
        &self,
        suffix: &str,
        mut body: Value,
        limit: Option<Duration>,
    ) -> Result<Value, Refusal> {
        body["leaseToken"] = json!(self.token);
        loop {
            match self.api.post(&self.path(suffix), &body, limit).await {
                Err(Refusal::Away) => sleep(RETRY).await,
                answer => return answer,
            }
        }
    }

    /// Renews the lease while the work goes on. Returns only when it must stop.
    async fn watch(&self, shared: &Shared) -> End {
        loop {
            let phase = usize::from(self.phase.load(Ordering::Relaxed));
            let name = ["assigned", "running", "uploading"][phase];
            let body = json!({
                "leaseToken": self.token,
                "phase": name,
                "progress": self.progress.load(Ordering::Relaxed),
            });
            match self.api.post(&self.path("/renew"), &body, None).await {
                Ok(answer) if answer["cancelRequested"].as_bool() == Some(true) => {
                    return End::Cancelled;
                }
                Err(Refusal::Rejected) => return End::Rejected,
                _ => {}
            }
            tokio::select! {
                () = sleep(RENEW) => {}
                () = shared.cancel_hint.notified() => {}
            }
        }
    }

    /// Watches the resource policy while the job computes. Returns only to stop it.
    async fn guard(&self, shared: &Shared) -> End {
        let store = Store::open(&self.data.database()).ok();
        let seen = store
            .as_ref()
            .and_then(|store| store.get(crate::governor::EMERGENCY_KEY).ok().flatten());
        loop {
            sleep(GUARD).await;
            let emergency = store.as_ref().is_some_and(|store| {
                store.get(crate::governor::EMERGENCY_KEY).ok().flatten() != seen
            });
            // Once the work is done only the emergency stop cuts it: the files are worth sending.
            let stop = if emergency {
                Some(Stop::EmergencyStop)
            } else if usize::from(self.phase.load(Ordering::Relaxed)) < usize::from(UPLOADING) {
                shared.board.get().stop
            } else {
                None
            };
            if let Some(stop) = stop {
                self.log(&format!("stopped: {}", stop.log()));
                return End::Fail(ProviderError {
                    code: stop.error_code(),
                    retryable: true,
                });
            }
        }
    }

    async fn download(&self, client: &Client) -> Result<Vec<InputFile>, End> {
        let cache = Cache::open(self.data);
        let mut tries = 0;
        'links: loop {
            let answer = self
                .call("/inputs", json!({}), None)
                .await
                .map_err(|refusal| match refusal {
                    Refusal::Rejected => End::Rejected,
                    _ => fail("TRANSFER_ERROR"),
                })?;
            let mut files = Vec::new();
            let mut reused = 0;
            for (index, item) in answer["items"].as_array().into_iter().flatten().enumerate() {
                let path = self
                    .attempt
                    .directory
                    .join("inputs")
                    .join(index.to_string());
                if cache.take(item, &path) {
                    reused += 1;
                    files.push(input_file(item, path));
                    continue;
                }
                if let Err(refusal) = fetch(client, item, &path).await {
                    if !matches!(refusal, Refusal::Away) {
                        tries += 1;
                    }
                    if tries >= TRANSFER_TRIES {
                        return Err(fail("TRANSFER_ERROR"));
                    }
                    sleep(RETRY).await;
                    continue 'links;
                }
                cache.keep(item, &path);
                files.push(input_file(item, path));
            }
            if reused > 0 {
                self.log(&format!(
                    "{reused} of {} inputs from the cache",
                    files.len()
                ));
            }
            return Ok(files);
        }
    }

    async fn compute(
        &self,
        client: &Client,
        provider: &dyn Provider,
    ) -> Result<Vec<Produced>, End> {
        let claim = &self.attempt.claim;
        let inputs = self.download(client).await?;
        let execution = Execution {
            operation: format!(
                "{}@{}",
                claim["job"]["operationId"].as_str().unwrap_or_default(),
                claim["job"]["version"].as_str().unwrap_or_default()
            ),
            definition: claim["execution"].clone(),
            parameters: claim["job"]["parameters"].clone(),
            inputs,
            outputs: self.attempt.directory.join("outputs"),
            progress: self.progress.clone(),
        };
        self.phase.store(RUNNING, Ordering::Relaxed);
        self.log("executing");
        let limit = Duration::from_secs(claim["timeoutSeconds"].as_u64().unwrap_or(3600));
        let outputs = timeout(limit, provider.execute(&execution))
            .await
            .map_err(|_| fail("EXECUTION_TIMEOUT"))?
            .map_err(End::Fail)?;
        let mut produced = Vec::new();
        for output in outputs {
            if !workspace::plain_name(&output.file) {
                return Err(fail("INTERNAL_ERROR"));
            }
            let (size, sha256) = describe(&execution.outputs.join(&output.file))
                .map_err(|_| fail("INTERNAL_ERROR"))?;
            produced.push(Produced {
                output_name: output.output_name,
                file: output.file,
                content_type: output.content_type,
                size,
                sha256,
            });
        }
        // From here on nothing is computed again.
        self.attempt
            .record(&produced)
            .map_err(|_| fail("INTERNAL_ERROR"))?;
        Ok(produced)
    }

    async fn upload(&self, client: &Client, output: &Produced) -> Result<(), End> {
        let path = self.attempt.directory.join("outputs").join(&output.file);
        let file = json!({
            "outputName": output.output_name, "name": output.file, "contentType": output.content_type,
            "sizeBytes": output.size, "sha256": output.sha256,
        });
        let mut tries = 0;
        'links: while tries < TRANSFER_TRIES {
            // Asking again gives fresh links, for the missing parts only.
            let prepared = self
                .call("/uploads", file.clone(), None)
                .await
                .map_err(|refusal| match refusal {
                    Refusal::Rejected => End::Rejected,
                    _ => fail("INTERNAL_ERROR"),
                })?;
            if prepared["verified"].as_bool() == Some(true) {
                return Ok(());
            }
            for part in prepared["parts"].as_array().into_iter().flatten() {
                if let Err(refusal) = send(client, &path, part).await {
                    if !matches!(refusal, Refusal::Away) {
                        tries += 1;
                    }
                    sleep(RETRY).await;
                    continue 'links;
                }
            }
            let id = prepared["uploadId"]
                .as_str()
                .filter(|id| workspace::plain_name(id))
                .ok_or_else(|| fail("INTERNAL_ERROR"))?;
            let suffix = format!("/uploads/{id}/complete");
            match self.call(&suffix, json!({}), Some(VERIFY_TIMEOUT)).await {
                Ok(_) => return Ok(()),
                Err(Refusal::Rejected) => return Err(End::Rejected),
                Err(_) => tries += 1,
            }
        }
        Err(fail("TRANSFER_ERROR"))
    }

    async fn work(&self, provider: Option<&dyn Provider>) -> Result<(), End> {
        let client = transfer_client().map_err(|_| fail("INTERNAL_ERROR"))?;
        let produced = match (self.attempt.produced(), provider) {
            (Some(produced), _) => produced,
            (None, Some(provider)) => self.compute(&client, provider).await?,
            (None, None) => return Err(fail("PROVIDER_UNAVAILABLE")),
        };
        self.phase.store(UPLOADING, Ordering::Relaxed);
        self.log("uploading");
        for output in &produced {
            self.upload(&client, output).await?;
        }
        match self
            .call("/complete", json!({}), Some(VERIFY_TIMEOUT))
            .await
        {
            Ok(answer) if answer["cancelRequested"].as_bool() == Some(true) => Err(End::Cancelled),
            Ok(_) => Ok(()),
            Err(Refusal::Rejected) => Err(End::Rejected),
            Err(_) => Err(fail("INTERNAL_ERROR")),
        }
    }

    async fn report(&self, failure: &ProviderError) {
        let body = json!({ "code": failure.code, "message": failure.code, "retryable": failure.retryable });
        // A refusal means the server has already closed the attempt.
        let _ = self.call("/fail", body, None).await;
    }

    /// Ends the attempt one way or another, then frees the workspace.
    async fn finish(&self, shared: &Shared, provider: Option<&dyn Provider>, resumed: bool) {
        let outcome = if resumed && self.attempt.produced().is_none() {
            // The computation was cut by a stop of the agent: it is lost.
            Err(fail("PROVIDER_CRASH"))
        } else {
            tokio::select! {
                end = self.watch(shared) => Err(end),
                end = self.guard(shared) => Err(end),
                result = self.work(provider) => result,
            }
        };
        match outcome {
            Ok(()) => self.log("completed"),
            Err(End::Rejected) => self.log("refused by the server, result dropped"),
            Err(End::Cancelled) => {
                self.log("cancelled");
                self.report(&ProviderError {
                    code: "CANCELLED",
                    retryable: false,
                })
                .await;
            }
            Err(End::Fail(failure)) => {
                self.log(&format!("failed: {}", failure.code));
                self.report(&failure).await;
            }
        }
        // The processes of a stopped job may hold their files a moment longer, and
        // a directory left behind is never looked at again.
        for tries in 1..=REMOVE_TRIES {
            match self.attempt.remove() {
                Ok(()) => break,
                Err(error) if tries == REMOVE_TRIES => {
                    self.log(&format!("workspace not removed: {error}"));
                }
                Err(_) => sleep(Duration::from_millis(500)).await,
            }
        }
    }
}

async fn fetch(client: &Client, item: &Value, path: &Path) -> Result<(), Refusal> {
    let url = storage_url(&item["url"]).ok_or(Refusal::No)?;
    let mut answer = client.get(url).send().await.map_err(|_| Refusal::Away)?;
    if !answer.status().is_success() {
        return Err(Refusal::No);
    }
    let expected = item["sizeBytes"].as_u64().unwrap_or(0);
    let mut file = std::fs::File::create(path).map_err(|_| Refusal::No)?;
    let mut hash = Sha256::new();
    let mut size = 0;
    while let Some(chunk) = answer.chunk().await.map_err(|_| Refusal::Away)? {
        size += chunk.len() as u64;
        if size > expected {
            return Err(Refusal::No);
        }
        hash.update(&chunk);
        file.write_all(&chunk).map_err(|_| Refusal::No)?;
    }
    if size == expected && item["sha256"].as_str() == Some(&hex(&hash.finalize())) {
        Ok(())
    } else {
        Err(Refusal::No)
    }
}

async fn send(client: &Client, path: &Path, part: &Value) -> Result<(), Refusal> {
    let url = storage_url(&part["url"]).ok_or(Refusal::No)?;
    let mut file = std::fs::File::open(path).map_err(|_| Refusal::No)?;
    file.seek(SeekFrom::Start(part["offset"].as_u64().unwrap_or(0)))
        .map_err(|_| Refusal::No)?;
    let mut bytes = Vec::new();
    file.take(part["length"].as_u64().unwrap_or(0))
        .read_to_end(&mut bytes)
        .map_err(|_| Refusal::No)?;
    let mut request = client.put(url).timeout(PART_TIMEOUT).body(bytes);
    for (name, value) in part["headers"].as_object().into_iter().flatten() {
        request = request.header(name, value.as_str().unwrap_or_default());
    }
    let answer = request.send().await.map_err(|_| Refusal::Away)?;
    if answer.status().is_success() {
        Ok(())
    } else if answer.status().is_server_error() {
        Err(Refusal::Away)
    } else {
        Err(Refusal::No)
    }
}

/// Finishes what was left, then takes jobs one at a time while online.
pub async fn run(
    data: &DataDir,
    shared: &Shared,
    provider: Option<&dyn Provider>,
) -> Result<(), crate::store::Error> {
    let store = Store::open(&data.database())?;
    // What is on disk when the agent starts was cut by its previous stop.
    let mut left: Vec<String> = workspace::pending(data)
        .into_iter()
        .map(|attempt| attempt.attempt_id)
        .collect();
    loop {
        if let Some(api) = Api::load(data, &store) {
            let mut pending = workspace::pending(data);
            if pending.is_empty()
                && provider.is_some()
                && shared.get() == State::Online
                // Schedule, thresholds and pauses: a new job only starts when all allow it.
                && shared.board.get().unavailable.is_none()
                // An update being checked may still be undone: no job in the meantime.
                && !crate::update::in_progress(data)
                && let Ok(claim) = api.post("/claim", &Value::Null, None).await
                && !claim.is_null()
            {
                match Attempt::create(data, claim) {
                    Ok(attempt) => pending.push(attempt),
                    Err(error) => {
                        log::write(&data.logs(), &format!("claim not recorded: {error}"));
                    }
                }
            }
            if let Some(attempt) = pending.first() {
                let resumed = left.contains(&attempt.attempt_id);
                match attempt.lease_token() {
                    Ok(token) => {
                        let phase = if resumed { UPLOADING } else { ASSIGNED };
                        let job = Job {
                            data,
                            api: &api,
                            attempt,
                            token,
                            phase: AtomicU8::new(phase),
                            progress: Arc::new(AtomicU8::new(0)),
                        };
                        job.finish(shared, provider, resumed).await;
                    }
                    Err(error) => {
                        // Without its token the attempt can only expire on the server.
                        let message = format!(
                            "attempt {} of job {} unreadable: {error}",
                            attempt.attempt_id, attempt.job_id
                        );
                        log::write(&data.logs(), &message);
                        let _ = attempt.remove();
                    }
                }
                left.retain(|id| *id != attempt.attempt_id);
                continue;
            }
        }
        tokio::select! {
            () = sleep(POLL) => {}
            () = shared.work_hint.notified() => {}
        }
    }
}
