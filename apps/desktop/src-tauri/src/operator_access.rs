//! The person's switch for the local operator API (ADR-107): the listener and
//! protocol of the `PIUI_AGENT_API_*` start, without shell variables or a
//! restart. Off until a person turns it on, never in safe mode. While on, the
//! port and capability are in one owner-only connection file that this module
//! writes and removes; the WebView never receives the capability.

use crate::agent_api::Server;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{
    Arc, Mutex, MutexGuard, PoisonError,
    atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, State};

const DIRECTORY: &str = "operator-api";
const CONNECTION_FILE: &str = "connection.json";
const PENDING_FILE: &str = "connection.pending";
/// Present while the person wants the access on, so it survives a restart.
const ENABLED_FILE: &str = "enabled";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperatorAccessV1 {
    pub protocol: u8,
    pub enabled: bool,
    pub read_only: bool,
    /// Started with `PIUI_AGENT_API_*`: the switch does not control it.
    pub external: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connection_file: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OperatorAccessRequest {}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OperatorAccessSetRequest {
    pub enabled: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct OperatorAccessError {
    pub code: &'static str,
}

const READ_ONLY: OperatorAccessError = OperatorAccessError { code: "read-only" };
const UNAVAILABLE: OperatorAccessError = OperatorAccessError {
    code: "unavailable",
};
const IO: OperatorAccessError = OperatorAccessError { code: "io" };

struct Running {
    revoked: Arc<AtomicBool>,
    task: tauri::async_runtime::JoinHandle<()>,
}

pub(crate) struct OperatorAccess {
    directory: PathBuf,
    safe_mode: bool,
    external: bool,
    running: Mutex<Option<Running>>,
}

impl OperatorAccess {
    pub(crate) fn new(app_data_dir: &Path, safe_mode: bool, external: bool) -> Self {
        Self {
            directory: app_data_dir.join(DIRECTORY),
            safe_mode,
            external,
            running: Mutex::new(None),
        }
    }

    /// Turns the access back on after a restart, and removes a connection file
    /// left by a host that did not exit normally.
    pub(crate) fn restore(&self, app: &AppHandle) {
        let _ = fs::remove_file(self.directory.join(CONNECTION_FILE));
        if !self.safe_mode
            && !self.external
            && self.directory.join(ENABLED_FILE).exists()
            && let Err(error) = self.start(app)
        {
            eprintln!("event=operator_access_start_failed kind={:?}", error.kind());
        }
    }

    /// Closes the port and removes the connection file; the choice stays.
    pub(crate) fn stop(&self) {
        if let Some(running) = self.running().take() {
            running.revoked.store(true, Ordering::SeqCst);
            running.task.abort();
        }
        let _ = fs::remove_file(self.directory.join(CONNECTION_FILE));
    }

    fn running(&self) -> MutexGuard<'_, Option<Running>> {
        self.running.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn start(&self, app: &AppHandle) -> io::Result<()> {
        let mut running = self.running();
        if running.is_some() {
            return Ok(());
        }
        // Two random UUIDs: 64 hex characters.
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let server = Server::bind(0, token.clone())?;
        write_connection(&self.directory, server.port()?, &token)?;
        let revoked = Arc::new(AtomicBool::new(false));
        let task = server.start(app.clone(), revoked.clone());
        *running = Some(Running { revoked, task });
        Ok(())
    }

    fn set(&self, app: &AppHandle, enabled: bool) -> Result<OperatorAccessV1, OperatorAccessError> {
        if self.safe_mode {
            return Err(READ_ONLY);
        }
        if self.external {
            return Err(UNAVAILABLE);
        }
        if enabled {
            self.start(app).map_err(|_| IO)?;
            if fs::write(self.directory.join(ENABLED_FILE), b"").is_err() {
                self.stop();
                return Err(IO);
            }
        } else {
            self.stop();
            forget(&self.directory).map_err(|_| IO)?;
        }
        Ok(self.status())
    }

    fn status(&self) -> OperatorAccessV1 {
        let on = self.running().is_some();
        OperatorAccessV1 {
            protocol: 1,
            enabled: on || self.external,
            read_only: self.safe_mode,
            external: self.external,
            connection_file: on.then(|| {
                self.directory
                    .join(CONNECTION_FILE)
                    .to_string_lossy()
                    .into_owned()
            }),
        }
    }
}

fn forget(directory: &Path) -> io::Result<()> {
    match fs::remove_file(directory.join(ENABLED_FILE)) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Owner-only on Unix; on Windows the user profile's access list applies.
fn write_connection(directory: &Path, port: u16, token: &str) -> io::Result<()> {
    fs::create_dir_all(directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))?;
    }
    let pending = directory.join(PENDING_FILE);
    let _ = fs::remove_file(&pending);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&pending)?;
    let connection = json!({"port": port, "token": token, "pid": std::process::id()});
    file.write_all(connection.to_string().as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(&pending, directory.join(CONNECTION_FILE))
}

#[tauri::command]
pub async fn operator_access_v1(
    access: State<'_, OperatorAccess>,
    request: OperatorAccessRequest,
) -> Result<OperatorAccessV1, OperatorAccessError> {
    let OperatorAccessRequest {} = request;
    Ok(access.status())
}

#[tauri::command]
pub async fn operator_access_set_v1(
    app: AppHandle,
    access: State<'_, OperatorAccess>,
    request: OperatorAccessSetRequest,
) -> Result<OperatorAccessV1, OperatorAccessError> {
    access.set(&app, request.enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connection_file_is_replaced_and_owner_only() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join(DIRECTORY);
        write_connection(&directory, 1111, &"a".repeat(64)).unwrap();
        write_connection(&directory, 2222, &"b".repeat(64)).unwrap();
        let stored: serde_json::Value =
            serde_json::from_slice(&fs::read(directory.join(CONNECTION_FILE)).unwrap()).unwrap();
        assert_eq!(stored["port"], 2222);
        assert_eq!(stored["token"], "b".repeat(64));
        assert!(!directory.join(PENDING_FILE).exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&directory), 0o700);
            assert_eq!(mode(&directory.join(CONNECTION_FILE)), 0o600);
        }
    }

    #[test]
    fn safe_mode_and_a_stopped_host_report_no_connection() {
        let root = tempfile::tempdir().unwrap();
        let access = OperatorAccess::new(root.path(), true, false);
        let status = access.status();
        assert!(!status.enabled && status.read_only && status.connection_file.is_none());
        write_connection(&access.directory, 1111, &"a".repeat(64)).unwrap();
        access.stop();
        assert!(!access.directory.join(CONNECTION_FILE).exists());
        assert!(forget(&access.directory).is_ok());
    }
}
