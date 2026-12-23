//! The outbound link with the server: enrollment, synchronisation and the persistent
//! connection. The agent never listens on a port.
use crate::data::DataDir;
use crate::store::Store;
use crate::{VERSION, credential, log};
use futures_util::{SinkExt, StreamExt};
use reqwest::{Client, StatusCode, Url};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::error::Error;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Notify;
use tokio::time::{Instant, sleep, timeout};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Message, protocol::frame::coding::CloseCode};

const HEARTBEAT: Duration = Duration::from_secs(15);
const RESYNC: Duration = Duration::from_secs(60);
const SILENT: Duration = Duration::from_secs(45);
const TIMEOUT: Duration = Duration::from_secs(30);

type Failure = Box<dyn Error + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    NotEnrolled,
    Connecting,
    Online,
    Offline,
    Refused,
    VersionMismatch,
}

impl State {
    pub fn code(self) -> &'static str {
        match self {
            Self::NotEnrolled => "not_enrolled",
            Self::Connecting => "connecting",
            Self::Online => "online",
            Self::Offline => "offline",
            Self::Refused => "refused",
            Self::VersionMismatch => "version_mismatch",
        }
    }

    /// Shown in the tray menu.
    pub fn label(self) -> &'static str {
        match self {
            Self::NotEnrolled => "Non enrôlé",
            Self::Connecting => "Connexion…",
            Self::Online => "Connecté",
            Self::Offline => "Hors ligne",
            Self::Refused => "Identifiant refusé",
            Self::VersionMismatch => "Version à mettre à jour",
        }
    }
}

/// What the tray reads, also kept in the database for `status`.
#[derive(Clone)]
pub struct Shared {
    state: Arc<Mutex<State>>,
    /// Hints of the server, which wake the executor before its next poll.
    pub work_hint: Arc<Notify>,
    pub cancel_hint: Arc<Notify>,
    /// The wanted configuration changed.
    pub config_hint: Arc<Notify>,
    /// Something worth telling the server at once.
    pub sync_hint: Arc<Notify>,
    /// The policy or a local pause changed: measure and decide again at once.
    pub resources_hint: Arc<Notify>,
    /// What the governor decided from the measures and the policy.
    pub board: crate::resources::Board,
    installs: Arc<Mutex<BTreeMap<InstallKey, Option<InstallFailure>>>>,
    /// The download of the one item being installed.
    pub(crate) progress: Arc<crate::installer::Progress>,
    offers: Arc<Mutex<Vec<Value>>>,
    /// The version the server asks this computer to install.
    update: Arc<Mutex<Option<Value>>>,
    pub update_hint: Arc<Notify>,
}

use crate::installer::Failure as InstallFailure;
/// Kind, identifier and version of an item being installed or failed.
pub type InstallKey = (crate::installer::Kind, String, String);

impl Default for Shared {
    fn default() -> Self {
        Self {
            state: Arc::new(Mutex::new(State::NotEnrolled)),
            work_hint: Arc::default(),
            cancel_hint: Arc::default(),
            config_hint: Arc::default(),
            sync_hint: Arc::default(),
            resources_hint: Arc::default(),
            board: crate::resources::Board::default(),
            installs: Arc::default(),
            progress: Arc::default(),
            offers: Arc::default(),
            update: Arc::default(),
            update_hint: Arc::default(),
        }
    }
}

