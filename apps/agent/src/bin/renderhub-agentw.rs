//! Background process of the agent: no console window, so closing a terminal does not stop it.
#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
fn main() {
    use renderhub_agent::data::DataDir;
    use renderhub_agent::{background, log};

    let mut arguments = std::env::args_os().skip(1);
    let root = match (arguments.next(), arguments.next()) {
        (Some(flag), Some(value)) if flag == "--data-dir" => Some(value.into()),
        _ => DataDir::default_root(),
    };
    let Some(Ok(data)) = root.map(|root| DataDir::open(&root)) else {
        std::process::exit(1);
    };
    // A second start at logon or by hand simply leaves the first one working.
    if let Err(error) = background::run(&data, true) {
        log::write(&data.logs(), &format!("failed: {error}"));
        std::process::exit(1);
    }
}

#[cfg(not(windows))]
fn main() {
    std::process::exit(1);
}
