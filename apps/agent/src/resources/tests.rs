use super::*;
use serde_json::json;

fn at(text: &str) -> Timestamp {
    text.parse().unwrap()
}

fn policy(value: Value) -> Policy {
    Policy::parse(&value)
}

fn measured() -> Metrics {
    Metrics {
        sampled_at: "2027-01-12T10:00:00Z".into(),
        ram_used_bytes: Some(16),
        ram_total_bytes: Some(32),
        vram_used_bytes: Some(1),
        vram_total_bytes: Some(8),
        disk_free_bytes: Some(200),
        gpu_temperature_c: Some(60),
        ..Metrics::default()
    }
}

const NOW: &str = "2027-01-12T10:00:00Z";

#[test]
fn without_a_policy_nothing_restricts_the_computer() {
    let open = Policy::parse(&Value::Null);
    assert_eq!(open.admission(false, &Metrics::default(), at(NOW)), None);
    assert_eq!(open.stop(&Metrics::default(), 99, at(NOW)), None);
    let empty = policy(json!({}));
    assert_eq!(empty.admission(false, &Metrics::default(), at(NOW)), None);
}

#[test]
fn a_window_follows_the_local_clock_of_its_zone() {
    let weekdays = policy(json!({
        "timezone": "Europe/Paris",
        "windows": [{ "days": [1, 2, 3, 4, 5], "start": "08:00", "end": "18:00" }],
    }));
    let admission = |time| weekdays.admission(false, &measured(), at(time));
    // Tuesday 11:00 and 18:30 in Paris, then Saturday.
    assert_eq!(admission("2027-01-12T10:00:00Z"), None);
    assert_eq!(
        admission("2027-01-12T17:30:00Z"),
        Some(Reason::OutOfSchedule)
    );
    assert_eq!(
        admission("2027-01-12T06:59:00Z"),
        Some(Reason::OutOfSchedule)
    );
    assert_eq!(admission("2027-01-12T07:00:00Z"), None);
    assert_eq!(admission("2027-01-12T16:59:00Z"), None);
    assert_eq!(
        admission("2027-01-12T17:00:00Z"),
        Some(Reason::OutOfSchedule)
    );
    assert_eq!(
        admission("2027-01-16T10:00:00Z"),
        Some(Reason::OutOfSchedule)
    );
}

#[test]
fn daylight_saving_moves_the_window_in_utc_but_not_on_the_clock() {
    let night = policy(json!({
        "timezone": "Europe/Paris",
        "windows": [{ "days": [1, 2, 3, 4, 5, 6, 7], "start": "22:00", "end": "06:00" }],
    }));
    let admission = |time| night.admission(false, &measured(), at(time));
    // The clocks go forward on Sunday 28 March 2027 at 02:00.
    assert_eq!(
        admission("2027-03-27T04:30:00Z"),
        None,
        "05:30 in winter time"
    );
    assert_eq!(
        admission("2027-03-28T04:30:00Z"),
        Some(Reason::OutOfSchedule),
        "06:30 in summer time"
    );
    assert_eq!(
        admission("2027-03-28T03:30:00Z"),
        None,
        "05:30 in summer time"
    );
    assert_eq!(
        admission("2027-03-27T21:30:00Z"),
        None,
        "22:30 in winter time"
    );
    // Back on Sunday 31 October 2027 at 03:00.
    assert_eq!(
        admission("2027-10-31T04:30:00Z"),
        None,
        "05:30 in winter time"
    );
    assert_eq!(
        admission("2027-10-31T05:30:00Z"),
        Some(Reason::OutOfSchedule),
        "06:30 in winter time"
    );
    assert_eq!(
        admission("2027-10-30T20:30:00Z"),
        None,
        "22:30 in summer time"
    );
    assert_eq!(
        admission("2027-10-30T19:30:00Z"),
        Some(Reason::OutOfSchedule),
        "21:30 in summer time"
    );
}