impl Shared {
    pub fn get(&self) -> State {
        *self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn locked(&self) -> std::sync::MutexGuard<'_, BTreeMap<InstallKey, Option<InstallFailure>>> {
        self.installs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The operations the server would give to this computer.
    pub(crate) fn offers(&self) -> Vec<Value> {
        self.offers
            .lock()
            .map(|list| list.clone())
            .unwrap_or_default()
    }

    pub(crate) fn set_offers(&self, offers: &Value) {
        let offers = offers.as_array().cloned().unwrap_or_default();
        if let Ok(mut known) = self.offers.lock()
            && *known != offers
        {
            *known = offers;
            self.sync_hint.notify_one();
        }
    }

    pub(crate) fn update(&self) -> Option<Value> {
        self.update.lock().ok().and_then(|update| update.clone())
    }

    fn set_update(&self, offer: &Value) {
        if let Ok(mut update) = self.update.lock() {
            *update = offer.is_object().then(|| offer.clone());
        }
        if offer.is_object() {
            self.update_hint.notify_one();
        }
    }

    /// `None` while installing.
    pub fn installs(&self) -> Vec<(InstallKey, Option<InstallFailure>)> {
        self.locked().clone().into_iter().collect()
    }

    pub(crate) fn install_failure(&self, key: &InstallKey) -> Option<InstallFailure> {
        self.locked().get(key).copied().flatten()
    }

    pub(crate) fn set_install(&self, key: InstallKey, failure: Option<InstallFailure>) {
        self.locked().insert(key, failure);
    }

    pub(crate) fn clear_install(&self, key: &InstallKey) {
        self.locked().remove(key);
    }

    pub(crate) fn forget_installs(&self) {
        self.locked().clear();
    }

    fn set(&self, data: &DataDir, store: &Store, state: State) {
        let mut current = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if *current != state {
            log::write(&data.logs(), &format!("link {}", state.code()));
            *current = state;
            if state == State::Online {
                // The configuration may have changed while away.
                self.config_hint.notify_one();
            }
        }
        // A locked database only delays what `status` shows.
        let _ = store.set("link", state.code());
    }
}

/// HTTPS only: plain HTTP is accepted for a server on this computer, for development.
pub fn server_url(input: &str) -> Result<Url, &'static str> {
    let url = Url::parse(input.trim()).map_err(|_| "this is not a URL")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err("the server URL must use https");
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("the server URL must not carry credentials, a query or a fragment");
    }
    Ok(url)
}

pub(crate) fn endpoint(server: &Url, path: &str) -> String {
    format!("{}{path}", server.as_str().trim_end_matches('/'))
}

pub(crate) fn client() -> Result<Client, reqwest::Error> {
    // A redirection is never followed: it could carry the token or the credential elsewhere.
    Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

pub(crate) fn credential_path(data: &DataDir) -> std::path::PathBuf {
    data.root().join("config").join("credential.bin")
}

/// Exchanges a single-use token for the credential of this installation.
pub async fn enroll(data: &DataDir, server: &Url, token: &str) -> Result<String, Failure> {
    let store = Store::open(&data.database())?;
    let answer = client()?
        .post(endpoint(server, "/api/v1/worker/enroll"))
        .json(&json!({
            "enrollmentToken": token,
            "version": VERSION,
            "installationId": store.installation_id()?,
            "os": crate::system::description(),
            "inventory": crate::system::inventory(&[]),
        }))
        .send()
        .await?;
    match answer.status() {
        StatusCode::CREATED => {}
        StatusCode::UNAUTHORIZED => return Err("the token is unknown, used or expired".into()),
        status => return Err(format!("the server answered {status}").into()),
    }
    let body: Value = answer.json().await?;
    let (Some(worker), Some(secret)) = (body["workerId"].as_str(), body["credential"].as_str())
    else {
        return Err("unexpected answer of the server".into());
    };
    store.set("server_url", server.as_str())?;
    store.set("worker_id", worker)?;
    credential::save(&credential_path(data), secret)?;
    log::write(&data.logs(), &format!("enrolled as worker {worker}"));
    Ok(worker.to_owned())
}

#[derive(Debug)]
struct Refused;

impl std::fmt::Display for Refused {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("the server refused the credential")
    }
}

impl Error for Refused {}

struct Session<'a> {
    data: &'a DataDir,
    store: &'a Store,
    shared: &'a Shared,
    client: Client,
    server: Url,
    secret: String,
    operations: &'a dyn Fn() -> Vec<String>,
}

