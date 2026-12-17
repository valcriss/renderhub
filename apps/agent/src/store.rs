//! Durable local state. Every write is on disk when the call returns.
use rusqlite::{Connection, OptionalExtension};
use std::path::Path;
use std::time::Duration;

const MIGRATIONS: [&str; 1] =
    ["CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;"];

pub struct Store(Connection);

#[derive(Debug)]
pub enum Error {
    Database(rusqlite::Error),
    /// Written by a more recent agent: an older one must not touch it.
    NewerSchema(usize),
}

impl std::fmt::Display for Error {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Database(error) => write!(formatter, "local database: {error}"),
            Self::NewerSchema(version) => write!(
                formatter,
                "the local database has schema {version}, newer than this agent"
            ),
        }
    }
}

impl std::error::Error for Error {}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, Error> {
        let mut connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "synchronous", "FULL")?;
        let transaction =
            connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let version: u32 =
            transaction.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version as usize > MIGRATIONS.len() {
            return Err(Error::NewerSchema(version as usize));
        }
        for migration in &MIGRATIONS[version as usize..] {
            transaction.execute_batch(migration)?;
        }
        transaction.pragma_update(None, "user_version", MIGRATIONS.len() as u32)?;
        transaction.execute(
            "INSERT OR IGNORE INTO meta VALUES ('installation_id', ?1)",
            [uuid::Uuid::new_v4().to_string()],
        )?;
        transaction.commit()?;
        Ok(Self(connection))
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, Error> {
        let found = self
            .0
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(found)
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), Error> {
        self.0.execute(
            "INSERT INTO meta VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2",
            [key, value],
        )?;
        Ok(())
    }

    /// Created once: identifies this installation to the server.
    pub fn installation_id(&self) -> Result<String, Error> {
        Ok(self.get("installation_id")?.unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_state_and_refuses_a_newer_schema() {
        let path = std::env::temp_dir().join(format!("renderhub-store-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let id = {
            let store = Store::open(&path).unwrap();
            store.set("fictional", "one").unwrap();
            store.set("fictional", "two").unwrap();
            store.installation_id().unwrap()
        };
        assert_eq!(id.len(), 36);
        let store = Store::open(&path).unwrap();
        assert_eq!(store.installation_id().unwrap(), id);
        assert_eq!(store.get("fictional").unwrap().as_deref(), Some("two"));
        store.0.pragma_update(None, "user_version", 99).unwrap();
        drop(store);
        assert!(matches!(Store::open(&path), Err(Error::NewerSchema(99))));
        std::fs::remove_file(&path).unwrap();
    }
}
