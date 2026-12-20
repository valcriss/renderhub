//! Keeps the files jobs have downloaded, by their checksum, so that the next job
//! using one does not fetch it again. Bounded: the least recently used leave
//! first. A file is hashed again before it is handed to a job, and the server
//! still decides which files a job may read.
use crate::data::DataDir;
use crate::executor::describe;
use crate::governor;
use crate::store::Store;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// Without a setting of the administrator.
const DEFAULT_MIB: u64 = 5120;

pub struct Cache {
    folder: PathBuf,
    /// Zero keeps nothing.
    limit: u64,
}

impl Cache {
    pub fn open(data: &DataDir) -> Self {
        let mib = Store::open(&data.database())
            .ok()
            .and_then(|store| governor::setting(&store, "assetCacheMiB"))
            .unwrap_or(DEFAULT_MIB);
        Self::in_folder(data.root().join("cache"), mib.saturating_mul(1024 * 1024))
    }

    fn in_folder(folder: PathBuf, limit: u64) -> Self {
        let cache = Self { folder, limit };
        // A lowered limit applies at once.
        cache.shrink(cache.limit);
        cache
    }

    /// The name under which a file of the server is kept: nothing but a checksum.
    fn entry(&self, item: &Value) -> Option<(PathBuf, u64, String)> {
        let sha256 = item["sha256"].as_str()?;
        let size = item["sizeBytes"].as_u64()?;
        (sha256.len() == 64 && sha256.bytes().all(|b| b.is_ascii_hexdigit()))
            .then(|| (self.folder.join(sha256), size, sha256.to_owned()))
    }

    /// Puts the kept copy at `path`. False when there is none that is intact.
    pub fn take(&self, item: &Value, path: &Path) -> bool {
        let Some((kept, size, sha256)) = self.entry(item) else {
            return false;
        };
        if self.limit == 0 || !kept.is_file() {
            return false;
        }
        if !describe(&kept).is_ok_and(|found| found == (size, sha256)) {
            let _ = fs::remove_file(&kept);
            return false;
        }
        let _ = fs::remove_file(path);
        if link(&kept, path).is_err() {
            return false;
        }
        // Used now: the last to leave.
        if let Ok(file) = fs::File::options().write(true).open(&kept) {
            let _ = file.set_modified(SystemTime::now());
        }
        true
    }

    /// Remembers a file just downloaded and verified. Failing to is no failure.
    pub fn keep(&self, item: &Value, path: &Path) {
        let Some((kept, size, _)) = self.entry(item) else {
            return;
        };
        if size > self.limit || kept.is_file() || fs::create_dir_all(&self.folder).is_err() {
            return;
        }
        self.shrink(self.limit - size);
        let _ = link(path, &kept);
    }

    fn shrink(&self, limit: u64) {
        let mut files: Vec<_> = fs::read_dir(&self.folder)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let found = entry.metadata().ok()?;
                Some((found.modified().ok()?, found.len(), entry.path()))
            })
            .collect();
        files.sort();
        let mut total: u64 = files.iter().map(|(_, size, _)| size).sum();
        for (_, size, path) in files {
            if total <= limit {
                break;
            }
            if fs::remove_file(path).is_ok() {
                total -= size;
            }
        }
    }
}

/// The same bytes under a second name, or a copy where links are not possible.
fn link(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::hard_link(from, to).or_else(|_| fs::copy(from, to).map(drop))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::installer::checksum;
    use serde_json::json;
    use std::time::Duration;

    fn item(content: &[u8]) -> Value {
        json!({ "sha256": checksum(content), "sizeBytes": content.len() })
    }

    #[test]
    fn a_file_is_reused_only_intact_and_the_oldest_leaves_first() {
        let root = std::env::temp_dir().join(format!("renderhub-cache-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let folder = root.join("cache");
        fs::create_dir_all(&root).unwrap();
        let source = |name: &str, content: &[u8]| {
            let path = root.join(name);
            fs::write(&path, content).unwrap();
            path
        };
        let cache = Cache::in_folder(folder.clone(), 10);
        let (a, b, c) = (b"aaaa", b"bbbb", b"cccc");
        cache.keep(&item(a), &source("a", a));
        cache.keep(&item(b), &source("b", b));
        let target = root.join("target");
        assert!(cache.take(&item(a), &target));
        assert_eq!(fs::read(&target).unwrap(), a);

        // Make `b` the older one, whatever the resolution of the clock.
        let old = SystemTime::now() - Duration::from_secs(60);
        let kept_b = folder.join(checksum(b));
        fs::File::options()
            .write(true)
            .open(&kept_b)
            .unwrap()
            .set_modified(old)
            .unwrap();
        cache.keep(&item(c), &source("c", c));
        assert!(!kept_b.is_file(), "the least recently used leaves");
        assert!(folder.join(checksum(a)).is_file());

        // A damaged copy is not handed over, and leaves.
        fs::remove_file(folder.join(checksum(c))).unwrap();
        fs::write(folder.join(checksum(c)), b"cccX").unwrap();
        assert!(!cache.take(&item(c), &target));
        assert!(!folder.join(checksum(c)).is_file());

        // Too large for the cache, or not a checksum: not kept.
        let large = [7u8; 11];
        cache.keep(&item(&large), &source("large", &large));
        cache.keep(&json!({ "sha256": "../escape", "sizeBytes": 4 }), &target);
        assert!(!folder.join(checksum(&large)).is_file());
        assert!(!root.join("escape").exists());

        // A limit of zero empties it.
        let none = Cache::in_folder(folder.clone(), 0);
        assert!(!none.take(&item(a), &target));
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        fs::remove_dir_all(&root).unwrap();
    }
}
