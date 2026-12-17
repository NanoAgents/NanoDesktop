//! Provenance for a Web copy. Only the verified online importer may prepare a
//! binding. Only a new local chat can consume it. Neither a path, a message, a
//! raw account id nor a URL is part of the saved reference. Opening the original
//! always goes through a new, profile-checked cloud launch.
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use piui_nano::TransferId;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tauri::{AppHandle, State};
use uuid::Uuid;

use super::{NanoAccountStateV1, NanoHost};
use crate::placement_api::{PlacementCommandV1, PlacementResultV1, dispatch_placement};
use crate::state::HostState;
use crate::workspace_api::web_send::origin_project;
use crate::workspace_api::{
    HarnessKind, WorkspaceCommand, WorkspaceError, WorkspaceResult, dispatch_workspace_command,
    event_publisher,
};

/// Reuse the strict DTOs of both existing creation paths. This command
/// admits only their ordinary Nano chat creation variants.
#[derive(Deserialize)]
#[serde(untagged)]
pub enum Start {
    Plain(WorkspaceCommand),
    Placed(PlacementCommandV1),
}

impl Start {
    fn project(&self) -> Result<&str, WorkspaceError> {
        match self {
            Self::Plain(WorkspaceCommand::CreateSession {
                workspace_id,
                harness: HarnessKind::Nano,
                ..
            })
            | Self::Placed(PlacementCommandV1::CreateChat {
                workspace_id,
                harness: HarnessKind::Nano,
                ..
            }) => Ok(workspace_id),
            _ => Err(WorkspaceError::invalid()),
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Started {
    Plain(WorkspaceResult),
    Placed(PlacementResultV1),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OriginRequest {
    session_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    workspace_id: String,
    transfer_id: TransferId,
}

#[derive(PartialEq, Eq)]
struct Owner {
    workspace: String,
    scope: String,
    epoch: (u64, u64),
}

fn hash(values: &[&str]) -> String {
    let mut hasher = Sha256::new();
    for value in values {
        hasher.update((value.len() as u64).to_le_bytes());
        hasher.update(value.as_bytes());
    }
    format!("{:x}", hasher.finalize())
}

impl Owner {
    fn current(nano: &NanoHost) -> Option<Self> {
        let epoch = nano.window_epoch()?;
        let status = nano.status();
        if nano.safe_mode
            || status.state != NanoAccountStateV1::SignedIn
            || status.capabilities.and_then(|c| c.context_transfer) == Some(false)
        {
            return None;
        }
        let workspace = status.selected_workspace_id?;
        let profile = status
            .workspaces
            .iter()
            .find(|w| w.id == workspace)?
            .profile_id
            .as_deref()
            .filter(|p| piui_nano::cloud::is_profile_id(p))?;
        let device = status.device?;
        let scope = hash(&[
            "web-origin-v1",
            &status.server.origin,
            &device.id,
            &workspace,
            profile,
        ]);
        (nano.window_epoch() == Some(epoch)).then_some(Self {
            workspace,
            scope,
            epoch,
        })
    }
}

struct Pending {
    request: String,
    project: String,
    owner: Owner,
    transfer: TransferId,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    transfer: TransferId,
    binding: String,
}

impl Saved {
    fn new(owner: &Owner, project: &str, session: &str, transfer: TransferId) -> Self {
        Self {
            binding: hash(&[&owner.scope, project, session, transfer.as_str()]),
            transfer,
        }
    }
}

pub(crate) struct Origins {
    folder: PathBuf,
    pending: Mutex<Option<Pending>>,
}

impl Origins {
    pub(super) fn new(root: &Path) -> Self {
        Self {
            folder: root.join("nano").join("web-origins-v1"),
            pending: Mutex::new(None),
        }
    }

    pub(super) fn accept(
        &self,
        nano: &NanoHost,
        epoch: Option<(u64, u64)>,
        workspace: &str,
        transfer: &str,
        project: &str,
    ) -> Option<String> {
        let mut guard = self.pending.lock().ok()?;
        *guard = None;
        let owner = Owner::current(nano)?;
        if workspace != owner.workspace || Some(owner.epoch) != epoch {
            return None;
        }
        let request = Uuid::new_v4().to_string();
        *guard = Some(Pending {
            request: request.clone(),
            project: project.into(),
            owner,
            transfer: TransferId::parse(transfer).ok()?,
        });
        Some(request)
    }

    fn allowed(&self, project: &str, request: &str, owner: Option<Owner>) -> bool {
        self.pending.lock().ok().is_some_and(|guard| {
            guard.as_ref().is_some_and(|p| {
                p.request == request && p.project == project && Some(&p.owner) == owner.as_ref()
            })
        })
    }

    fn record_first(
        &self,
        project: &str,
        session: &str,
        request: &str,
        current: impl FnOnce() -> Option<Owner>,
    ) -> bool {
        let Ok(mut guard) = self.pending.lock() else {
            return false;
        };
        if guard.as_ref().is_none_or(|p| p.request != request) {
            return false;
        }
        if let Some(p) = guard.take()
            && p.project == project
            && current().as_ref() == Some(&p.owner)
        {
            let _ = self.save(session, Saved::new(&p.owner, project, session, p.transfer));
            return true;
        }
        false
    }

    fn path(&self, session: &str) -> PathBuf {
        self.folder.join(format!("{}.json", hash(&[session])))
    }

    fn save(&self, session: &str, value: Saved) -> std::io::Result<()> {
        fs::create_dir_all(&self.folder)?;
        if !self.regular_folder() {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            fs::set_permissions(&self.folder, fs::Permissions::from_mode(0o700))?;
        }
        let mut file = tempfile::NamedTempFile::new_in(&self.folder)?;
        serde_json::to_writer(file.as_file_mut(), &value)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(self.path(session))?;
        Ok(())
    }

    fn regular_folder(&self) -> bool {
        fs::symlink_metadata(&self.folder).is_ok_and(|m| m.is_dir() && !redirect(&m))
    }

    fn read(&self, owner: &Owner, project: &str, session: &str) -> Option<Origin> {
        if !self.regular_folder() {
            return None;
        }
        let path = self.path(session);
        let meta = fs::symlink_metadata(&path).ok()?;
        if !meta.is_file() || redirect(&meta) {
            return None;
        }
        let saved: Saved = serde_json::from_reader(fs::File::open(path).ok()?).ok()?;
        let expect = Saved::new(owner, project, session, saved.transfer);
        (expect.binding == saved.binding).then(|| Origin {
            workspace_id: owner.workspace.clone(),
            transfer_id: expect.transfer,
        })
    }

    pub(crate) fn forget(&self, session: &str) {
        if let Ok(_guard) = self.pending.lock()
            && self.regular_folder()
        {
            let _ = fs::remove_file(self.path(session));
        }
    }

    pub(super) fn clear(&self) {
        let Ok(mut guard) = self.pending.lock() else {
            return;
        };
        *guard = None;
        if self.regular_folder()
            && let Ok(files) = fs::read_dir(&self.folder)
        {
            for entry in files.flatten() {
                if entry.file_type().is_ok_and(|ty| ty.is_file())
                    && entry
                        .file_name()
                        .to_str()
                        .and_then(|s| s.strip_suffix(".json"))
                        .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
                {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
}

fn redirect(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt as _;
        // FILE_ATTRIBUTE_REPARSE_POINT includes junctions.
        if meta.file_attributes() & 0x0400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

/// Local-only creation. The ordinary host commands and the remote dispatcher
/// never see this UUID. A failed start can be retried with the original copy.
#[tauri::command]
pub async fn nano_web_dialog_start_v1(
    app: AppHandle,
    nano: State<'_, Arc<NanoHost>>,
    host: State<'_, HostState>,
    command: Start,
    web_dialog_request_id: String,
) -> Result<Started, WorkspaceError> {
    if host.safe_mode {
        return Err(WorkspaceError::safe_mode());
    }
    let project = command.project()?;
    let _operation = super::web_dialog::OPERATION
        .try_lock()
        .map_err(|_| WorkspaceError::conflict())?;
    if !nano
        .web_origins
        .allowed(project, &web_dialog_request_id, Owner::current(&nano))
    {
        return Err(WorkspaceError::conflict());
    }
    let result = match command {
        Start::Plain(value) => {
            Started::Plain(dispatch_workspace_command(&host, value, event_publisher(app)).await?)
        }
        Start::Placed(value) => {
            Started::Placed(dispatch_placement(&host, value, event_publisher(app)).await?)
        }
    };
    let session = match &result {
        Started::Plain(WorkspaceResult::Session { snapshot })
        | Started::Placed(PlacementResultV1::Created { snapshot, .. }) => &snapshot.session.id,
        _ => return Err(WorkspaceError::conflict()),
    };
    // Bind the new chat even if subsequent settings leave its first message
    // in drafts. If custody changed during launch never proceed to a send.
    let _admission = host.live_runtime_operation_gate.lock().await;
    let project = origin_project(&host, session);
    if !nano.web_origins.record_first(
        project.as_deref().unwrap_or_default(),
        session,
        &web_dialog_request_id,
        || Owner::current(&nano),
    ) {
        return Err(WorkspaceError::conflict());
    }
    Ok(result)
}

/// Main-window only. No list or write command is exposed.
#[tauri::command]
pub async fn nano_web_dialog_origin_v1(
    nano: State<'_, Arc<NanoHost>>,
    host: State<'_, HostState>,
    request: OriginRequest,
) -> Result<Option<Origin>, ()> {
    if host.safe_mode {
        return Ok(None);
    }
    let _operation = host.live_runtime_operation_gate.lock().await;
    Ok(current_origin(&nano, &host, &request.session_id))
}

fn current_origin(nano: &NanoHost, host: &HostState, session_id: &str) -> Option<Origin> {
    let project = origin_project(host, session_id)?;
    let _guard = nano.web_origins.pending.lock().ok()?;
    let owner = Owner::current(nano)?;
    let value = nano.web_origins.read(&owner, &project, session_id)?;
    (Owner::current(nano).as_ref() == Some(&owner)).then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owner(scope: &str) -> Owner {
        Owner {
            workspace: "ws_private".into(),
            scope: scope.into(),
            epoch: (1, 1),
        }
    }

    #[test]
    fn web_creation_never_dispatches_a_different_command_or_harness() {
        for request in [
            r#"{"type":"openSession","sessionId":"existing"}"#,
            r#"{"type":"snapshot","sessionId":"existing"}"#,
            r#"{"type":"createSession","workspaceId":"project","harness":"codex","permissionMode":"read-only"}"#,
        ] {
            let start: Start = serde_json::from_str(request).expect("existing command shape");
            assert!(start.project().is_err());
        }
        for kind in ["createSession", "createChat"] {
            let start: Start = serde_json::from_value(serde_json::json!({"type":kind,"workspaceId":"project","harness":"nano","permissionMode":"read-only"})).expect("valid creation");
            assert_eq!(start.project().expect("allowed"), "project");
        }
    }

    #[test]
    fn only_the_approved_creation_id_can_bind_once_in_its_generation() {
        let root = tempfile::tempdir().expect("private app folder");
        let origins = Origins::new(root.path());
        let prepare = || {
            *origins.pending.lock().expect("pending") = Some(Pending {
                request: "accepted".into(),
                project: "project".into(),
                owner: owner("person"),
                transfer: TransferId::parse("ctr_abcdefghijklmnopqrstuv").expect("server id"),
            });
        };
        prepare();
        assert!(!origins.allowed("project", "wrong", Some(owner("person"))));
        assert!(!origins.allowed("other", "accepted", Some(owner("person"))));
        assert!(!origins.allowed("project", "accepted", None));
        assert!(!origins.allowed("project", "accepted", Some(owner("other"))));
        assert!(origins.allowed("project", "accepted", Some(owner("person"))));
        origins.record_first("project", "unrelated", "ordinary", || Some(owner("person")));
        assert!(!origins.path("unrelated").exists());
        origins.record_first("project", "first", "accepted", || Some(owner("person")));
        assert!(origins.read(&owner("person"), "project", "first").is_some());
        origins.record_first("project", "second", "accepted", || Some(owner("person")));
        assert!(!origins.path("second").exists());
        prepare();
        origins.record_first("project", "third", "accepted", || {
            Some(Owner {
                epoch: (1, 2),
                ..owner("person")
            })
        });
        assert!(!origins.path("third").exists());
        prepare();
        origins.clear();
        origins.record_first("project", "last", "accepted", || Some(owner("person")));
        assert!(!origins.path("last").exists());
        assert!(!origins.path("first").exists());
    }

    #[test]
    fn origin_survives_restart_only_for_its_own_chat_project_and_owner() {
        let root = tempfile::tempdir().expect("private app folder");
        let origins = Origins::new(root.path());
        let id = TransferId::parse("ctr_abcdefghijklmnopqrstuv").expect("server id");
        let mut who = owner("local-owner");
        let value = Saved::new(&who, "project-private", "chat-private", id.clone());
        origins.save("chat-private", value).expect("saved");
        let record = fs::read_to_string(origins.path("chat-private")).expect("read");
        for plain in [
            "local-owner",
            "ws_private",
            "project-private",
            "chat-private",
        ] {
            assert!(!record.contains(plain));
        }
        drop(origins);
        let origins = Origins::new(root.path());
        who.epoch = (2, 4);
        let reference = origins
            .read(&who, "project-private", "chat-private")
            .expect("reopened");
        assert_eq!(reference.transfer_id, id);
        assert_eq!(reference.workspace_id, "ws_private");
        assert!(
            origins
                .read(
                    &owner("replacement-profile"),
                    "project-private",
                    "chat-private"
                )
                .is_none()
        );
        assert!(
            origins
                .read(&who, "another-project", "chat-private")
                .is_none()
        );
        fs::write(origins.path("other"), &record).expect("copy");
        assert!(origins.read(&who, "project-private", "other").is_none());
        origins.forget("chat-private");
        assert!(!origins.path("chat-private").exists());
        assert!(origins.path("other").exists());
        fs::write(origins.path("other"), record.replace("ctr_", "url_")).expect("bad transfer id");
        assert!(origins.read(&who, "project-private", "other").is_none());
        origins.clear();
        assert!(!origins.path("other").exists());
    }
}
