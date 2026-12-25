//! The tail of a chat (ADR-109): what the application does by itself after an
//! agent's answer. The harness keeps its turns, tools, credentials and history.
mod checks;
mod engine;
mod model;
mod store;
#[cfg(test)]
mod tests;
mod words;

use crate::api::verified_project_directory;
use crate::session_links::SessionLinksService;
use crate::session_links::broker::{ChildLaunch, HostFuture, LinksHost, SessionInfo};
use crate::session_links::model::{BranchOrigin, ErrorCode as HostError, LinkKind, refusal};
use crate::state::HostState;
use crate::workspace_api::{SessionLinksHooks, TurnState, linked_chat_history};
use chrono::{DateTime, Utc};
use engine::{TailHost, Tails};
use model::{CHANGED_EVENT, Command, CommandResult, ErrorCode, ProjectDocument, TailError, valid};
use piui_runtime::git::swarm as git_swarm;
use piui_runtime::git::{self, GitRunner};
use piui_runtime::workspace_runtime::{BlockKind, HarnessKind, PromptMode};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use store::Folder;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::watch;

const CHECK_TIMEOUT: Duration = Duration::from_secs(30 * 60);

#[derive(Clone)]
pub(crate) struct TailService {
    tails: Tails,
    projects: Arc<Mutex<Folder<ProjectDocument>>>,
}

impl TailService {
    pub(crate) fn open(
        app: &AppHandle,
        app_data_dir: &Path,
        links: Arc<dyn LinksHost>,
        service: SessionLinksService,
    ) -> std::io::Result<Self> {
        let root = app_data_dir.join("chat-tails-v1");
        let host = Arc::new(Host {
            app: app.clone(),
            links,
            service,
            scratch: root.join("scratch"),
        });
        let tails = Tails::new(host, Folder::open(root.join("chats"))?);
        let events = app.clone();
        tails.set_notifier(Arc::new(move |changed| {
            let _ = events.emit(CHANGED_EVENT, changed);
        }));
        Ok(Self {
            tails,
            projects: Arc::new(Mutex::new(Folder::open(root.join("projects"))?)),
        })
    }

    /// The linked-chat hooks, which also hear every message of the person.
    pub(crate) fn hooks(&self, links: Arc<dyn SessionLinksHooks>) -> Arc<dyn SessionLinksHooks> {
        Arc::new(Hooks {
            links,
            tails: self.tails.clone(),
        })
    }

    pub(crate) fn resume(&self) {
        let tails = self.tails.clone();
        tauri::async_runtime::spawn(async move { tails.recover() });
    }

    fn project(
        &self,
        workspace_id: &str,
        change: Option<&dyn Fn(&mut ProjectDocument)>,
    ) -> Result<ProjectDocument, ErrorCode> {
        let folder = self.projects.lock().unwrap_or_else(PoisonError::into_inner);
        let mut project = folder.load(workspace_id).unwrap_or_default();
        project.workspace_id = workspace_id.to_owned();
        if let Some(change) = change {
            change(&mut project);
            folder
                .save(workspace_id, &project)
                .map_err(|_| ErrorCode::Io)?;
        }
        Ok(project)
    }
}

struct Hooks {
    links: Arc<dyn SessionLinksHooks>,
    tails: Tails,
}

impl SessionLinksHooks for Hooks {
    fn enabled(&self) -> bool {
        self.links.enabled()
    }
    fn handle(&self, caller: String, operation: Map<String, Value>) -> HostFuture<Value> {
        // A reviewer reads a change nobody vouches for: it gets no way to
        // write to the chats of others.
        if self.tails.reviewer_of(&caller).is_some() {
            return Box::pin(async { refusal(HostError::NotAllowed) });
        }
        self.links.handle(caller, operation)
    }
    fn person_message(&self, session_id: String) -> HostFuture<()> {
        let links = self.links.person_message(session_id.clone());
        let tails = self.tails.clone();
        Box::pin(async move {
            links.await;
            tails.person_message(&session_id).await;
        })
    }
    fn session_deleted(&self, session_id: String) -> HostFuture<()> {
        let links = self.links.session_deleted(session_id.clone());
        let tails = self.tails.clone();
        Box::pin(async move {
            links.await;
            tails.session_deleted(&session_id).await;
        })
    }
    fn record_branch(&self, child: &str, origin: BranchOrigin) -> bool {
        self.links.record_branch(child, origin)
    }
    fn forget_branch(&self, child: &str) {
        self.links.forget_branch(child);
    }
    fn branch_origin(&self, child: &str) -> Option<BranchOrigin> {
        self.links.branch_origin(child)
    }
    fn adopt_branch(&self, parent: String, child: String) -> HostFuture<()> {
        self.links.adopt_branch(parent, child)
    }
}

