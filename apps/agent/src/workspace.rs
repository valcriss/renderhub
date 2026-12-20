//! `workspace/<jobId>/<attemptId>/`: what survives a stop, a crash or a cut.
use crate::credential;
use crate::data::DataDir;
use serde_json::{Value, json};
use std::io;
use std::path::{Path, PathBuf};

/// An attempt held by this agent.
pub struct Attempt {
    pub job_id: String,
    pub attempt_id: String,
    pub directory: PathBuf,
    /// What the claim answered, without the lease token.
    pub claim: Value,
}

/// A produced file, recorded once the computation is over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Produced {
    pub output_name: String,
    pub file: String,
    pub content_type: String,
    pub size: u64,
    pub sha256: String,
}

// Identifiers come from the server, and become directory names.
fn identifier(value: &str) -> io::Result<&str> {
    if value.len() == 36 && uuid::Uuid::try_parse(value).is_ok() {
        Ok(value)
    } else {
        Err(io::Error::other("unexpected identifier"))
    }
}

/// A name that cannot leave its directory.
pub fn plain_name(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn write_atomically(path: &Path, value: &Value) -> io::Result<()> {
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, value.to_string())?;
    std::fs::rename(temporary, path)
}

fn read(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

impl Attempt {
    pub fn create(data: &DataDir, mut claim: Value) -> io::Result<Self> {
        let text = |name: &str| claim[name].as_str().unwrap_or_default().to_owned();
        let (job_id, attempt_id, token) = (text("jobId"), text("attemptId"), text("leaseToken"));
        let directory = data
            .root()
            .join("workspace")
            .join(identifier(&job_id)?)
            .join(identifier(&attempt_id)?);
        std::fs::create_dir_all(directory.join("inputs"))?;
        std::fs::create_dir_all(directory.join("outputs"))?;
        if let Some(object) = claim.as_object_mut() {
            object.remove("leaseToken");
        }
        // The token is a secret: sealed for this Windows user.
        credential::save(&directory.join("lease.bin"), &token)?;
        write_atomically(&directory.join("state.json"), &claim)?;
        Ok(Self {
            job_id,
            attempt_id,
            directory,
            claim,
        })
    }

    pub fn lease_token(&self) -> io::Result<String> {
        credential::load(&self.directory.join("lease.bin"))?
            .ok_or_else(|| io::Error::other("the lease token is missing"))
    }

    pub fn record(&self, outputs: &[Produced]) -> io::Result<()> {
        let list: Vec<Value> = outputs
            .iter()
            .map(|o| {
                json!({ "outputName": o.output_name, "file": o.file, "contentType": o.content_type,
                        "sizeBytes": o.size, "sha256": o.sha256 })
            })
            .collect();
        write_atomically(&self.directory.join("outputs.json"), &json!(list))
    }

    /// `None` as long as the computation is not over.
    pub fn produced(&self) -> Option<Vec<Produced>> {
        let text = |value: &Value| value.as_str().map(str::to_owned);
        read(&self.directory.join("outputs.json"))?
            .as_array()?
            .iter()
            .map(|o| {
                Some(Produced {
                    output_name: text(&o["outputName"])?,
                    file: text(&o["file"]).filter(|file| plain_name(file))?,
                    content_type: text(&o["contentType"])?,
                    size: o["sizeBytes"].as_u64()?,
                    sha256: text(&o["sha256"])?,
                })
            })
            .collect()
    }

    /// Only after the server has accepted the result, or refused the attempt.
    pub fn remove(&self) -> io::Result<()> {
        // The record goes first: a partly removed directory is never resumed.
        // Already gone when a first try removed it and not the rest.
        match std::fs::remove_file(self.directory.join("state.json")) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        match std::fs::remove_dir_all(&self.directory) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        if let Some(job) = self.directory.parent() {
            // Refused while another attempt of the job remains.
            let _ = std::fs::remove_dir(job);
        }
        Ok(())
    }
}

/// The attempts left to finish, usually none.
pub fn pending(data: &DataDir) -> Vec<Attempt> {
    let list = |path: PathBuf| {
        std::fs::read_dir(path)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                identifier(&name).ok()?;
                Some((name, entry.path()))
            })
    };
    list(data.root().join("workspace"))
        .flat_map(|(job_id, job)| {
            list(job).filter_map(move |(attempt_id, directory)| {
                let claim = read(&directory.join("state.json"))?;
                Some(Attempt {
                    job_id: job_id.clone(),
                    attempt_id,
                    directory,
                    claim,
                })
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(name: &str) -> DataDir {
        let root = std::env::temp_dir().join(format!("renderhub-{name}-{}", std::process::id()));
        DataDir::open(&root).unwrap()
    }

    #[test]
    fn an_attempt_survives_with_its_token_sealed() {
        let data = sandbox("work");
        let id = || uuid::Uuid::new_v4().to_string();
        let claim =
            json!({ "jobId": id(), "attemptId": id(), "leaseToken": "fictional-lease-token" });
        let attempt = Attempt::create(&data, claim).unwrap();
        let state = std::fs::read_to_string(attempt.directory.join("state.json")).unwrap();
        assert!(!state.contains("fictional-lease-token"));
        assert_eq!(attempt.produced(), None);
        let output = Produced {
            output_name: "image".into(),
            file: "result.png".into(),
            content_type: "image/png".into(),
            size: 3,
            sha256: "a".repeat(64),
        };
        attempt.record(std::slice::from_ref(&output)).unwrap();

        let found = pending(&data);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].lease_token().unwrap(), "fictional-lease-token");
        assert_eq!(found[0].produced(), Some(vec![output]));
        found[0].remove().unwrap();
        assert!(pending(&data).is_empty());
        std::fs::remove_dir_all(data.root()).unwrap();
    }

    #[test]
    fn server_identifiers_cannot_leave_the_workspace() {
        let data = sandbox("paths");
        let claim = json!({ "jobId": r"..\..\evil", "attemptId": "..", "leaseToken": "x" });
        assert!(Attempt::create(&data, claim).is_err());
        for name in ["", ".", "..", r"a\b", "a/b", "c:d"] {
            assert!(!plain_name(name), "{name}");
        }
        std::fs::remove_dir_all(data.root()).unwrap();
    }
}
