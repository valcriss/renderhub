//! What the administrator wants of this computer's resources, and what it measures:
//! when it may take a job, and what makes it stop one. The rules here are pure so
//! that they are tested without a GPU; `meter` measures and `run` applies them.
use jiff::Timestamp;
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// What happens to a job still running at the end of a window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum EndPolicy {
    /// It ends, then no other job starts.
    #[default]
    Finish,
    /// It is stopped, and the server runs it again later.
    Cancel,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Limits {
    pub min_free_disk_bytes: Option<u64>,
    pub max_ram_percent: Option<u64>,
    pub max_vram_percent: Option<u64>,
    pub max_gpu_temperature_c: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Window {
    /// Bit 0 is Monday.
    days: u8,
    start: u16,
    end: u16,
}

/// The measures of one instant. `None` is a measure that could not be taken.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Metrics {
    pub sampled_at: String,
    pub cpu_percent: Option<f64>,
    pub ram_used_bytes: Option<u64>,
    pub ram_total_bytes: Option<u64>,
    pub gpu_percent: Option<f64>,
    pub vram_used_bytes: Option<u64>,
    pub vram_total_bytes: Option<u64>,
    pub disk_free_bytes: Option<u64>,
    pub gpu_temperature_c: Option<i64>,
}

impl Metrics {
    /// The `worker.metrics` payload.
    pub fn to_json(&self) -> Value {
        json!({
            "sampledAt": self.sampled_at,
            "cpuPercent": self.cpu_percent.map(|value| (value * 10.0).round() / 10.0),
            "ramUsedBytes": self.ram_used_bytes,
            "ramTotalBytes": self.ram_total_bytes,
            "gpuPercent": self.gpu_percent,
            "vramUsedBytes": self.vram_used_bytes,
            "vramTotalBytes": self.vram_total_bytes,
            "diskFreeBytes": self.disk_free_bytes,
            "gpuTemperatureC": self.gpu_temperature_c,
        })
    }

    fn ram_percent(&self) -> Option<u64> {
        percent(self.ram_used_bytes?, self.ram_total_bytes?)
    }

    fn vram_percent(&self) -> Option<u64> {
        percent(self.vram_used_bytes?, self.vram_total_bytes?)
    }
}

fn percent(used: u64, total: u64) -> Option<u64> {
    (total > 0).then(|| (u128::from(used) * 100 / u128::from(total)) as u64)
}

/// Why this computer takes no new job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// The administrator paused this worker.
    Paused,
    /// The user paused it from the tray or the console.
    LocalPause,
    OutOfSchedule,
    DiskLow,
    RamHigh,
    VramHigh,
    TemperatureHigh,
    /// A limit is set but its measure is missing: the prudent answer is no.
    MetricUnknown,
    /// The policy cannot be read, or its zone is unknown.
    InvalidPolicy,
}

impl Reason {
    pub fn code(self) -> &'static str {
        match self {
            Self::Paused => "paused",
            Self::LocalPause => "local_pause",
            Self::OutOfSchedule => "out_of_schedule",
            Self::DiskLow => "disk_low",
            Self::RamHigh => "ram_high",
            Self::VramHigh => "vram_high",
            Self::TemperatureHigh => "temperature_high",
            Self::MetricUnknown => "metric_unknown",
            Self::InvalidPolicy => "invalid_policy",
        }
    }

    /// Shown in the tray menu.
    pub fn label(self) -> &'static str {
        match self {
            Self::Paused => "En pause (administrateur)",
            Self::LocalPause => "En pause (locale)",
            Self::OutOfSchedule => "Hors plage horaire",
            Self::DiskLow => "Disque presque plein",
            Self::RamHigh => "Mémoire vive trop utilisée",
            Self::VramHigh => "Mémoire vidéo trop utilisée",
            Self::TemperatureHigh => "GPU trop chaud",
            Self::MetricUnknown => "Mesure indisponible",
            Self::InvalidPolicy => "Règles illisibles",
        }
    }
}

