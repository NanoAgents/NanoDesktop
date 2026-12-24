//! `harness_update_v1`: the harness picker's Update button (ADR-105).
//!
//! The WebView sends only a harness name. What is installed, where, and how it
//! is updated come from host discovery (`piui_runtime::harness_update`). Both
//! commands are refused in safe mode: nothing is asked or installed.

use crate::harness_registry_api::{HARNESS_REGISTRY_EVENT, HARNESS_REGISTRY_PROTOCOL};
use crate::state::HostState;
use piui_runtime::harness_update::{
    HarnessInstall, HarnessUpdateError as RuntimeError, install_at, latest_release, newer_release,
    update,
};
use piui_runtime::workspace_runtime::{
    HarnessKind, invalidate_native_harness_probe, probe_native_harnesses,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, State};

pub(crate) const HARNESS_UPDATE_PROTOCOL: u8 = 1;

/// One installation at a time: two npm runs share a prefix.
static UPDATING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum HarnessUpdateCommand {
    Check {},
    Update { harness: HarnessKind },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessUpdate {
    pub harness: HarnessKind,
    pub installed: String,
    pub latest: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HarnessUpdateResult {
    Checked {
        protocol: u8,
        updates: Vec<HarnessUpdate>,
    },
    Updated {
        protocol: u8,
        harness: HarnessKind,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum HarnessUpdateErrorCode {
    SafeMode,
    NotSupported,
    NpmMissing,
    Busy,
    Failed,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessUpdateError {
    pub code: HarnessUpdateErrorCode,
    pub message: &'static str,
    pub recoverable: bool,
}

impl HarnessUpdateError {
    const fn new(code: HarnessUpdateErrorCode) -> Self {
        let message = match code {
            HarnessUpdateErrorCode::SafeMode => "Safe mode is on: nothing is installed.",
            HarnessUpdateErrorCode::NotSupported => "Nano Desktop cannot update this harness.",
            HarnessUpdateErrorCode::NpmMissing => "Node.js with npm was not found.",
            HarnessUpdateErrorCode::Busy => "The program is in use. Close its chats and try again.",
            HarnessUpdateErrorCode::Failed => "The update failed.",
        };
        Self {
            code,
            message,
            recoverable: true,
        }
    }
}

impl From<RuntimeError> for HarnessUpdateError {
    fn from(error: RuntimeError) -> Self {
        Self::new(match error {
            RuntimeError::NpmMissing => HarnessUpdateErrorCode::NpmMissing,
            RuntimeError::Busy => HarnessUpdateErrorCode::Busy,
            RuntimeError::Failed | RuntimeError::TimedOut => HarnessUpdateErrorCode::Failed,
        })
    }
}

/// The installed harnesses this host can update: built-ins from discovery and
/// the ACP agents it has already checked.
fn installs(acp: Vec<(HarnessKind, PathBuf, Option<String>)>) -> Vec<HarnessInstall> {
    probe_native_harnesses()
        .into_iter()
        .filter_map(|summary| Some((summary.kind, summary.location?, summary.version)))
        .chain(acp)
        .filter_map(|(kind, location, version)| install_at(kind, &location, version.as_deref()))
        .collect()
}

/// Asks for the newest release of each install; a failed lookup offers nothing.
fn check(installs: Vec<HarnessInstall>) -> Vec<HarnessUpdate> {
    std::thread::scope(|scope| {
        let lookups: Vec<_> = installs
            .into_iter()
            .map(|install| {
                scope.spawn(move || {
                    let latest = latest_release(&install).ok()?;
                    newer_release(&install.installed, &latest).then_some(HarnessUpdate {
                        harness: install.harness,
                        installed: install.installed,
                        latest,
                    })
                })
            })
            .collect();
        lookups
            .into_iter()
            .filter_map(|lookup| lookup.join().ok().flatten())
            .collect()
    })
}

#[tauri::command]
pub async fn harness_update_v1(
    app: AppHandle,
    state: State<'_, HostState>,
    command: HarnessUpdateCommand,
) -> Result<HarnessUpdateResult, HarnessUpdateError> {
    if state.inner().safe_mode {
        return Err(HarnessUpdateError::new(HarnessUpdateErrorCode::SafeMode));
    }
    let acp: Vec<_> = state
        .workspace
        .acp_agents()
        .views()
        .into_iter()
        .filter_map(|view| {
            let line = view.command_line?;
            let location = line
                .args
                .first()
                .filter(|arg| std::path::Path::new(arg).is_absolute())
                .cloned()
                .unwrap_or(line.program);
            Some((
                HarnessKind::Acp(view.descriptor.id),
                PathBuf::from(location),
                view.version,
            ))
        })
        .collect();
    let failed = || HarnessUpdateError::new(HarnessUpdateErrorCode::Failed);
    match command {
        HarnessUpdateCommand::Check {} => {
            tauri::async_runtime::spawn_blocking(move || HarnessUpdateResult::Checked {
                protocol: HARNESS_UPDATE_PROTOCOL,
                updates: check(installs(acp)),
            })
            .await
            .map_err(|_| failed())
        }
        HarnessUpdateCommand::Update { harness } => {
            if UPDATING.swap(true, Ordering::AcqRel) {
                return Err(HarnessUpdateError::new(HarnessUpdateErrorCode::Busy));
            }
            let outcome = tauri::async_runtime::spawn_blocking(move || {
                let install = installs(acp)
                    .into_iter()
                    .find(|install| install.harness == harness)
                    .ok_or_else(|| HarnessUpdateError::new(HarnessUpdateErrorCode::NotSupported))?;
                update(&install).map_err(HarnessUpdateError::from)
            })
            .await
            .map_err(|_| failed());
            UPDATING.store(false, Ordering::Release);
            // Even a failed run may have changed the installation.
            invalidate_native_harness_probe();
            let revision = app.state::<HostState>().workspace.acp_agents().revision();
            let _ = app.emit(
                HARNESS_REGISTRY_EVENT,
                serde_json::json!({ "protocol": HARNESS_REGISTRY_PROTOCOL, "revision": revision }),
            );
            outcome??;
            Ok(HarnessUpdateResult::Updated {
                protocol: HARNESS_UPDATE_PROTOCOL,
                harness,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_carry_only_a_harness_name() {
        let update: HarnessUpdateCommand = serde_json::from_value(
            serde_json::json!({ "type": "update", "harness": "claude-code" }),
        )
        .expect("update");
        assert!(matches!(
            update,
            HarnessUpdateCommand::Update {
                harness: HarnessKind::ClaudeCode
            }
        ));
        for invalid in [
            serde_json::json!({ "type": "update" }),
            serde_json::json!({ "type": "update", "harness": "codex", "package": "x" }),
            serde_json::json!({ "type": "check", "registry": "x" }),
            serde_json::json!({ "type": "run", "command": "npm" }),
        ] {
            assert!(
                serde_json::from_value::<HarnessUpdateCommand>(invalid.clone()).is_err(),
                "{invalid}"
            );
        }
    }
}
