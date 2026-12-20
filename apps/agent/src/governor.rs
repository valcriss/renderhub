//! Applies the resource policy: samples the computer and tells the rest of the
//! agent whether it may take a job and whether the one running must stop.
use crate::data::DataDir;
use crate::link::Shared;
use crate::log;
use crate::meter::Meter;
use crate::resources::{Policy, Reason, Snapshot};
use crate::store::{Error, Store};
use jiff::Timestamp;
use serde_json::Value;
use std::time::Duration;
use tokio::time::sleep;

const SAMPLE: Duration = Duration::from_secs(5);

/// Set by the link when the server sends the policy; kept for the next start.
pub const POLICY_KEY: &str = "resources_policy";
/// "1" while the user suspends new jobs from the tray or the console.
pub const LOCAL_PAUSE_KEY: &str = "local_pause";
/// Changes with each emergency stop: a running job sees the change and stops.
pub const EMERGENCY_KEY: &str = "emergency_stop";

/// The last policy known, even if the server cannot be reached. A damaged one is refused.
pub fn policy(store: &Store) -> Policy {
    match store.get(POLICY_KEY) {
        Ok(Some(text)) => serde_json::from_str::<Value>(&text)
            .map(|value| Policy::parse(&value))
            .unwrap_or_else(|_| Policy::unreadable()),
        _ => Policy::default(),
    }
}

/// A number the administrator set beside the policy, in the same stored value.
pub fn setting(store: &Store, name: &str) -> Option<u64> {
    let text = store.get(POLICY_KEY).ok().flatten()?;
    serde_json::from_str::<Value>(&text).ok()?[name].as_u64()
}

pub fn local_pause(store: &Store) -> bool {
    store.get(LOCAL_PAUSE_KEY).ok().flatten().as_deref() == Some("1")
}

/// Suspends or resumes new jobs. The running one is not touched.
pub fn set_local_pause(store: &Store, paused: bool) -> Result<(), Error> {
    store.set(LOCAL_PAUSE_KEY, if paused { "1" } else { "0" })
}

/// Stops the running job at once and suspends new ones until a resume.
pub fn emergency_stop(store: &Store) -> Result<(), Error> {
    set_local_pause(store, true)?;
    store.set(EMERGENCY_KEY, &uuid::Uuid::new_v4().to_string())
}

pub async fn run(data: &DataDir, shared: &Shared) -> Result<(), Error> {
    let store = Store::open(&data.database())?;
    let mut meter = Meter::new();
    log::write(
        &data.logs(),
        if meter.has_gpu() {
            "NVML found: GPU measures available"
        } else {
            "NVML not found: GPU measures unknown"
        },
    );
    let mut hot = 0;
    loop {
        let policy = policy(&store);
        let metrics = meter.sample(data.root());
        hot = if policy.is_hot(&metrics) { hot + 1 } else { 0 };
        let now = Timestamp::now();
        let unavailable = policy.admission(local_pause(&store), &metrics, now);
        let stop = policy.stop(&metrics, hot, now);
        let changed = shared.board.set(Snapshot {
            stop,
            unavailable,
            metrics: Some(metrics),
        });
        let _ = store.set(
            "availability",
            unavailable.map_or("available", Reason::code),
        );
        if changed {
            log::write(
                &data.logs(),
                &format!(
                    "availability: {}",
                    unavailable.map_or("available", Reason::code)
                ),
            );
            // The server shows it, and stops proposing jobs.
            shared.sync_hint.notify_one();
        }
        tokio::select! {
            () = sleep(SAMPLE) => {}
            () = shared.resources_hint.notified() => {}
        }
    }
}