/// Why a running job must stop, and what the server is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    EndOfWindow,
    TemperatureHigh,
    DiskLow,
    EmergencyStop,
}

impl Stop {
    /// The error code of the attempt. The server decides about the next try.
    pub fn error_code(self) -> &'static str {
        match self {
            Self::DiskLow => "RESOURCE_EXHAUSTED",
            Self::EndOfWindow | Self::TemperatureHigh | Self::EmergencyStop => "WORKER_UNAVAILABLE",
        }
    }

    pub fn log(self) -> &'static str {
        match self {
            Self::EndOfWindow => "end of the schedule window",
            Self::TemperatureHigh => "GPU temperature over the limit",
            Self::DiskLow => "free disk space under the limit",
            Self::EmergencyStop => "emergency stop",
        }
    }
}

/// How many samples in a row must be hot before a job is stopped.
pub const HOT_SAMPLES: u32 = 3;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Policy {
    paused: bool,
    zone: Option<String>,
    windows: Vec<Window>,
    end_policy: EndPolicy,
    pub limits: Limits,
    invalid: bool,
}

fn minutes(value: &Value) -> Option<u16> {
    let text = value.as_str()?;
    let (hours, rest) = text.split_once(':')?;
    let (hours, minutes): (u16, u16) = (hours.parse().ok()?, rest.parse().ok()?);
    (text.len() == 5 && hours < 24 && minutes < 60).then_some(hours * 60 + minutes)
}

fn window(value: &Value) -> Option<Window> {
    let mut days = 0_u8;
    for day in value["days"].as_array()? {
        let day = day.as_u64().filter(|day| (1..=7).contains(day))?;
        days |= 1 << (day - 1);
    }
    let (start, end) = (minutes(&value["start"])?, minutes(&value["end"])?);
    (days != 0 && start != end).then_some(Window { days, start, end })
}

impl Policy {
    /// From `desiredConfig.resources`. Without one, nothing restricts the computer.
    /// What cannot be read is refused rather than guessed.
    pub fn parse(value: &Value) -> Self {
        if value.is_null() {
            return Self::default();
        }
        let mut policy = Self {
            paused: value["paused"].as_bool().unwrap_or(false),
            zone: value["timezone"].as_str().map(str::to_owned),
            ..Self::default()
        };
        for item in value["windows"].as_array().map_or(&[][..], Vec::as_slice) {
            match window(item) {
                Some(window) => policy.windows.push(window),
                None => policy.invalid = true,
            }
        }
        policy.end_policy = match value["endPolicy"].as_str() {
            None | Some("finish") => EndPolicy::Finish,
            Some("cancel") => EndPolicy::Cancel,
            Some(_) => {
                policy.invalid = true;
                EndPolicy::Finish
            }
        };
        let limits = &value["limits"];
        policy.limits = Limits {
            min_free_disk_bytes: limits["minFreeDiskBytes"].as_u64(),
            max_ram_percent: limits["maxRamPercent"].as_u64(),
            max_vram_percent: limits["maxVramPercent"].as_u64(),
            max_gpu_temperature_c: limits["maxGpuTemperatureC"].as_i64(),
        };
        policy
    }

    /// A policy that exists but cannot be read: refused, not guessed.
    pub fn unreadable() -> Self {
        Self {
            invalid: true,
            ..Self::default()
        }
    }

    pub fn is_paused(&self) -> bool {
        self.paused
    }

    /// `None` when the zone is unknown, which a window cannot be evaluated without.
    fn in_window(&self, now: Timestamp) -> Option<bool> {
        if self.windows.is_empty() {
            return Some(true);
        }
        let zone = TimeZone::get(self.zone.as_deref()?).ok()?;
        let local = now.to_zoned(zone);
        let minute = u16::try_from(local.hour()).ok()? * 60 + u16::try_from(local.minute()).ok()?;
        let today = u8::try_from(local.weekday().to_monday_zero_offset()).ok()?;
        let yesterday = (today + 6) % 7;
        Some(self.windows.iter().any(|window| {
            let on = |day: u8| window.days & (1 << day) != 0;
            if window.end > window.start {
                on(today) && (window.start..window.end).contains(&minute)
            } else {
                // Runs into the next day: the days name the day it starts.
                (on(today) && minute >= window.start) || (on(yesterday) && minute < window.end)
            }
        }))
    }

