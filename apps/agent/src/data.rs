//! The data directory of one installation, and the lock that keeps one agent on it.
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const DIRECTORIES: [&str; 8] = [
    "agent",
    "config",
    "providers",
    "models",
    "cache",
    "workspace",
    "updates",
    "logs",
];

#[derive(Debug, Clone)]
pub struct DataDir(PathBuf);

/// Held as long as the agent runs. Windows releases it even if the process is killed.
#[derive(Debug)]
pub struct Instance(#[allow(dead_code)] File);

impl DataDir {
    /// Creates the layout. The default location under the profile is private to the user.
    pub fn open(root: &Path) -> io::Result<Self> {
        let root = std::path::absolute(root)?;
        for name in DIRECTORIES {
            fs::create_dir_all(root.join(name))?;
        }
        Ok(Self(root))
    }

    /// `%LOCALAPPDATA%\RenderHub`
    pub fn default_root() -> Option<PathBuf> {
        std::env::var_os("LOCALAPPDATA").map(|base| PathBuf::from(base).join("RenderHub"))
    }

    pub fn root(&self) -> &Path {
        &self.0
    }

    pub fn database(&self) -> PathBuf {
        self.0.join("agent").join("state.db")
    }

    pub fn logs(&self) -> PathBuf {
        self.0.join("logs")
    }

    fn lock_file(&self) -> io::Result<File> {
        OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.0.join("agent").join("instance.lock"))
    }

    /// `None` when another process already runs on this directory.
    pub fn lock(&self) -> io::Result<Option<Instance>> {
        let file = self.lock_file()?;
        // A probe of `is_running` holds the file for an instant: only a refusal
        // that lasts means that another agent is there.
        for _ in 0..20 {
            match file.try_lock() {
                Ok(()) => return Ok(Some(Instance(file))),
                Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(25)),
                Err(TryLockError::Error(error)) => return Err(error),
            }
        }
        Ok(None)
    }

    pub fn is_running(&self) -> io::Result<bool> {
        // Shared, so that two probes never take each other for the agent.
        match self.lock_file()?.try_lock_shared() {
            Ok(()) => Ok(false),
            Err(TryLockError::WouldBlock) => Ok(true),
            Err(TryLockError::Error(error)) => Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[test]
    fn asking_whether_the_agent_runs_never_prevents_its_start() {
        let root = std::env::temp_dir().join(format!("renderhub-lock-{}", std::process::id()));
        let data = DataDir::open(&root).unwrap();
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !done.load(Ordering::Relaxed) {
                    data.is_running().unwrap();
                }
            });
            let refused = (0..300).filter(|_| data.lock().unwrap().is_none()).count();
            done.store(true, Ordering::Relaxed);
            assert_eq!(refused, 0);
        });
        let held = data.lock().unwrap();
        assert!(data.is_running().unwrap() && data.lock().unwrap().is_none());
        drop(held);
        fs::remove_dir_all(root).unwrap();
    }
}
