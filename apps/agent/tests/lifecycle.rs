//! The real executables on a throwaway data directory.
#![cfg(windows)]
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output};
use std::time::Duration;

const CLI: &str = env!("CARGO_BIN_EXE_renderhub-agent");

struct Sandbox(PathBuf);

impl Sandbox {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("renderhub {name} é {}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        Self(path)
    }

    fn run(&self, arguments: &[&str]) -> Output {
        Command::new(CLI)
            .arg("--data-dir")
            .arg(&self.0)
            .args(arguments)
            .output()
            .unwrap()
    }

    fn text(&self, arguments: &[&str]) -> String {
        String::from_utf8_lossy(&self.run(arguments).stdout).into_owned()
    }

    fn spawn(&self) -> Child {
        let child = Command::new(CLI)
            .arg("--data-dir")
            .arg(&self.0)
            .args(["run", "--no-tray"])
            .spawn()
            .unwrap();
        self.wait_for("running: yes");
        child
    }

    fn wait_for(&self, expected: &str) {
        for _ in 0..100 {
            if self.text(&["status"]).contains(expected) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        panic!("never saw {expected}");
    }

    fn installation(&self) -> String {
        let status = self.text(&["status"]);
        status
            .lines()
            .find_map(|line| line.strip_prefix("installation: "))
            .unwrap()
            .to_owned()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        self.run(&["stop"]);
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn log(root: &Path) -> String {
    std::fs::read_to_string(root.join("logs").join("agent.log")).unwrap_or_default()
}

#[test]
fn one_instance_that_stops_on_request_and_keeps_its_identity() {
    let sandbox = Sandbox::new("single");
    let mut first = sandbox.spawn();
    let installation = sandbox.installation();
    assert_eq!(sandbox.run(&["run", "--no-tray"]).status.code(), Some(2));
    assert!(first.try_wait().unwrap().is_none());
    assert_eq!(sandbox.text(&["stop"]).trim(), "stopped");
    assert!(first.wait().unwrap().success());
    assert!(log(&sandbox.0).contains("stopped"));
    assert_eq!(sandbox.text(&["stop"]).trim(), "not running");

    // Killed: the lock is released and the state survives.
    let mut second = sandbox.spawn();
    second.kill().unwrap();
    second.wait().unwrap();
    sandbox.wait_for("running: no");
    let mut third = sandbox.spawn();
    assert_eq!(sandbox.installation(), installation);
    sandbox.run(&["stop"]);
    third.wait().unwrap();
    for directory in renderhub_agent::data::DIRECTORIES {
        assert!(sandbox.0.join(directory).is_dir(), "{directory}");
    }
}

#[test]
fn the_background_process_outlives_the_command_that_started_it() {
    let sandbox = Sandbox::new("background");
    assert_eq!(sandbox.text(&["start"]).trim(), "started");
    assert_eq!(sandbox.text(&["start"]).trim(), "already running");
    sandbox.wait_for("running: yes");
    assert_eq!(sandbox.text(&["stop"]).trim(), "stopped");
    sandbox.wait_for("running: no");
}

#[test]
fn unknown_commands_change_nothing() {
    let sandbox = Sandbox::new("usage");
    assert_eq!(sandbox.run(&["install-service"]).status.code(), Some(64));
    assert!(!sandbox.0.exists());
}