struct Host {
    app: AppHandle,
    links: Arc<dyn LinksHost>,
    service: SessionLinksService,
    scratch: PathBuf,
}

/// The folder a trusted chat works in.
fn folder(app: &AppHandle, session_id: &str) -> Option<PathBuf> {
    let host = app.state::<HostState>();
    if host.safe_mode {
        return None;
    }
    let (_, workspace_id) = host.workspace.session_title(session_id)?;
    let project = verified_project_directory(&host, &workspace_id, true).ok()?;
    host.workspace
        .session_cwd(session_id, project.canonical_path())
}

/// The repository of the chat's folder.
async fn repository(app: &AppHandle, session_id: &str) -> Option<(GitRunner, PathBuf)> {
    let folder = folder(app, session_id)?;
    let runner = app.state::<HostState>().workspace.tools().git().ok()?;
    let top = git::locate(&runner, &folder).await.ok()?.top;
    Some((runner, top))
}

impl LinksHost for Host {
    fn session(&self, session_id: &str) -> Result<SessionInfo, HostError> {
        self.links.session(session_id)
    }
    fn available(&self, harness: HarnessKind) -> bool {
        self.links.available(harness)
    }
    fn launch(&self, launch: ChildLaunch) -> HostFuture<Result<(), HostError>> {
        self.links.launch(launch)
    }
    fn ensure_live(&self, session_id: String) -> HostFuture<Result<(), HostError>> {
        self.links.ensure_live(session_id)
    }
    fn turns(&self, session_id: &str) -> Result<watch::Receiver<TurnState>, HostError> {
        self.links.turns(session_id)
    }
    fn send(
        &self,
        session_id: String,
        text: String,
        mode: PromptMode,
    ) -> HostFuture<Result<(), HostError>> {
        self.links.send(session_id, text, mode)
    }
    fn interrupt(&self, session_id: String) -> HostFuture<Result<(), HostError>> {
        self.links.interrupt(session_id)
    }
    fn close(&self, session_id: String) -> HostFuture<()> {
        self.links.close(session_id)
    }
    fn last_answer(
        &self,
        session_id: String,
    ) -> HostFuture<Result<Option<(String, String)>, HostError>> {
        self.links.last_answer(session_id)
    }
    fn answer(
        &self,
        session_id: String,
        block_id: String,
    ) -> HostFuture<Result<Option<String>, HostError>> {
        self.links.answer(session_id, block_id)
    }
}

impl TailHost for Host {
    fn queued(&self, session_id: &str) -> bool {
        self.app
            .state::<HostState>()
            .workspace
            .queue_pending(session_id)
    }
    fn limit(&self, session_id: &str) -> Option<DateTime<Utc>> {
        let limit = self
            .app
            .state::<HostState>()
            .workspace
            .usage_limit(session_id)?;
        crate::limit_wait::worth_waiting(&limit, Utc::now())
    }
    fn task(&self, session_id: String) -> HostFuture<Option<String>> {
        let app = self.app.clone();
        Box::pin(async move {
            let host = app.state::<HostState>();
            let blocks = linked_chat_history(host.inner(), &session_id).await.ok()?;
            let said = blocks
                .into_iter()
                .filter(|block| block.kind == BlockKind::User)
                .filter_map(|block| block.text);
            words::task(said.collect())
        })
    }
    fn adopt(&self, parent: String, child: String) -> HostFuture<()> {
        let service = self.service.clone();
        Box::pin(async move {
            let _ = service.adopt_child(&parent, &child, LinkKind::Agent).await;
        })
    }
    fn snapshot(&self, session_id: String) -> HostFuture<Result<Option<String>, ()>> {
        let (app, scratch) = (self.app.clone(), self.scratch.clone());
        Box::pin(async move {
            let Some((runner, top)) = repository(&app, &session_id).await else {
                return Ok(None);
            };
            let scratch = scratch.join(uuid::Uuid::new_v4().to_string());
            std::fs::create_dir_all(&scratch).map_err(|_| ())?;
            let result = git_swarm::snapshot(&runner, &top, &scratch).await;
            let _ = std::fs::remove_dir_all(&scratch);
            match result {
                Ok(commit) => Ok(Some(commit)),
                Err(git::GitError::NoCommits) => Ok(None),
                Err(_) => Err(()),
            }
        })
    }
    fn head(&self, session_id: String) -> HostFuture<Option<String>> {
        let app = self.app.clone();
        Box::pin(async move {
            let (runner, top) = repository(&app, &session_id).await?;
            git::head_commit(&runner, &top).await.ok()
        })
    }
    fn work_base(&self, session_id: String) -> HostFuture<Option<String>> {
        let app = self.app.clone();
        Box::pin(async move {
            let (runner, top) = repository(&app, &session_id).await?;
            git_swarm::work_base(&runner, &top).await.ok()
        })
    }
    fn changes(
        &self,
        session_id: String,
        from: String,
        to: String,
    ) -> HostFuture<Result<(u32, String), ()>> {
        let app = self.app.clone();
        Box::pin(async move {
            let (runner, top) = repository(&app, &session_id).await.ok_or(())?;
            let files = git_swarm::changed_files(&runner, &top, &from, &to)
                .await
                .map_err(|_| ())?;
            let patch = git_swarm::readable_patch(&runner, &top, &from, &to)
                .await
                .map_err(|_| ())?;
            Ok((files, String::from_utf8_lossy(&patch).into_owned()))
        })
    }
    fn check(&self, session_id: String, command: String) -> HostFuture<Result<Option<String>, ()>> {
        let app = self.app.clone();
        Box::pin(async move {
            let folder = folder(&app, &session_id).ok_or(())?;
            let folder = piui_runtime::script_runner::process_directory(&folder);
            git_swarm::check(&folder, &command, CHECK_TIMEOUT)
                .await
                .map_err(|_| ())
        })
    }
}

