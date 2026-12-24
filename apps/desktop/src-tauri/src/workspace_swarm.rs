//! Sessions of a swarm's agents (ADR-104). The swarm starts, prompts and ends
//! them; the chat list leaves them out, and their events reach the WebView
//! only while a person reads the chat.

use super::*;
use crate::limit_wait::usage_limit;
use tokio::sync::mpsc;

/// Holds the agents' copies of projects, under the worktree root.
pub(crate) const COPIES_DIRECTORY: &str = "swarm";
/// Names the copy a session worked in, inside its native session directory.
const FOLDER_FILE: &str = "swarm-folder";
/// `run_id` of an agent's session: this and the run's id (`contracts/swarm-v1.ts`).
const SWARM_RUN: &str = "swarm-";

/// What a swarm listens for in one of its sessions.
pub(crate) enum Heard {
    /// The model produced text.
    Answering,
    Error(String),
    /// The harness reported a usage limit in its own words.
    Limit(String),
    Approval(Box<WorkspaceApproval>),
    Other,
}

pub(crate) struct SwarmStart {
    pub session_id: String,
    pub workspace_id: String,
    pub run_id: String,
    pub title: String,
    pub harness: HarnessKind,
    pub model: Option<WorkspaceModel>,
    pub thinking_level: Option<String>,
    pub service_tier: Option<String>,
    pub permission_mode: PermissionMode,
    /// The agent's own copy; `None` is the project folder.
    pub folder: Option<PathBuf>,
}

fn is_swarm(record: &PersistedSession) -> bool {
    record
        .run_id
        .as_deref()
        .is_some_and(|run| run.starts_with(SWARM_RUN))
}

fn heard(event: &WorkspaceEventPayload) -> Heard {
    match event {
        WorkspaceEventPayload::TextDelta { .. } => Heard::Answering,
        WorkspaceEventPayload::Block { block } => match block.kind {
            BlockKind::Assistant if block.text.is_some() => Heard::Answering,
            _ => usage_limit(block).map_or(Heard::Other, |limit| Heard::Limit(limit.to_owned())),
        },
        WorkspaceEventPayload::Error { message } => Heard::Error(message.clone()),
        WorkspaceEventPayload::Approval { approval } => Heard::Approval(Box::new(approval.clone())),
        _ => Heard::Other,
    }
}

impl WorkspaceHost {
    /// Starts one agent of a run. `publish` is the ordinary event route, used
    /// only while the chat is open on screen.
    pub(crate) async fn swarm_start(
        &self,
        gate: &tokio::sync::Mutex<()>,
        authorize: WorkspaceAuthorization<'_>,
        start: SwarmStart,
        publish: WorkspaceEventPublisher,
    ) -> Result<mpsc::UnboundedReceiver<Heard>, WorkspaceError> {
        validate_session_id(&start.session_id)?;
        if let Some(folder) = &start.folder {
            let directory = self.inner.native_root.join(&start.session_id);
            let folder = folder.to_str().ok_or_else(WorkspaceError::invalid)?;
            fs::create_dir_all(&directory).map_err(|_| WorkspaceError::io())?;
            fs::write(directory.join(FOLDER_FILE), folder).map_err(|_| WorkspaceError::io())?;
        }
        let viewed = Arc::new(AtomicBool::new(false));
        lock(&self.inner.swarm)?.insert(start.session_id.clone(), Arc::clone(&viewed));
        let (sender, receiver) = mpsc::unbounded_channel();
        let publisher: WorkspaceEventPublisher = Arc::new(move |event| {
            let _ = sender.send(heard(&event.event));
            if viewed.load(Ordering::Acquire) {
                publish(event);
            }
        });
        let request = WorkspaceLaunchRequest {
            session_id: Some(start.session_id),
            workspace_id: start.workspace_id,
            harness: start.harness,
            title: Some(start.title),
            profile_id: None,
            run_id: Some(format!("{SWARM_RUN}{}", start.run_id)),
            member_id: None,
            task_id: None,
            model: start.model,
            thinking_level: start.thinking_level,
            instructions: None,
            base_instructions: None,
            service_tier: start.service_tier,
            resource_rules: None,
            permission_mode: start.permission_mode,
            network_access: false,
            allowed_tools: None,
            native_subagents: matches!(start.harness, HarnessKind::ClaudeCode | HarnessKind::Codex)
                .then_some(false),
            dependency_history_references: Vec::new(),
            dependency_outputs: Vec::new(),
            coordinator: None,
        };
        self.create_session(gate, authorize, request, publisher)
            .await?;
        Ok(receiver)
    }