impl Session<'_> {
    /// Says what this agent is, and receives what is wanted of it.
    async fn sync(&self) -> Result<State, Failure> {
        use crate::installer::{Kind, report};
        let mut inventory = crate::system::inventory(&(self.operations)());
        inventory["providers"] = json!(report(self.data, self.shared, Kind::Provider));
        inventory["models"] = json!(report(self.data, self.shared, Kind::Model));
        let unavailable = self.shared.board.get().unavailable;
        inventory["availability"] = json!({
            "available": unavailable.is_none(),
            "reason": unavailable.map(crate::resources::Reason::code),
        });
        let applied = self.store.get("applied_revision")?;
        let report = crate::update::report_to_send(self.data);
        let mut request = json!({
                "version": VERSION,
                "appliedRevision": applied.and_then(|value| value.parse::<u64>().ok()).unwrap_or(0),
                "inventory": inventory,
                // Lets the server drop at once an attempt whose claim never arrived.
                "localAttempt": crate::workspace::pending(self.data)
                    .first()
                    .map(|attempt| json!({ "attemptId": attempt.attempt_id })),
        });
        if let Some(report) = &report {
            request["update"] = report.clone();
        }
        let answer = self
            .client
            .post(endpoint(&self.server, "/api/v1/worker/sync"))
            .bearer_auth(&self.secret)
            .json(&request)
            .send()
            .await?;
        if answer.status() == StatusCode::UNAUTHORIZED {
            return Err(Refused.into());
        }
        let body: Value = answer.error_for_status()?.json().await?;
        if let Some(report) = &report {
            crate::update::report_sent(self.data, report);
        }
        self.shared.set_update(&body["update"]);
        if let Some(revision) = body["desiredRevision"].as_u64() {
            let revision = revision.to_string();
            if self.store.get("desired_revision")?.as_ref() != Some(&revision) {
                self.store.set("desired_revision", &revision)?;
                self.shared.config_hint.notify_one();
            }
        }
        // Applied as received: it takes no installation, and the last one survives a restart.
        let policy = body["desiredConfig"]["resources"].to_string();
        if self.store.get(crate::governor::POLICY_KEY)?.as_ref() != Some(&policy) {
            self.store.set(crate::governor::POLICY_KEY, &policy)?;
            self.shared.resources_hint.notify_one();
        }
        let state = if body["requiredVersion"].as_str() == Some(VERSION) {
            State::Online
        } else {
            State::VersionMismatch
        };
        Ok(state)
    }

    fn worker_state(&self) -> &'static str {
        use crate::resources::Reason;
        match self.shared.board.get().unavailable {
            Some(Reason::Paused | Reason::LocalPause | Reason::OutOfSchedule) => "paused",
            Some(_) => "degraded",
            None if (self.operations)().is_empty() => "degraded",
            None => "ready",
        }
    }

    /// Returns only with the reason why the connection ended.
    async fn run(&self) -> Result<(), Failure> {
        let state = self.sync().await?;
        let mut url = endpoint(&self.server, "/ws/workers");
        url.replace_range(..4, "ws");
        let mut request = url.into_client_request()?;
        let mut authorization: tokio_tungstenite::tungstenite::http::HeaderValue =
            format!("Bearer {}", self.secret).parse()?;
        authorization.set_sensitive(true);
        request.headers_mut().insert("authorization", authorization);
        let (mut socket, _) = timeout(TIMEOUT, tokio_tungstenite::connect_async(request)).await??;
        self.shared.set(self.data, self.store, state);

        let mut heartbeat = tokio::time::interval(HEARTBEAT);
        let mut resync = tokio::time::interval_at(Instant::now() + RESYNC, RESYNC);
        let mut heard = Instant::now();
        loop {
            tokio::select! {
                _ = heartbeat.tick() => {
                    if heard.elapsed() > SILENT {
                        return Err("the server is silent".into());
                    }
                    let applied = self.store.get("applied_revision")?;
                    let applied = applied.and_then(|value| value.parse::<u64>().ok()).unwrap_or(0);
                    let message = json!({
                        "type": "worker.heartbeat",
                        "eventId": uuid::Uuid::new_v4().to_string(),
                        "timestamp": log::now(),
                        "payload": { "version": VERSION, "appliedRevision": applied, "workerState": self.worker_state() },
                    });
                    socket.send(Message::text(message.to_string())).await?;
                    if let Some(metrics) = self.shared.board.get().metrics {
                        let message = json!({
                            "type": "worker.metrics",
                            "eventId": uuid::Uuid::new_v4().to_string(),
                            "timestamp": log::now(),
                            "payload": metrics.to_json(),
                        });
                        socket.send(Message::text(message.to_string())).await?;
                    }
                    socket.send(Message::Ping(Vec::new().into())).await?;
                }
                _ = resync.tick() => self.shared.set(self.data, self.store, self.sync().await?),
                () = self.shared.sync_hint.notified() => {
                    self.shared.set(self.data, self.store, self.sync().await?);
                }
                received = socket.next() => match received {
                    None => return Err("connection closed".into()),
                    Some(Err(error)) => return Err(error.into()),
                    Some(Ok(Message::Close(frame))) => {
                        return Err(match frame {
                            Some(frame) if frame.code == CloseCode::from(4401) => Refused.into(),
                            _ => "connection closed by the server".into(),
                        });
                    }
                    Some(Ok(message)) => {
                        heard = Instant::now();
                        let Message::Text(text) = message else { continue };
                        let kind = serde_json::from_str::<Value>(&text)
                            .ok()
                            .and_then(|value| value["type"].as_str().map(str::to_owned));
                        match kind.as_deref() {
                            Some("config.changed" | "worker.sync_required") => {
                                self.shared.set(self.data, self.store, self.sync().await?);
                            }
                            Some("job.available") => self.shared.work_hint.notify_one(),
                            Some("job.cancel") => self.shared.cancel_hint.notify_one(),
                            _ => {}
                        }
                    }
                }
            }
        }
    }
}

