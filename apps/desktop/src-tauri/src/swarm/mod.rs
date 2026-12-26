//! Agent Swarm (ADR-104, docs/AGENT_SWARM_PLAN_RU.md): the desktop side of
//! `piui-swarm`. Agents are ordinary native sessions; this module starts
//! them, keeps their copies of the project and answers the interface.

mod copies;
mod launch;
#[cfg(test)]
mod tests;

use crate::state::HostState;
use crate::workspace_api::{WorkspaceEventPublisher, event_publisher};
use piui_runtime::fusion::logic::codex_sandbox_configured;
use piui_runtime::workspace_runtime::{HarnessAvailability, HarnessKind, probe_native_harnesses};
use piui_swarm::host::{
    Base, Collected, HostFuture, Launch, Merge, MergeJob, Outcome, RunRef, Signals, SwarmHost,
};
use piui_swarm::model::{
    Access, ActivityItem, Agent, Command, Level, Problem, ProblemCode, Recipe, Reply,
    SWARM_ACTIVITY_EVENT_V2, SWARM_CHANGED_EVENT_V2, SWARM_PROTOCOL,
};
use piui_swarm::{Journal, SwarmError, SwarmErrorCode, SwarmService};
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

const JOURNAL_FILE: &str = "swarm-v1.sqlite";
const MEGABYTE: u64 = 1024 * 1024;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SwarmChangedEventV2 {
    protocol: u8,
    run_id: String,
    workspace_id: String,
    revision: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SwarmActivityEventV2 {
    protocol: u8,
    run_id: String,
    workspace_id: String,
    items: Vec<ActivityItem>,
}

pub(crate) fn open(app: &AppHandle, app_data_dir: &Path) -> Result<SwarmService, SwarmError> {
    let journal = Journal::open(&app_data_dir.join(JOURNAL_FILE))?;
    let service = SwarmService::open(Arc::new(DesktopSwarm(app.clone())), journal)?;
    let events = app.clone();
    service.set_notifier(Arc::new(
        move |run_id: &str, workspace_id: &str, revision: u64| {
            let _ = events.emit(
                SWARM_CHANGED_EVENT_V2,
                SwarmChangedEventV2 {
                    protocol: SWARM_PROTOCOL,
                    run_id: run_id.to_owned(),
                    workspace_id: workspace_id.to_owned(),
                    revision,
                },
            );
        },
    ));
    let events = app.clone();
    service.set_activity_notifier(Arc::new(
        move |run_id: &str, workspace_id: &str, items: Vec<ActivityItem>| {
            let _ = events.emit(
                SWARM_ACTIVITY_EVENT_V2,
                SwarmActivityEventV2 {
                    protocol: SWARM_PROTOCOL,
                    run_id: run_id.to_owned(),
                    workspace_id: workspace_id.to_owned(),
                    items,
                },
            );
        },
    ));
    Ok(service)
}

#[tauri::command]
pub(crate) async fn swarm_command_v2(
    state: State<'_, HostState>,
    swarm: State<'_, SwarmService>,
    command: Command,
) -> Result<Reply, SwarmError> {
    if state.safe_mode && !command.reads_only() {
        return Err(SwarmError::new(SwarmErrorCode::SafeMode));
    }
    swarm.handle(command).await
}

/// Where the adapter finds the application: the Tauri handle, or a test.
trait Desktop: Clone + Send + Sync + 'static {
    fn host(&self) -> &HostState;
    fn publisher(&self) -> WorkspaceEventPublisher;
}

impl Desktop for AppHandle {
    fn host(&self) -> &HostState {
        self.state::<HostState>().inner()
    }

    fn publisher(&self) -> WorkspaceEventPublisher {
        event_publisher(self.clone())
    }
}

struct DesktopSwarm<D>(D);

/// Runs `$work` with the host state of `$self`, off the caller's borrow.
macro_rules! with_host {
    ($self:ident, |$host:ident| $work:expr) => {{
        let desktop = $self.0.clone();
        Box::pin(async move {
            let $host: &HostState = desktop.host();
            $work
        })
    }};
}

impl<D: Desktop> SwarmHost for DesktopSwarm<D> {
    fn problems(
        &self,
        workspace_id: String,
        recipe: Recipe,
    ) -> HostFuture<Result<Vec<Problem>, SwarmError>> {
        with_host!(self, |host| {
            let folder = copies::project(host, &workspace_id)?;
            let ready = ready_harnesses(host).await;
            let mut found = problems(&recipe, &ready, codex_sandbox_configured());
            if recipe.access != Access::Read && copies::git_is_old(host, &folder).await {
                found.push(Problem::whole(ProblemCode::GitOutdated));
            }
            Ok(found)
        })
    }

