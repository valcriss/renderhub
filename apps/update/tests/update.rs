//! The programs are text files here: "<version>" and, for a failing one, "broken".
use renderhub_update::*;
use std::cell::Cell;
use std::fs;
use std::path::{Path, PathBuf};

const KEY: &str = "1111111111111111111111111111111111111111111111111111111111111111";

struct Fake {
    install: PathBuf,
    state: PathBuf,
    running: Cell<bool>,
}

impl Fake {
    fn program(&self) -> String {
        fs::read_to_string(self.install.join(PROGRAMS[0])).unwrap()
    }
}

impl Agent for Fake {
    fn installed_version(&self) -> Outcome<String> {
        Ok(self.program().split_whitespace().next().unwrap().to_owned())
    }
    fn is_running(&self) -> Outcome<bool> {
        Ok(self.running.get())
    }
    fn stop(&self) -> Outcome<()> {
        self.running.set(false);
        Ok(())
    }
    fn start(&self) -> Outcome<()> {
        self.running.set(true);
        // A new version migrates its database before failing.
        fs::write(self.state.join("state.db"), self.program()).unwrap();
        Ok(())
    }
    fn check_alive(&self) -> Outcome<()> {
        let root = self.state.parent().unwrap();
        fs::copy(root.join("updates/update.json"), root.join("checking.json")).unwrap();
        if self.program().contains("broken") {
            return Err("the agent stopped".into());
        }
        Ok(())
    }
}

struct Bench {
    root: PathBuf,
    install: PathBuf,
    state: PathBuf,
    updates: PathBuf,
}

impl Bench {
    fn new(name: &str) -> (Self, Fake) {
        let root =
            std::env::temp_dir().join(format!("renderhub-update-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let bench = Self {
            install: root.join("install"),
            state: root.join("state"),
            updates: root.join("updates"),
            root,
        };
        fs::create_dir_all(&bench.install).unwrap();
        fs::create_dir_all(&bench.state).unwrap();
        for program in PROGRAMS {
            fs::write(bench.install.join(program), "1.0.0").unwrap();
        }
        fs::write(bench.state.join("state.db"), "former state").unwrap();
        let fake = Fake {
            install: bench.install.clone(),
            state: bench.state.clone(),
            running: Cell::new(true),
        };
        (bench, fake)
    }

    fn places(&self) -> Places<'_> {
        Places {
            install: &self.install,
            state: &self.state,
            updates: &self.updates,
        }
    }

    fn release(&self, name: &str, number: &str, content: &str) -> PathBuf {
        let release = self.root.join(name);
        fs::create_dir_all(&release).unwrap();
        for program in PROGRAMS {
            fs::write(release.join(program), content).unwrap();
        }
        sign(&release, number, KEY).unwrap();
        release
    }

    fn read(&self, path: &Path) -> String {
        fs::read_to_string(path).unwrap()
    }
}

#[test]
fn a_signed_newer_release_is_installed() {
    let (bench, agent) = Bench::new("ok");
    let release = bench.release("new", "1.1.0", "1.1.0");
    let done = apply(&bench.places(), &release, &public_key(KEY).unwrap(), &agent).unwrap();
    assert_eq!(done, Applied::Updated("1.1.0".into()));
    assert_eq!(agent.installed_version().unwrap(), "1.1.0");
    assert!(agent.running.get());
    assert_eq!(last_update(&bench.updates).unwrap()["state"], "committed");
    // The record a recovery would read, had the session been cut at that moment.
    let checking = bench.read(&bench.root.join("checking.json"));
    assert!(checking.contains(r#""from":"1.0.0""#), "{checking}");
    fs::remove_dir_all(&bench.root).unwrap();
}

#[test]
fn a_release_that_is_not_genuine_changes_nothing() {
    let (bench, agent) = Bench::new("refused");
    let public = public_key(KEY).unwrap();
    let other = public_key(&"2".repeat(64)).unwrap();
    let refused = |release: &Path, key: &str| {
        let error = apply(&bench.places(), release, key, &agent).unwrap_err();
        assert_eq!(agent.installed_version().unwrap(), "1.0.0", "{error}");
        assert!(agent.running.get(), "{error}");
        error
    };
    let good = bench.release("good", "1.1.0", "1.1.0");
    assert!(refused(&good, &other).contains("signature"));

    let manifest = bench.release("manifest", "1.1.0", "1.1.0");
    let text = bench
        .read(&manifest.join(MANIFEST))
        .replace("1.1.0", "9.0.0");
    fs::write(manifest.join(MANIFEST), text).unwrap();
    assert!(refused(&manifest, &public).contains("signature"));

    let program = bench.release("program", "1.1.0", "1.1.0");
    fs::write(program.join(PROGRAMS[1]), "1.1.0 altered").unwrap();
    assert!(refused(&program, &public).contains("does not match"));

    assert!(refused(&bench.release("old", "0.9.0", "0.9.0"), &public).contains("not newer"));
    assert!(refused(&bench.release("same", "1.0.0", "1.0.0"), &public).contains("not newer"));
    fs::remove_dir_all(&bench.root).unwrap();
}

#[test]
fn a_version_that_does_not_hold_is_replaced_by_the_former_one() {
    for (name, content) in [("dies", "1.1.0 broken"), ("lies", "1.0.9")] {
        let (bench, agent) = Bench::new(name);
        let release = bench.release("new", "1.1.0", content);
        let done = apply(&bench.places(), &release, &public_key(KEY).unwrap(), &agent).unwrap();
        assert!(matches!(done, Applied::RolledBack(_)), "{done:?}");
        for program in PROGRAMS {
            assert_eq!(bench.read(&bench.install.join(program)), "1.0.0");
        }
        assert!(agent.running.get());
        // The state of the former version, then what that version writes when it starts.
        assert_eq!(bench.read(&bench.state.join("state.db")), "1.0.0");
        assert_eq!(
            bench.read(&bench.updates.join("backup/state/state.db")),
            "former state"
        );
        assert_eq!(last_update(&bench.updates).unwrap()["state"], "rolled_back");
        fs::remove_dir_all(&bench.root).unwrap();
    }
}

#[test]
fn an_update_cut_short_is_undone_at_the_next_start() {
    let (bench, agent) = Bench::new("cut");
    assert!(!recover(&bench.places(), &agent).unwrap());
    // One program replaced, the other moved away: as after a power cut.
    let backup = bench.updates.join("backup");
    fs::create_dir_all(&backup).unwrap();
    for program in PROGRAMS {
        fs::write(backup.join(program), "1.0.0").unwrap();
    }
    fs::write(bench.install.join(PROGRAMS[0]), "1.1.0").unwrap();
    fs::remove_file(bench.install.join(PROGRAMS[1])).unwrap();
    fs::write(
        bench.updates.join("update.json"),
        r#"{"state":"swapping","from":"1.0.0","to":"1.1.0","wasRunning":true}"#,
    )
    .unwrap();
    agent.running.set(false);
    assert!(recover(&bench.places(), &agent).unwrap());
    for program in PROGRAMS {
        assert_eq!(bench.read(&bench.install.join(program)), "1.0.0");
    }
    assert!(agent.running.get());
    assert!(!recover(&bench.places(), &agent).unwrap());
    fs::remove_dir_all(&bench.root).unwrap();
}