#[test]
fn a_window_over_midnight_belongs_to_the_day_it_starts() {
    let friday = policy(json!({
        "timezone": "UTC",
        "windows": [{ "days": [5], "start": "22:00", "end": "06:00" }],
    }));
    let admission = |time| friday.admission(false, &measured(), at(time));
    // 2027-01-15 is a Friday.
    assert_eq!(admission("2027-01-15T23:00:00Z"), None);
    assert_eq!(
        admission("2027-01-16T02:00:00Z"),
        None,
        "Saturday night is still Friday's window"
    );
    assert_eq!(
        admission("2027-01-16T06:00:00Z"),
        Some(Reason::OutOfSchedule)
    );
    assert_eq!(
        admission("2027-01-15T03:00:00Z"),
        Some(Reason::OutOfSchedule),
        "Thursday night is not"
    );
    assert_eq!(
        admission("2027-01-17T02:00:00Z"),
        Some(Reason::OutOfSchedule)
    );
}

#[test]
fn a_policy_that_cannot_be_read_is_refused_not_guessed() {
    for value in [
        json!({ "windows": [{ "days": [1], "start": "08:00", "end": "18:00" }] }),
        json!({ "timezone": "Mars/Olympus", "windows": [{ "days": [1], "start": "08:00", "end": "18:00" }] }),
        json!({ "timezone": "UTC", "windows": [{ "days": [8], "start": "08:00", "end": "18:00" }] }),
        json!({ "timezone": "UTC", "windows": [{ "days": [1], "start": "8:00", "end": "18:00" }] }),
        json!({ "timezone": "UTC", "windows": [{ "days": [1], "start": "08:00", "end": "08:00" }] }),
        json!({ "timezone": "UTC", "windows": [{ "days": [], "start": "08:00", "end": "09:00" }] }),
        json!({ "endPolicy": "sometimes" }),
    ] {
        assert_eq!(
            policy(value.clone()).admission(false, &measured(), at(NOW)),
            Some(Reason::InvalidPolicy),
            "{value}"
        );
    }
}

#[test]
fn pauses_come_first_then_the_schedule_then_the_limits() {
    let strict = policy(json!({
        "paused": true,
        "timezone": "UTC",
        "windows": [{ "days": [7], "start": "00:00", "end": "01:00" }],
        "limits": { "minFreeDiskBytes": 500 },
    }));
    assert_eq!(
        strict.admission(true, &measured(), at(NOW)),
        Some(Reason::Paused)
    );
    let local = policy(json!({ "limits": { "minFreeDiskBytes": 500 } }));
    assert_eq!(
        local.admission(true, &measured(), at(NOW)),
        Some(Reason::LocalPause)
    );
    assert_eq!(
        local.admission(false, &measured(), at(NOW)),
        Some(Reason::DiskLow)
    );
}

#[test]
fn each_limit_refuses_a_new_job_at_its_own_threshold() {
    let limits = policy(json!({
        "limits": { "minFreeDiskBytes": 100, "maxRamPercent": 50, "maxVramPercent": 50, "maxGpuTemperatureC": 80 },
    }));
    let admission = |metrics: &Metrics| limits.admission(false, metrics, at(NOW));
    assert_eq!(admission(&measured()), None, "equal to a limit is allowed");
    let case = |change: fn(&mut Metrics)| {
        let mut metrics = measured();
        change(&mut metrics);
        admission(&metrics)
    };
    assert_eq!(
        case(|m| m.disk_free_bytes = Some(99)),
        Some(Reason::DiskLow)
    );
    assert_eq!(case(|m| m.ram_used_bytes = Some(17)), Some(Reason::RamHigh));
    assert_eq!(
        case(|m| m.vram_used_bytes = Some(5)),
        Some(Reason::VramHigh)
    );
    assert_eq!(
        case(|m| m.gpu_temperature_c = Some(81)),
        Some(Reason::TemperatureHigh)
    );
}

