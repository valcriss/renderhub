//! Console command of the agent. It starts, stops and inspects the background process.
use std::process::ExitCode;

const USAGE: &str = "usage: renderhub-agent [--data-dir <path>] <command>
  start                 start the agent in the background
  run [--no-tray]       run it in this console
  stop                  stop it
  enroll <server URL>   link this computer; the token is asked for
  pause                 take no new job (the current one finishes)
  resume                take jobs again
  emergency-stop        stop the current job at once, then pause
  status                show its state
  autostart enable|disable|status   start with your Windows session
  update recover <install directory>   undo an update cut short
  version";

#[cfg(windows)]
fn main() -> ExitCode {
    match windows::execute(std::env::args_os().skip(1).collect()) {
        Ok(code) => code,
        Err(error) => {
            eprintln!("renderhub-agent: {error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(not(windows))]
fn main() -> ExitCode {
    eprintln!("the RenderHub agent only runs on Windows\n{USAGE}");
    ExitCode::FAILURE
}

#[cfg(windows)]
mod windows {
    use super::USAGE;
    use renderhub_agent::data::DataDir;
    use renderhub_agent::store::Store;
    use renderhub_agent::{BUILD_NOTE, VERSION, autostart, background, governor, link};
    use std::error::Error;
    use std::ffi::OsString;
    use std::io::IsTerminal;
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Command, ExitCode, Stdio};
    use std::time::Duration;

    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

    fn background_executable() -> std::io::Result<PathBuf> {
        Ok(std::env::current_exe()?.with_file_name("renderhub-agentw.exe"))
    }

    fn start(data: &DataDir) -> Result<ExitCode, Box<dyn Error>> {
        if data.is_running()? {
            println!("already running");
            return Ok(ExitCode::SUCCESS);
        }
        renderhub_agent::keep_standard_handles();
        Command::new(background_executable()?)
            .arg("--data-dir")
            .arg(data.root())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
            .spawn()?;
        for _ in 0..100 {
            std::thread::sleep(Duration::from_millis(100));
            if data.is_running()? {
                println!("started");
                return Ok(ExitCode::SUCCESS);
            }
        }
        Err("the agent did not start, see its log".into())
    }

    /// From the standard input, never from the arguments: those are visible to others.
    fn read_token() -> Result<String, Box<dyn Error>> {
        let console = std::io::stdin().is_terminal();
        if console {
            eprint!("Enrollment token: ");
        }
        let echo = renderhub_agent::hide_input();
        let mut token = String::new();
        let read = std::io::stdin().read_line(&mut token);
        drop(echo);
        if console {
            eprintln!();
        }
        read?;
        // PowerShell can put a byte order mark before piped text.
        let token = token.trim_start_matches('\u{feff}').trim();
        if token.is_empty() {
            return Err("no token given".into());
        }
        Ok(token.to_owned())
    }

    pub fn execute(mut arguments: Vec<OsString>) -> Result<ExitCode, Box<dyn Error>> {
        let root = match arguments.iter().position(|value| value == "--data-dir") {
            Some(index) if index + 1 < arguments.len() => {
                let value = arguments.remove(index + 1);
                arguments.remove(index);
                PathBuf::from(value)
            }
            Some(_) => return Err("--data-dir needs a path".into()),
            None => DataDir::default_root().ok_or("LOCALAPPDATA is not defined")?,
        };
        let words: Vec<&str> = arguments
            .iter()
            .filter_map(|value| value.to_str())
            .collect();
        if words == ["version"] {
            println!("renderhub-agent {VERSION}{BUILD_NOTE}");
            return Ok(ExitCode::SUCCESS);
        }
        match words.as_slice() {
            ["start"] => return start(&DataDir::open(&root)?),
            ["run"] | ["run", "--no-tray"] => {
                let data = DataDir::open(&root)?;
                if background::run(&data, words.len() == 1)? == background::Outcome::AlreadyRunning
                {
                    eprintln!("another agent already runs on this data directory");
                    return Ok(ExitCode::from(2));
                }
            }
            ["stop"] => {
                let stopped = background::stop(&DataDir::open(&root)?)?;
                println!("{}", if stopped { "stopped" } else { "not running" });
            }
            ["enroll", server] => {
                let server = link::server_url(server)?;
                let data = DataDir::open(&root)?;
                let token = read_token()?;
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()?;
                let worker = runtime
                    .block_on(link::enroll(&data, &server, &token))
                    .map_err(|error| error.to_string())?;
                println!("enrolled as worker {worker}");
            }
            // Run by the agent from a copy of itself, outside the directory it updates.
            ["update", "apply", install, release, deployment] => {
                let data = DataDir::open(&root)?;
                renderhub_agent::update::apply(
                    &data,
                    install.as_ref(),
                    release.as_ref(),
                    deployment,
                )?;
            }
            ["update", "recover", install] => {
                let data = DataDir::open(&root)?;
                let restored = renderhub_agent::update::recover(&data, install.as_ref())?;
                println!(
                    "{}",
                    if restored {
                        "former version restored"
                    } else {
                        "nothing to recover"
                    }
                );
            }
            ["pause" | "resume" | "emergency-stop"] => {
                let store = Store::open(&DataDir::open(&root)?.database())?;
                match words[0] {
                    "pause" => governor::set_local_pause(&store, true)?,
                    "resume" => governor::set_local_pause(&store, false)?,
                    _ => governor::emergency_stop(&store)?,
                }
                println!("done");
            }
            ["status"] => {
                let data = DataDir::open(&root)?;
                let store = Store::open(&data.database())?;
                println!("version: {VERSION}{BUILD_NOTE}");
                println!("data: {}", data.root().display());
                println!("installation: {}", store.installation_id()?);
                let running = data.is_running()?;
                println!("running: {}", if running { "yes" } else { "no" });
                if let Some(server) = store.get("server_url")? {
                    println!("server: {server}");
                    println!("worker: {}", store.get("worker_id")?.unwrap_or_default());
                }
                println!(
                    "paused locally: {}",
                    if governor::local_pause(&store) {
                        "yes"
                    } else {
                        "no"
                    }
                );
                // Written by the running agent: stale once it has stopped.
                if running && let Some(state) = store.get("link")? {
                    println!("link: {state}");
                }
                if running && let Some(state) = store.get("availability")? {
                    println!("availability: {state}");
                }
            }
            ["autostart", "enable"] => {
                let data = DataDir::open(&root)?;
                let executable = background_executable()?;
                if !executable.is_file() {
                    return Err(format!("{} is missing", executable.display()).into());
                }
                let line = autostart::command(&executable, data.root());
                autostart::enable(autostart::RUN_KEY, &line)?;
                println!("enabled: {line}");
            }
            ["autostart", "disable"] => {
                autostart::disable(autostart::RUN_KEY)?;
                println!("disabled");
            }
            ["autostart", "status"] => match autostart::current(autostart::RUN_KEY)? {
                Some(line) => println!("enabled: {line}"),
                None => println!("disabled"),
            },
            _ => {
                eprintln!("{USAGE}");
                return Ok(ExitCode::from(64));
            }
        }
        Ok(ExitCode::SUCCESS)
    }
}
