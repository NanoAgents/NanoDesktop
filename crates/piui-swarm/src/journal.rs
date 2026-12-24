//! The append-only journal and the saved recipes (SQLite, one file).

use crate::model::{Recipe, RunStatus, RunSummary, SavedRecipe, SwarmError, SwarmErrorCode};
use crate::state::{Event, RunState};
use rusqlite::{Connection, OptionalExtension as _, params};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS run (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, title TEXT NOT NULL,
  status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  done INTEGER NOT NULL, total INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS event (
  run_id TEXT NOT NULL REFERENCES run(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS recipe (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, body TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
PRAGMA user_version = 1;
";

pub struct Journal {
    connection: Mutex<Connection>,
}

const IO: SwarmError = SwarmError::new(SwarmErrorCode::IoError);
const NOT_FOUND: SwarmError = SwarmError::new(SwarmErrorCode::NotFound);

fn io(_: impl std::error::Error) -> SwarmError {
    IO
}

fn text(value: &impl serde::Serialize) -> Result<String, SwarmError> {
    serde_json::to_string(value).map_err(io)
}

fn status_text(status: RunStatus) -> Result<String, SwarmError> {
    match serde_json::to_value(status) {
        Ok(serde_json::Value::String(text)) => Ok(text),
        _ => Err(IO),
    }
}

impl Journal {
    /// # Errors
    ///
    /// The file cannot be opened or belongs to a newer version.
    pub fn open(path: &Path) -> Result<Self, SwarmError> {
        let connection = Connection::open(path).map_err(io)?;
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(io)?;
        if version > 1 {
            return Err(IO);
        }
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
            )
            .map_err(io)?;
        connection.execute_batch(SCHEMA).map_err(io)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        // A panic cannot leave a half-written transaction behind.
        self.connection
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Appends `events` after `first_seq - 1` and stores the run's new summary,
    /// all or nothing.
    ///
    /// # Errors
    ///
    /// Nothing was written.
    pub fn append(
        &self,
        first_seq: u64,
        at: &str,
        events: &[Event],
        summary: &RunSummary,
    ) -> Result<(), SwarmError> {
        let mut connection = self.lock();
        let transaction = connection.transaction().map_err(io)?;
        transaction
            .execute(
                "INSERT INTO run (id, workspace_id, title, status, created_at, updated_at, done, total)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT (id) DO UPDATE SET status = ?4, updated_at = ?6, done = ?7, total = ?8",
                params![
                    summary.id,
                    summary.workspace_id,
                    summary.title,
                    status_text(summary.status)?,
                    summary.created_at,
                    summary.updated_at,
                    summary.done,
                    summary.total
                ],
            )
            .map_err(io)?;
        {
            let mut insert = transaction
                .prepare_cached("INSERT INTO event (run_id, seq, at, body) VALUES (?1, ?2, ?3, ?4)")
                .map_err(io)?;
            for (seq, event) in (first_seq..).zip(events) {
                let seq = i64::try_from(seq).map_err(io)?;
                insert
                    .execute(params![summary.id, seq, at, text(event)?])
                    .map_err(io)?;
            }
        }
        transaction.commit().map_err(io)
    }

    /// # Errors
    ///
    /// The run is unknown or its journal cannot be read in full.
    pub fn load(&self, run_id: &str) -> Result<RunState, SwarmError> {
        let connection = self.lock();
        let mut query = connection
            .prepare_cached("SELECT seq, at, body FROM event WHERE run_id = ?1 ORDER BY seq")
            .map_err(io)?;
        let mut rows = query.query([run_id]).map_err(io)?;
        let mut state: Option<RunState> = None;
        while let Some(row) = rows.next().map_err(io)? {
            let seq: i64 = row.get(0).map_err(io)?;
            let at: String = row.get(1).map_err(io)?;
            let body: String = row.get(2).map_err(io)?;
            let event: Event = serde_json::from_str(&body).map_err(io)?;
            match state.as_mut() {
                None => state = RunState::create(run_id, &at, &event),
                Some(state) => state.apply(&at, &event),
            }
            if state.as_ref().map(|state| state.revision) != u64::try_from(seq).ok() {
                return Err(IO);
            }
        }
        state.ok_or(NOT_FOUND)
    }

    /// # Errors
    ///
    /// The list cannot be read.
    pub fn runs(&self, workspace_id: Option<&str>) -> Result<Vec<RunSummary>, SwarmError> {
        let connection = self.lock();
        let mut query = connection
            .prepare_cached(
                "SELECT id, workspace_id, title, status, created_at, updated_at, done, total
                 FROM run WHERE ?1 IS NULL OR workspace_id = ?1 ORDER BY created_at DESC, id",
            )
            .map_err(io)?;
        let rows = query
            .query_map([workspace_id], |row| {
                let status: String = row.get(3)?;
                Ok(RunSummary {
                    id: row.get(0)?,
                    workspace_id: row.get(1)?,
                    title: row.get(2)?,
                    status: serde_json::from_value(serde_json::Value::String(status))
                        .unwrap_or(RunStatus::Failed),
                    created_at: row.get(4)?,
                    updated_at: row.get(5)?,
                    done: row.get(6)?,
                    total: row.get(7)?,
                })
            })
            .map_err(io)?;
        rows.collect::<Result<_, _>>().map_err(io)
    }

    /// # Errors
    ///
    /// The run stays when it cannot be removed.
    pub fn delete_run(&self, run_id: &str) -> Result<(), SwarmError> {
        let removed = self
            .lock()
            .execute("DELETE FROM run WHERE id = ?1", [run_id])
            .map_err(io)?;
        if removed == 0 { Err(NOT_FOUND) } else { Ok(()) }
    }

    /// Saved recipes by name; one that no longer reads is left out.
    ///
    /// # Errors
    ///
    /// The list cannot be read.
    pub fn recipes(&self) -> Result<Vec<SavedRecipe>, SwarmError> {
        let connection = self.lock();
        let mut query = connection
            .prepare_cached(
                "SELECT id, name, body, updated_at FROM recipe ORDER BY name COLLATE NOCASE, id",
            )
            .map_err(io)?;
        let rows = query
            .query_map([], |row| {
                let body: String = row.get(2)?;
                Ok(serde_json::from_str::<Recipe>(&body).ok().map(|recipe| {
                    Ok::<_, rusqlite::Error>(SavedRecipe {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        recipe,
                        updated_at: row.get(3)?,
                    })
                }))
            })
            .map_err(io)?;
        let mut saved = Vec::new();
        for row in rows {
            if let Some(recipe) = row.map_err(io)? {
                saved.push(recipe.map_err(io)?);
            }
        }
        Ok(saved)
    }

    /// # Errors
    ///
    /// Nothing was written.
    pub fn save_recipe(
        &self,
        id: &str,
        name: &str,
        recipe: &Recipe,
        at: &str,
    ) -> Result<(), SwarmError> {
        self.lock()
            .execute(
                "INSERT INTO recipe (id, name, body, updated_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (id) DO UPDATE SET name = ?2, body = ?3, updated_at = ?4",
                params![id, name, text(recipe)?, at],
            )
            .map(|_| ())
            .map_err(io)
    }

    /// # Errors
    ///
    /// The recipe is unknown or could not be removed.
    pub fn delete_recipe(&self, id: &str) -> Result<(), SwarmError> {
        let connection = self.lock();
        let known: Option<i64> = connection
            .query_row("SELECT 1 FROM recipe WHERE id = ?1", [id], |row| row.get(0))
            .optional()
            .map_err(io)?;
        known.ok_or(NOT_FOUND)?;
        connection
            .execute("DELETE FROM recipe WHERE id = ?1", [id])
            .map(|_| ())
            .map_err(io)
    }
}
