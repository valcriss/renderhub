//! The running agent: one instance per data directory, an optional tray icon, a clean stop.
use crate::comfy::ComfyUi;
use crate::data::DataDir;
use crate::executor;
use crate::ffmpeg::Ffmpeg;
use crate::governor;
use crate::installer;
use crate::link::{self, Shared};
use crate::provider::{Execution, Provider, Running};
use crate::render::Render;
use crate::speech::Speech;
use crate::store::Store;
use crate::transcribe::Transcribe;
use crate::update;
use crate::win::StopEvent;
use crate::{VERSION, log};
use std::error::Error;
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};
use windows_sys::Win32::Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, MsgWaitForMultipleObjects, PM_REMOVE, PeekMessageW, QS_ALLINPUT,
    TranslateMessage,
};

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Stopped,
    AlreadyRunning,
}

struct Tray {
    _icon: TrayIcon,
    state: MenuItem,
    pause: MenuItem,
    emergency: MenuItem,
    logs: MenuItem,
    quit: MenuItem,
}

// An original mark drawn in code: a light square inside a dark one.
fn icon() -> Result<Icon, Box<dyn Error>> {
    const SIZE: u32 = 32;
    let pixels = (0..SIZE * SIZE)
        .flat_map(|index| {
            let (x, y) = (index % SIZE, index / SIZE);
            let inner = (10..22).contains(&x) && (10..22).contains(&y);
            if inner {
                [255, 196, 64, 255]
            } else {
                [36, 48, 72, 255]
            }
        })
        .collect();
    Ok(Icon::from_rgba(pixels, SIZE, SIZE)?)
}

// What a click on the entry does next: it follows the stored pause.
fn pause_label(paused: bool) -> &'static str {
    if paused {
        "Reprendre les nouvelles tâches"
    } else {
        "Suspendre les nouvelles tâches"
    }
}

fn tray() -> Result<Tray, Box<dyn Error>> {
    let title = MenuItem::new(format!("RenderHub Agent {VERSION}"), false, None);
    let state = MenuItem::new(link::State::NotEnrolled.label(), false, None);
    let pause = MenuItem::new(pause_label(false), true, None);
    let emergency = MenuItem::new("Arrêt d'urgence (annule la tâche en cours)", true, None);
    let logs = MenuItem::new("Ouvrir les journaux", true, None);
    let quit = MenuItem::new("Quitter l'agent", true, None);
    let menu = Menu::with_items(&[
        &title,
        &state,
        &PredefinedMenuItem::separator(),
        &pause,
        &emergency,
        &PredefinedMenuItem::separator(),
        &logs,
        &quit,
    ])?;
    let icon = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip("RenderHub Agent")
        .with_icon(icon()?)
        .build()?;
    Ok(Tray {
        _icon: icon,
        state,
        pause,
        emergency,
        logs,
        quit,
    })
}

// The tray icon needs the message loop of the thread that created it.
fn wait(
    stop: &StopEvent,
    tray: Option<&Tray>,
    data: &DataDir,
    shared: &Shared,
) -> std::io::Result<()> {
    let mut shown: Option<(link::State, Option<crate::resources::Reason>)> = None;
    let mut paused_shown = false;
    let store = tray.and_then(|_| Store::open(&data.database()).ok());
    loop {
        if let Some(tray) = tray {
            // The console and a previous run change the pause without the menu.
            let paused = store.as_ref().is_some_and(governor::local_pause);
            if paused_shown != paused {
                paused_shown = paused;
                tray.pause.set_text(pause_label(paused));
            }
            let now = (shared.get(), shared.board.get().unavailable);
            if shown != Some(now) {
                shown = Some(now);
                // Connected is not the same as able to take a job.
                tray.state.set_text(match now {
                    (link::State::Online, Some(reason)) => reason.label(),
                    (state, _) => state.label(),
                });
            }
        }
        // SAFETY: one valid handle is given, and the count matches.
        let woken =
            unsafe { MsgWaitForMultipleObjects(1, &raw const stop.0, 0, 1000, QS_ALLINPUT) };
        if woken == WAIT_OBJECT_0 {
            return Ok(());
        }
        if woken == WAIT_TIMEOUT {
            continue;
        }
        if woken != WAIT_OBJECT_0 + 1 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: the message structure is filled by PeekMessageW before it is read.
        unsafe {
            let mut message = std::mem::zeroed();
            while PeekMessageW(&raw mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&raw const message);
                DispatchMessageW(&raw const message);
            }
        }
        let Some(tray) = tray else { continue };
        while let Ok(event) = MenuEvent::receiver().try_recv() {
            if event.id == *tray.quit.id() {
                return Ok(());
            }
            if event.id == *tray.pause.id()
                && let Some(store) = &store
            {
                let paused = !governor::local_pause(store);
                let _ = governor::set_local_pause(store, paused);
                log::write(
                    &data.logs(),
                    if paused {
                        "paused from the tray"
                    } else {
                        "resumed from the tray"
                    },
                );
                shared.resources_hint.notify_one();
            }
            if event.id == *tray.emergency.id()
                && let Some(store) = &store
            {
                let _ = governor::emergency_stop(store);
                log::write(&data.logs(), "emergency stop from the tray");
                shared.resources_hint.notify_one();
            }
            if event.id == *tray.logs.id() {
                let _ = std::process::Command::new("explorer")
                    .arg(data.logs())
                    .spawn();
            }
        }
    }
}