    fn open(&self, run: RunRef, access: Access) -> HostFuture<Result<Base, SwarmError>> {
        with_host!(self, |host| copies::open(host, &run, access).await)
    }

    fn run(&self, launch: Launch, signals: Signals) -> HostFuture<Outcome> {
        let publish = self.0.publisher();
        with_host!(self, |host| launch::run(host, &publish, launch, signals)
            .await)
    }

    fn collect(
        &self,
        run: RunRef,
        attempt_id: String,
        base: String,
        title: String,
    ) -> HostFuture<Result<Collected, SwarmError>> {
        with_host!(self, |host| copies::collect(
            host,
            &run,
            &attempt_id,
            &base,
            &title
        )
        .await)
    }

    fn merge(&self, run: RunRef, job: MergeJob) -> HostFuture<Result<Merge, SwarmError>> {
        with_host!(self, |host| copies::merge(host, &run, job).await)
    }

    fn advance(&self, run: RunRef, old: String, new: String) -> HostFuture<Result<(), SwarmError>> {
        with_host!(self, |host| copies::advance(host, &run, &old, &new).await)
    }

    fn tip(&self, run: RunRef) -> HostFuture<Result<String, SwarmError>> {
        with_host!(self, |host| copies::tip(host, &run).await)
    }

    fn release(&self, run: RunRef, attempt_id: String) -> HostFuture<()> {
        with_host!(self, |host| copies::release(host, &run, &attempt_id).await)
    }

    fn apply(&self, run: RunRef, base: String, tip: String) -> HostFuture<Result<(), SwarmError>> {
        with_host!(self, |host| copies::apply(host, &run, &base, &tip).await)
    }

    fn forget(
        &self,
        run: RunRef,
        session_ids: Vec<String>,
        discard: Option<String>,
    ) -> HostFuture<()> {
        with_host!(self, |host| {
            copies::forget(host, &run, discard.as_deref()).await;
            if host.workspace.swarm_forget(&session_ids).is_err() {
                eprintln!("event=swarm_sessions_not_forgotten");
            }
        })
    }

    fn queue(&self) -> Option<String> {
        copies::queue(self.0.host())
    }

    fn free_memory(&self) -> Option<u64> {
        piui_platform::available_memory().map(|bytes| bytes / MEGABYTE)
    }

    /// Measured resident memory of one more idle-to-busy agent
    /// (docs/AGENT_SWARM_PLAN_RU.md); Codex agents share one process.
    fn weight(&self, agent: &Agent) -> u64 {
        match HarnessKind::parse(&agent.harness) {
            Some(HarnessKind::Codex) => 10,
            Some(HarnessKind::Pi | HarnessKind::Nano) => 160,
            Some(HarnessKind::ClaudeCode) => 190,
            Some(HarnessKind::Hermes | HarnessKind::PrimeAgent) => 250,
            Some(HarnessKind::Acp(_)) | None => 400,
        }
    }
}

async fn ready_harnesses(host: &HostState) -> HashSet<String> {
    let native = tokio::task::spawn_blocking(probe_native_harnesses)
        .await
        .unwrap_or_default();
    let ready = |status| !matches!(status, HarnessAvailability::Unavailable);
    native
        .into_iter()
        .filter(|harness| ready(harness.status))
        .map(|harness| harness.kind.to_string())
        .chain(host.workspace.swarm_acp_agents())
        .collect()
}

/// What the recipe asks of harnesses on this computer that they cannot do.
fn problems(recipe: &Recipe, ready: &HashSet<String>, codex_sandbox: bool) -> Vec<Problem> {
    let lead = recipe.lead.iter().map(|agent| (Level::Lead, None, agent));
    let rows = [Level::Work, Level::Strong, Level::Check]
        .into_iter()
        .flat_map(|level| {
            recipe
                .rows(level)
                .iter()
                .map(move |row| (level, Some(row.id.as_str()), &row.agent))
        });
    lead.chain(rows)
        .filter_map(|(level, row, agent)| {
            let access = match level {
                Level::Work | Level::Strong => recipe.access,
                Level::Lead | Level::Check => Access::Read,
            };
            let harness = HarnessKind::parse(&agent.harness);
            let code = match harness {
                Some(harness) if ready.contains(&agent.harness) => {
                    if launch::permission(harness, access, recipe.access).is_none() {
                        ProblemCode::NeedsFullAccess
                    } else if harness == HarnessKind::Codex
                        && access == Access::Write
                        && !codex_sandbox
                    {
                        ProblemCode::CodexSandboxUnverified
                    } else {
                        return None;
                    }
                }
                _ => ProblemCode::HarnessUnavailable,
            };
            Some(Problem::at(code, level, row))
        })
        .collect()
}