/// Exponential, from 1 s to 1 min, spread by up to 20 % either way.
fn backoff(failures: u32) -> Duration {
    let base = Duration::from_secs(1 << failures.min(6)).min(Duration::from_secs(60));
    let random = u32::from(uuid::Uuid::new_v4().as_bytes()[0]);
    base * (80 + random * 40 / 255) / 100
}

fn changed_at(path: &std::path::Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(path)
        .and_then(|file| file.modified())
        .ok()
}

/// Keeps the link up for as long as the agent runs.
pub async fn maintain(
    data: &DataDir,
    shared: &Shared,
    operations: &dyn Fn() -> Vec<String>,
) -> Result<(), Failure> {
    let store = Store::open(&data.database())?;
    let client = client()?;
    let path = credential_path(data);
    let mut failures = 0;
    loop {
        // Read again each time: an enrollment can happen while the agent runs.
        let used = changed_at(&path);
        let secret = credential::load(&path).inspect_err(|error| {
            log::write(&data.logs(), &format!("unreadable credential: {error}"));
        });
        let server = store
            .get("server_url")?
            .and_then(|url| server_url(&url).ok());
        let (Ok(Some(secret)), Some(server)) = (secret, server) else {
            shared.set(data, &store, State::NotEnrolled);
            sleep(Duration::from_secs(5)).await;
            continue;
        };
        if shared.get() != State::Offline {
            shared.set(data, &store, State::Connecting);
        }
        let session = Session {
            data,
            store: &store,
            shared,
            client: client.clone(),
            server,
            secret,
            operations,
        };
        let started = Instant::now();
        let Err(error) = session.run().await else {
            continue;
        };
        if error.is::<Refused>() {
            shared.set(data, &store, State::Refused);
            // Only a new enrollment helps; the long delay covers a server restored meanwhile.
            for _ in 0..60 {
                sleep(Duration::from_secs(5)).await;
                if changed_at(&path) != used {
                    break;
                }
            }
            continue;
        }
        if shared.get() != State::Offline {
            log::write(&data.logs(), &format!("link lost: {error}"));
        }
        shared.set(data, &store, State::Offline);
        if started.elapsed() > RESYNC {
            failures = 0;
        }
        sleep(backoff(failures)).await;
        failures += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_leaves_this_computer() {
        for accepted in [
            "https://renderhub.example",
            "https://renderhub.example:8443/hub/",
            "http://127.0.0.1:13000",
            "http://localhost",
            "http://[::1]:3000",
        ] {
            assert!(server_url(accepted).is_ok(), "{accepted}");
        }
        for refused in [
            "http://renderhub.example",
            "http://127.0.0.1.example",
            "ftp://renderhub.example",
            "https://user:pass@renderhub.example",
            "https://renderhub.example/?token=x",
            "renderhub.example",
        ] {
            assert!(server_url(refused).is_err(), "{refused}");
        }
        let server = server_url("https://renderhub.example/hub/").unwrap();
        assert_eq!(
            endpoint(&server, "/ws/workers"),
            "https://renderhub.example/hub/ws/workers"
        );
    }

    #[test]
    fn reconnections_spread_out_and_stay_bounded() {
        for failures in 0..20 {
            let delay = backoff(failures);
            let base = (1 << failures.min(6)).min(60);
            assert!(delay >= Duration::from_secs(base) * 8 / 10);
            assert!(delay <= Duration::from_secs(base) * 12 / 10);
        }
    }
}