    /// Whether a new job may start, and if not why. Checked in this order.
    pub fn admission(
        &self,
        local_pause: bool,
        metrics: &Metrics,
        now: Timestamp,
    ) -> Option<Reason> {
        if self.paused {
            return Some(Reason::Paused);
        }
        if local_pause {
            return Some(Reason::LocalPause);
        }
        if self.invalid {
            return Some(Reason::InvalidPolicy);
        }
        match self.in_window(now) {
            None => return Some(Reason::InvalidPolicy),
            Some(false) => return Some(Reason::OutOfSchedule),
            Some(true) => {}
        }
        let limits = &self.limits;
        let checks = [
            (
                limits
                    .min_free_disk_bytes
                    .map(|minimum| metrics.disk_free_bytes.map(|free| free < minimum)),
                Reason::DiskLow,
            ),
            (
                limits
                    .max_ram_percent
                    .map(|maximum| metrics.ram_percent().map(|used| used > maximum)),
                Reason::RamHigh,
            ),
            (
                limits
                    .max_vram_percent
                    .map(|maximum| metrics.vram_percent().map(|used| used > maximum)),
                Reason::VramHigh,
            ),
            (
                limits
                    .max_gpu_temperature_c
                    .map(|maximum| metrics.gpu_temperature_c.map(|hot| hot > maximum)),
                Reason::TemperatureHigh,
            ),
        ];
        for (outcome, reason) in checks {
            match outcome {
                Some(Some(true)) => return Some(reason),
                Some(None) => return Some(Reason::MetricUnknown),
                _ => {}
            }
        }
        None
    }

    /// Whether the job in progress must stop. A pause never stops it, and a measure
    /// that is missing does not either: the job runs on what was known at its start.
    /// RAM and VRAM are admission conditions only: the job itself fills them.
    pub fn stop(&self, metrics: &Metrics, hot_samples: u32, now: Timestamp) -> Option<Stop> {
        if self.end_policy == EndPolicy::Cancel && self.in_window(now) == Some(false) {
            return Some(Stop::EndOfWindow);
        }
        if let (Some(maximum), Some(hot)) =
            (self.limits.max_gpu_temperature_c, metrics.gpu_temperature_c)
            && hot > maximum
            && hot_samples >= HOT_SAMPLES
        {
            return Some(Stop::TemperatureHigh);
        }
        if let (Some(minimum), Some(free)) =
            (self.limits.min_free_disk_bytes, metrics.disk_free_bytes)
            && free < minimum
        {
            return Some(Stop::DiskLow);
        }
        None
    }

    /// Whether this sample counts as hot, for the debounce of `stop`.
    pub fn is_hot(&self, metrics: &Metrics) -> bool {
        matches!(
            (self.limits.max_gpu_temperature_c, metrics.gpu_temperature_c),
            (Some(maximum), Some(hot)) if hot > maximum
        )
    }
}

/// What the other parts of the agent read.
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    pub metrics: Option<Metrics>,
    /// `None` when the computer would take a job.
    pub unavailable: Option<Reason>,
    pub stop: Option<Stop>,
}

#[derive(Clone, Default)]
pub struct Board(Arc<Mutex<Snapshot>>);

impl Board {
    pub fn get(&self) -> Snapshot {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// True if the availability changed.
    pub fn set(&self, snapshot: Snapshot) -> bool {
        let mut current = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let changed = current.unavailable != snapshot.unavailable;
        *current = snapshot;
        changed
    }
}

#[cfg(test)]
mod tests;