#[test]
fn a_limit_without_its_measure_is_a_refusal_but_other_measures_may_be_missing() {
    let limits = policy(json!({ "limits": { "maxGpuTemperatureC": 80 } }));
    let mut metrics = measured();
    metrics.gpu_temperature_c = None;
    assert_eq!(
        limits.admission(false, &metrics, at(NOW)),
        Some(Reason::MetricUnknown)
    );
    // No limit on the disk: its measure is not needed.
    metrics.gpu_temperature_c = Some(50);
    metrics.disk_free_bytes = None;
    metrics.ram_total_bytes = None;
    assert_eq!(limits.admission(false, &metrics, at(NOW)), None);
}

#[test]
fn a_running_job_is_stopped_only_for_what_the_policy_says() {
    let cancel = policy(json!({
        "timezone": "UTC",
        "endPolicy": "cancel",
        "windows": [{ "days": [1, 2, 3, 4, 5, 6, 7], "start": "08:00", "end": "18:00" }],
        "limits": { "maxGpuTemperatureC": 80, "minFreeDiskBytes": 100, "maxRamPercent": 10 },
    }));
    assert_eq!(
        cancel.stop(&measured(), 0, at("2027-01-12T10:00:00Z")),
        None,
        "RAM only gates the start"
    );
    assert_eq!(
        cancel.stop(&measured(), 0, at("2027-01-12T18:00:00Z")),
        Some(Stop::EndOfWindow)
    );

    let finish = policy(json!({
        "timezone": "UTC",
        "windows": [{ "days": [1, 2, 3, 4, 5, 6, 7], "start": "08:00", "end": "18:00" }],
    }));
    assert_eq!(
        finish.stop(&measured(), 0, at("2027-01-12T23:00:00Z")),
        None,
        "finishing is the default"
    );

    let mut hot = measured();
    hot.gpu_temperature_c = Some(90);
    assert!(cancel.is_hot(&hot) && !cancel.is_hot(&measured()));
    assert_eq!(
        cancel.stop(&hot, HOT_SAMPLES - 1, at(NOW)),
        None,
        "one hot sample is a spike"
    );
    assert_eq!(
        cancel.stop(&hot, HOT_SAMPLES, at(NOW)),
        Some(Stop::TemperatureHigh)
    );
    let mut full = measured();
    full.disk_free_bytes = Some(10);
    assert_eq!(cancel.stop(&full, 0, at(NOW)), Some(Stop::DiskLow));
    // A missing measure never stops a job.
    assert_eq!(cancel.stop(&Metrics::default(), 0, at(NOW)), None);
    // An administrator's pause lets the job finish.
    assert_eq!(
        policy(json!({ "paused": true })).stop(&measured(), 0, at(NOW)),
        None
    );
}

#[test]
fn stops_are_reported_with_codes_the_server_knows() {
    assert_eq!(Stop::DiskLow.error_code(), "RESOURCE_EXHAUSTED");
    for stop in [
        Stop::EndOfWindow,
        Stop::TemperatureHigh,
        Stop::EmergencyStop,
    ] {
        assert_eq!(stop.error_code(), "WORKER_UNAVAILABLE");
    }
}

#[test]
fn metrics_keep_unmeasured_values_as_null() {
    let payload = Metrics {
        sampled_at: "2027-01-12T10:00:00Z".into(),
        cpu_percent: Some(12.345),
        ..Metrics::default()
    }
    .to_json();
    assert_eq!(payload["cpuPercent"], 12.3);
    assert!(payload["gpuTemperatureC"].is_null() && payload["diskFreeBytes"].is_null());
}

#[test]
fn the_board_tells_when_availability_changes() {
    let board = Board::default();
    assert!(!board.set(Snapshot::default()));
    assert!(board.set(Snapshot {
        unavailable: Some(Reason::Paused),
        ..Snapshot::default()
    }));
    assert!(!board.set(Snapshot {
        unavailable: Some(Reason::Paused),
        ..Snapshot::default()
    }));
    assert_eq!(board.get().unavailable, Some(Reason::Paused));
}