    /// Ends a session of a run and its process; a chat open on screen learns
    /// that it closed.
    pub(crate) async fn swarm_close(&self, session_id: &str, publish: &WorkspaceEventPublisher) {
        let _ = self.close_session(session_id).await;
        let viewed = lock(&self.inner.swarm)
            .ok()
            .and_then(|mut sessions| sessions.remove(session_id))
            .is_some_and(|viewed| viewed.load(Ordering::Acquire));
        if viewed && let Ok(record) = self.record(session_id) {
            publish(WorkspaceEvent {
                protocol: WORKSPACE_PROTOCOL,
                session_id: session_id.to_owned(),
                revision: record.revision,
                event: WorkspaceEventPayload::Session {
                    session: session_from_record(&record, SessionStatus::Closed),
                },
            });
        }
    }

    pub(super) fn in_swarm(&self, session_id: &str) -> bool {
        lock(&self.inner.swarm).is_ok_and(|sessions| sessions.contains_key(session_id))
    }

    /// A person opened the chat: from now on it is listed and streams like any
    /// other.
    pub(super) fn swarm_viewed(&self, record: &PersistedSession) {
        if !is_swarm(record) {
            return;
        }
        let session_id = record.id.as_str();
        if let Ok(mut shown) = lock(&self.inner.swarm_shown) {
            shown.insert(session_id.to_owned());
        }
        if let Ok(sessions) = lock(&self.inner.swarm)
            && let Some(viewed) = sessions.get(session_id)
        {
            viewed.store(true, Ordering::Release);
        }
    }

    /// The agents of a run are listed by its own screen; the catalog, which the
    /// shell reads and follows chat by chat, holds only those opened as a chat.
    pub(super) fn swarm_listed(&self, record: &PersistedSession) -> bool {
        !is_swarm(record)
            || lock(&self.inner.swarm_shown).is_ok_and(|shown| shown.contains(&record.id))
    }

    /// The copy a session of a run works or worked in, while it exists.
    pub(super) fn swarm_folder(&self, session_id: &str) -> Option<PathBuf> {
        let file = self.inner.native_root.join(session_id).join(FOLDER_FILE);
        let folder = fs::canonicalize(fs::read_to_string(file).ok()?).ok()?;
        let copies = self.inner.tools.worktree_root().join(COPIES_DIRECTORY);
        folder
            .starts_with(fs::canonicalize(copies).ok()?)
            .then_some(folder)
    }

    /// Answers a request of an agent nobody watches.
    pub(crate) async fn swarm_answer(&self, approval: &WorkspaceApproval, approve: bool) {
        let asks = approval.kind == piui_runtime::workspace_runtime::ApprovalKind::Input
            || approval.form.is_some()
            || approval.options.is_some();
        let wanted: &[ApprovalDecision] = match (approve, asks) {
            (true, false) => &[ApprovalDecision::ApproveOnce],
            (_, true) => &[ApprovalDecision::Cancel, ApprovalDecision::Deny],
            (false, false) => &[ApprovalDecision::Deny, ApprovalDecision::Cancel],
        };
        if let Some(decision) = wanted
            .iter()
            .find(|decision| approval.decisions.contains(decision))
        {
            let _ = self
                .respond(&approval.session_id, approval.id.clone(), *decision, None)
                .await;
        }
    }

    /// ACP agents a swarm may start, as harness ids. Never runs one.
    pub(crate) fn swarm_acp_agents(&self) -> Vec<String> {
        let agents = self.inner.acp.summaries().into_iter();
        agents
            .filter(|agent| agent.status != HarnessAvailability::Unavailable)
            .map(|agent| HarnessKind::Acp(agent.id).to_string())
            .collect()
    }

    /// Drops the catalog rows of a deleted run. Native histories stay with
    /// their harness, as for any deleted chat.
    pub(crate) fn swarm_forget(&self, session_ids: &[String]) -> Result<(), WorkspaceError> {
        let forgotten: std::collections::HashSet<&str> =
            session_ids.iter().map(String::as_str).collect();
        lock(&self.inner.registry)?
            .transact(|sessions| {
                sessions.retain(|record| {
                    record.run_id.is_none() || !forgotten.contains(record.id.as_str())
                });
                Ok(())
            })
            .map_err(|_| WorkspaceError::io())?;
        for session_id in session_ids {
            if let Ok(mut shown) = lock(&self.inner.swarm_shown) {
                shown.remove(session_id);
            }
            self.inner.settings.discard(session_id);
            self.inner.chat_files.forget_session(session_id);
            if let Some(nano) = self.nano_host() {
                nano.web_origins.forget(session_id);
            }
        }
        Ok(())
    }
}