#[tauri::command]
pub(crate) async fn chat_tail_command_v1(
    state: State<'_, HostState>,
    service: State<'_, TailService>,
    command: Command,
) -> Result<CommandResult, TailError> {
    let reads = matches!(
        command,
        Command::Get { .. } | Command::List {} | Command::Project { .. }
    );
    if state.safe_mode && !reads {
        return Err(ErrorCode::ReadOnly.into());
    }
    let tails = &service.tails;
    let shown = |session_id: String, tail| Ok(CommandResult::Tail { session_id, tail });
    match command {
        Command::Get { session_id } => {
            let tail = tails.get(&session_id);
            shown(session_id, tail)
        }
        Command::List {} => Ok(CommandResult::Tails {
            tails: tails.list(),
        }),
        Command::Start {
            session_id,
            steps,
            when,
        } => {
            let (_, workspace_id) = state
                .workspace
                .session_title(&session_id)
                .ok_or(ErrorCode::UnknownSession)?;
            // The command runs in the project's folder: only a trusted one.
            verified_project_directory(&state, &workspace_id, true)
                .map_err(|_| ErrorCode::NotAllowed)?;
            let habit = service.project(&workspace_id, None)?.always.as_ref() == Some(&steps);
            let tail = tails.start(&session_id, steps.clone(), when, habit).await?;
            // Only what the project remembers; the tail itself has started.
            let _ = service.project(&workspace_id, Some(&|project| project.use_steps(&steps)));
            shown(session_id, Some(tail))
        }
        Command::Pause { session_id } => {
            let tail = tails.pause(&session_id).await?;
            shown(session_id, Some(tail))
        }
        Command::Resume { session_id } => {
            let tail = tails.resume(&session_id, false).await?;
            shown(session_id, Some(tail))
        }
        Command::Approve { session_id } => {
            let tail = tails.resume(&session_id, true).await?;
            shown(session_id, Some(tail))
        }
        Command::Stop { session_id } => {
            let tail = tails.stop(&session_id).await?;
            shown(session_id, Some(tail))
        }
        Command::Dismiss { session_id } => {
            tails.dismiss(&session_id)?;
            shown(session_id, None)
        }
        Command::Project { workspace_id } => remembered(&state, &service, &workspace_id, None),
        Command::Always {
            workspace_id,
            steps,
        } => {
            if steps.as_deref().is_some_and(|steps| !valid(steps)) {
                return Err(ErrorCode::Invalid.into());
            }
            remembered(
                &state,
                &service,
                &workspace_id,
                Some(&|project| project.always.clone_from(&steps)),
            )
        }
        Command::Mute {
            workspace_id,
            steps,
        } => remembered(
            &state,
            &service,
            &workspace_id,
            Some(&|project| {
                if !project.muted.contains(&steps) {
                    project.muted.push(steps.clone());
                }
            }),
        ),
    }
}

fn remembered(
    state: &HostState,
    service: &TailService,
    workspace_id: &str,
    change: Option<&dyn Fn(&mut ProjectDocument)>,
) -> Result<CommandResult, TailError> {
    let folder = verified_project_directory(state, workspace_id, false)
        .map_err(|_| ErrorCode::Unavailable)?;
    let project = service.project(workspace_id, change)?;
    let found = checks::found(folder.canonical_path());
    Ok(CommandResult::Project {
        project: project.view(workspace_id, found),
    })
}