/// The engines of this computer. A job says which one it needs.
struct Engines {
    comfy: ComfyUi,
    speech: Speech,
    render: Render,
    ffmpeg: Ffmpeg,
    transcribe: Transcribe,
}

impl Provider for Engines {
    fn operations(&self) -> Vec<String> {
        #[cfg_attr(not(feature = "mock-provider"), allow(unused_mut))]
        let mut operations = self.comfy.operations();
        operations.extend(self.speech.operations());
        operations.extend(self.render.operations());
        operations.extend(self.ffmpeg.operations());
        operations.extend(self.transcribe.operations());
        #[cfg(feature = "mock-provider")]
        operations.extend(crate::mock::Mock.operations());
        operations
    }

    fn execute<'a>(&'a self, execution: &'a Execution) -> Running<'a> {
        #[cfg(feature = "mock-provider")]
        if execution.definition.is_null() {
            return crate::mock::Mock.execute(execution);
        }
        if crate::speech::PROVIDERS
            .iter()
            .any(|id| execution.definition["providerId"] == *id)
        {
            return self.speech.execute(execution);
        }
        if execution.definition["providerId"] == crate::render::PROVIDER {
            return self.render.execute(execution);
        }
        if execution.definition["providerId"] == crate::ffmpeg::PROVIDER {
            return self.ffmpeg.execute(execution);
        }
        if execution.definition["providerId"] == crate::transcribe::PROVIDER {
            return self.transcribe.execute(execution);
        }
        self.comfy.execute(execution)
    }
}

pub fn run(data: &DataDir, with_tray: bool) -> Result<Outcome, Box<dyn Error>> {
    let Some(_instance) = data.lock()? else {
        return Ok(Outcome::AlreadyRunning);
    };
    let stop = StopEvent::create(data.root())?;
    let store = Store::open(&data.database())?;
    log::write(
        &data.logs(),
        &format!(
            "started version {VERSION}, installation {}",
            store.installation_id()?
        ),
    );
    // What the previous run left says nothing of this one: an update waits for the real state.
    store.set("link", link::State::Connecting.code())?;
    let tray = if with_tray {
        // The agent works without its icon.
        tray()
            .inspect_err(|error| log::write(&data.logs(), &format!("no tray icon: {error}")))
            .ok()
    } else {
        None
    };
    // The network has its own thread: this one belongs to the tray icon.
    let shared = Shared::default();
    let (shutdown, stopped) = tokio::sync::oneshot::channel::<()>();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let network = {
        let (data, shared) = (data.clone(), shared.clone());
        std::thread::spawn(move || {
            let engines = Engines {
                comfy: ComfyUi::new(data.clone(), shared.clone()),
                speech: Speech::new(data.clone(), shared.clone()),
                render: Render::new(data.clone(), shared.clone()),
                ffmpeg: Ffmpeg::new(data.clone(), shared.clone()),
                transcribe: Transcribe::new(data.clone(), shared.clone()),
            };
            let operations = || engines.operations();
            runtime.block_on(async {
                tokio::select! {
                    _ = stopped => {}
                    result = link::maintain(&data, &shared, &operations) => {
                        if let Err(error) = result {
                            log::write(&data.logs(), &format!("link abandoned: {error}"));
                        }
                    }
                    result = installer::run(&data, &shared) => {
                        if let Err(error) = result {
                            log::write(&data.logs(), &format!("installer abandoned: {error}"));
                        }
                    }
                    result = governor::run(&data, &shared) => {
                        if let Err(error) = result {
                            log::write(&data.logs(), &format!("governor abandoned: {error}"));
                        }
                    }
                    () = update::run(&data, &shared) => {}
                    result = executor::run(&data, &shared, Some(&engines)) => {
                        if let Err(error) = result {
                            log::write(&data.logs(), &format!("executor abandoned: {error}"));
                        }
                    }
                }
            });
            // A name resolution in progress must not delay the stop.
            runtime.shutdown_background();
        })
    };
    let waited = wait(&stop, tray.as_ref(), data, &shared);
    let _ = shutdown.send(());
    let _ = network.join();
    waited?;
    log::write(&data.logs(), "stopped");
    Ok(Outcome::Stopped)
}

/// Asks the agent of this directory to stop. False when none was running.
pub fn stop(data: &DataDir) -> std::io::Result<bool> {
    if !data.is_running()? {
        return Ok(false);
    }
    for _ in 0..100 {
        StopEvent::signal(data.root());
        std::thread::sleep(std::time::Duration::from_millis(100));
        if !data.is_running()? {
            return Ok(true);
        }
    }
    Err(std::io::Error::other("the agent did not stop"))
}
