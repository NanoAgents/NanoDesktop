//! One attempt: a native session from its start to its end.

use super::copies;
use crate::api::verified_project_directory;
use crate::state::HostState;
use crate::workspace_api::swarm_sessions::{Heard, SwarmStart};
use crate::workspace_api::{
    SendFailure, TurnState, WorkspaceError, WorkspaceEventPublisher, persisted_history_blocks,
};
use piui_runtime::workspace_runtime::{
    BlockKind, HarnessKind, NativeBlock, PermissionMode, PromptMode, SessionStatus, TurnOutcome,
    WorkspaceModel,
};
use piui_swarm::host::{Launch, Outcome, Signals};
use piui_swarm::model::{Access, Activity, ActivityKind, Agent, ServiceTier};
use piui_swarm::prompt;
use std::collections::HashSet;
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, sleep_until, timeout};

/// An agent that reports nothing for this long is taken for hung.
const SILENCE: Duration = Duration::from_secs(30 * 60);
const INTERRUPT: Duration = Duration::from_secs(5);

/// The preset a harness enforces for `access`. A harness that cannot limit
/// itself runs only when the person allowed everything.
pub(super) fn permission(
    harness: HarnessKind,
    access: Access,
    ceiling: Access,
) -> Option<PermissionMode> {
    match (harness, access) {
        (
            HarnessKind::ClaudeCode | HarnessKind::Codex | HarnessKind::Nano | HarnessKind::Pi,
            Access::Read,
        ) => Some(PermissionMode::ReadOnly),
        (HarnessKind::ClaudeCode | HarnessKind::Codex, Access::Write) => {
            Some(PermissionMode::WorkspaceWrite)
        }
        (
            HarnessKind::ClaudeCode | HarnessKind::Codex | HarnessKind::Nano | HarnessKind::Pi,
            Access::Full,
        ) => Some(PermissionMode::FullAccess),
        (HarnessKind::Hermes | HarnessKind::PrimeAgent | HarnessKind::Acp(_), _) => {
            (ceiling == Access::Full).then_some(PermissionMode::Native)
        }
        _ => None,
    }
}

/// What a failed turn means for the row, read from the fixed sentences of
/// the harness bridges.
pub(super) fn classify(message: &str, limit: Option<&str>) -> Outcome {
    // Worth waiting for: the provider will answer the same request later.
    const LATER: [&str; 16] = [
        "usage limit",
        "usage is exhausted",
        "extra usage",
        "credits are used up",
        "no credits or quota",
        "too many requests",
        "temporarily unavailable",
        "provider is unavailable",
        "could not reach the model provider",
        "cannot be reached",
        "provider request timed out",
        "provider refused the connection",
        "address could not be resolved",
        "connection to the pi provider",
        // The process many agents share went down: none of them is at fault.
        "shared codex runtime stopped",
        "codex app server stopped",
    ];
    const SIGN_IN: [&str; 3] = ["authentic", "sign in to", "not signed in"];
    const NEVER: [&str; 3] = [
        "model is unavailable",
        "not available on your plan",
        "tier is unavailable",
    ];
    let text = message.to_lowercase();
    let says = |phrases: &[&str]| phrases.iter().any(|phrase| text.contains(phrase));
    if limit.is_some() || says(&LATER) {
        Outcome::Limited(limit.and_then(resets_in))
    } else if says(&SIGN_IN) {
        Outcome::SignIn
    } else if says(&NEVER) {
        Outcome::Unavailable(message.to_owned())
    } else {
        Outcome::Failed(message.to_owned())
    }
}

/// `… It resets at 2026-12-24T15:00:00.000Z.`
fn resets_in(text: &str) -> Option<Duration> {
    (crate::limit_wait::resets_at(text)? - chrono::Utc::now())
        .to_std()
        .ok()
}

fn start_failure(error: &WorkspaceError) -> Outcome {
    if error.is_sign_in_required() || error.code == "ACP_SIGN_IN_REQUIRED" {
        Outcome::SignIn
    } else {
        Outcome::Unavailable(error.message.to_owned())
    }
}

fn model(agent: &Agent) -> Option<WorkspaceModel> {
    agent.model.as_ref().map(|model| WorkspaceModel {
        id: model.id.clone(),
        provider: model.provider.clone(),
        name: model.name.clone(),
        thinking_levels: model.thinking_levels.clone(),
    })
}

fn title(text: &str) -> String {
    let title: String = text.chars().filter(|c| !c.is_control()).take(80).collect();
    match title.trim() {
        "" => "Swarm agent".into(),
        title => title.into(),
    }
}

fn answer(blocks: Vec<NativeBlock>) -> Option<NativeBlock> {
    blocks.into_iter().rev().find(|block| {
        block.kind == BlockKind::Assistant
            && block
                .text
                .as_ref()
                .is_some_and(|text| !text.trim().is_empty())
    })
}

/// Resolves when the attempt must end, also when nobody waits for it.
async fn stopped(stop: &mut watch::Receiver<bool>) {
    let _ = stop.wait_for(|stop| *stop).await;
}

/// Runs an attempt; its process has ended when this returns.
pub(super) async fn run(
    host: &HostState,
    publish: &WorkspaceEventPublisher,
    launch: Launch,
    signals: Signals,
) -> Outcome {
    let session_id = launch.session_id.clone();
    let outcome = attempt(host, publish, launch, signals).await;
    host.workspace.swarm_close(&session_id, publish).await;
    if host.is_shutting_down() {
        // The application ends this agent, not the agent itself: the next
        // start finds the attempt open and repeats it.
        std::future::pending::<()>().await;
    }
    outcome
}

async fn attempt(
    host: &HostState,
    publish: &WorkspaceEventPublisher,
    launch: Launch,
    signals: Signals,
) -> Outcome {
    let Signals {
        mut stop,
        answered,
        activity,
    } = signals;
    if host.safe_mode {
        return Outcome::Unavailable("Safe mode is on.".into());
    }
    let Some(harness) = HarnessKind::parse(&launch.agent.harness) else {
        return Outcome::Unavailable("This agent is not known here.".into());
    };
    let Some(permission_mode) = permission(harness, launch.access, launch.ceiling) else {
        return Outcome::Unavailable("This agent needs full access.".into());
    };
    let mut prompt = launch.prompt;
    if let (Some(from), Some(to)) = (&launch.diff_from, &launch.copy) {
        match copies::diff(host, &launch.run, from, to).await {
            Ok(diff) => prompt = prompt::with_diff(&prompt, &diff),
            Err(_) => return Outcome::Failed("Git could not read the changes.".into()),
        }
    }
    let folder = match &launch.copy {
        Some(commit) => match copies::add(host, &launch.run, &launch.attempt_id, commit).await {
            Ok(folder) => Some(folder),
            Err(message) => return Outcome::Unavailable(message.into()),
        },
        None => None,
    };
    let authorize = |workspace_id: &str| {
        verified_project_directory(host, workspace_id, true).map_err(WorkspaceError::from)
    };
    let mut hears = {
        let start = host.workspace.swarm_start(
            &host.live_runtime_operation_gate,
            &authorize,
            SwarmStart {
                session_id: launch.session_id.clone(),
                workspace_id: launch.run.workspace_id.clone(),
                run_id: launch.run.id.clone(),
                title: title(&launch.title),
                harness,
                model: model(&launch.agent),
                thinking_level: launch.agent.thinking_level.clone(),
                service_tier: launch
                    .agent
                    .service_tier
                    .map(|ServiceTier::Fast| "fast".to_owned()),
                permission_mode,
                folder,
            },
            publish.clone(),
        );
        tokio::pin!(start);
        tokio::select! {
            biased;
            () = stopped(&mut stop) => {
                // Closing withdraws the start, which has to be polled to end.
                let close = host.workspace.close_session(&launch.session_id);
                let _ = tokio::join!(start, close);
                return Outcome::Stopped;
            }
            started = &mut start => match started {
                Ok(hears) => hears,
                Err(error) => return start_failure(&error),
            },
        }
    };
    let turn = Turn {
        host,
        session_id: &launch.session_id,
        // Only a harness that asks by itself, and only with full access.
        approve: launch.ceiling == Access::Full
            && matches!(
                permission_mode,
                PermissionMode::Native | PermissionMode::FullAccess
            ),
    };
    let said = Said {
        answered: Some(answered),
        activity: Some(activity),
        ..Said::default()
    };
    turn.finish(prompt, &mut hears, stop, said).await
}

struct Turn<'a> {
    host: &'a HostState,
    session_id: &'a str,
    approve: bool,
}

impl Turn<'_> {
    async fn finish(
        &self,
        prompt: String,
        hears: &mut mpsc::UnboundedReceiver<Heard>,
        mut stop: watch::Receiver<bool>,
        mut heard: Said,
    ) -> Outcome {
        let workspace = &self.host.workspace;
        let Ok(Some(mut turns)) = workspace.subscribe_turns(self.session_id) else {
            return Outcome::Unavailable("The agent closed before it started.".into());
        };
        let before = turns.borrow().generation;
        {
            let send = workspace.send_outcome(self.session_id, prompt, PromptMode::Prompt);
            tokio::pin!(send);
            // Approvals and errors may arrive before the prompt is confirmed.
            loop {
                tokio::select! {
                    sent = &mut send => match sent {
                        Ok(()) => break,
                        Err(SendFailure::Refused(error)) => {
                            self.drain(hears, &mut heard).await;
                            return match heard.classify() {
                                Outcome::Failed(_) => start_failure(&error),
                                other => other,
                            };
                        }
                        Err(SendFailure::AcceptanceUnknown) => {
                            self.drain(hears, &mut heard).await;
                            return match heard.classify() {
                                Outcome::Failed(_) => Outcome::Unknown,
                                other => other,
                            };
                        }
                    },
                    Some(event) = hears.recv() => self.hear(event, &mut heard).await,
                }
            }
        }
        let mut last = Instant::now();
        let ended = loop {
            let turn = *turns.borrow_and_update();
            if turn.generation > before {
                break turn;
            }
            if matches!(turn.status, SessionStatus::Closed | SessionStatus::Failed) {
                self.drain(hears, &mut heard).await;
                return match heard.classify() {
                    Outcome::Failed(_) => Outcome::Unknown,
                    other => other,
                };
            }
            tokio::select! {
                biased;
                () = stopped(&mut stop) => {
                    let _ = timeout(INTERRUPT, workspace.interrupt(self.session_id)).await;
                    return Outcome::Stopped;
                }
                Some(event) = hears.recv() => {
                    last = Instant::now();
                    self.hear(event, &mut heard).await;
                }
                changed = turns.changed() => {
                    if changed.is_err() {
                        return Outcome::Unknown;
                    }
                }
                () = sleep_until(last + SILENCE) => return Outcome::Unknown,
            }
        };
        self.outcome(ended, hears, &mut heard).await
    }

    async fn outcome(
        &self,
        ended: TurnState,
        hears: &mut mpsc::UnboundedReceiver<Heard>,
        heard: &mut Said,
    ) -> Outcome {
        // The snapshot is a round trip to the harness: whatever it reported
        // about the turn has arrived by then.
        let snapshot = self.host.workspace.snapshot(self.session_id).await;
        self.drain(hears, heard).await;
        match ended.outcome {
            Some(TurnOutcome::Interrupted) => Outcome::Failed("The turn was stopped.".into()),
            Some(TurnOutcome::Failed) => heard.classify(),
            Some(TurnOutcome::Succeeded) | None => {
                let Some(block) = snapshot.ok().and_then(|snapshot| answer(snapshot.blocks)) else {
                    return heard.classify();
                };
                let text = block.text.unwrap_or_default();
                if block.truncated != Some(true) {
                    return Outcome::Answer(text);
                }
                // The view shortens a long answer; the history has all of it.
                let whole = persisted_history_blocks(self.host, self.session_id)
                    .await
                    .ok()
                    .and_then(answer)
                    .and_then(|block| block.text);
                Outcome::Answer(whole.unwrap_or(text))
            }
        }
    }

    async fn hear(&self, event: Heard, heard: &mut Said) {
        match event {
            Heard::Answering(block) => {
                if let Some(answered) = heard.answered.take() {
                    answered();
                }
                let kind = if heard.thoughts.contains(&block) {
                    ActivityKind::Thinking
                } else {
                    ActivityKind::Writing
                };
                heard.does(plain(kind));
            }
            Heard::Thinking(block) => {
                heard.thoughts.insert(block);
                heard.does(plain(ActivityKind::Thinking));
            }
            Heard::Tool(activity) => heard.does(activity),
            Heard::Error(message) => heard.error = Some(message),
            Heard::Limit(message) => heard.limit = Some(message),
            Heard::Approval(approval) => {
                self.host
                    .workspace
                    .swarm_answer(&approval, self.approve)
                    .await;
            }
            Heard::Other => {}
        }
    }

    async fn drain(&self, hears: &mut mpsc::UnboundedReceiver<Heard>, heard: &mut Said) {
        while let Ok(event) = hears.try_recv() {
            self.hear(event, heard).await;
        }
    }
}

fn plain(kind: ActivityKind) -> Activity {
    Activity {
        kind,
        tool_name: None,
        label: None,
        title: None,
    }
}

#[derive(Default)]
struct Said {
    answered: Option<Box<dyn FnOnce() + Send>>,
    activity: Option<Box<dyn Fn(Activity) + Send + Sync>>,
    /// The last activity reported, so a stream of text reports it once.
    doing: Option<Activity>,
    thoughts: HashSet<String>,
    error: Option<String>,
    limit: Option<String>,
}

impl Said {
    fn does(&mut self, activity: Activity) {
        if self.doing.as_ref() == Some(&activity) {
            return;
        }
        if let Some(report) = &self.activity {
            report(activity.clone());
        }
        self.doing = Some(activity);
    }

    fn classify(&self) -> Outcome {
        let message = self.error.as_deref().or(self.limit.as_deref());
        classify(
            message.unwrap_or("The agent gave no answer."),
            self.limit.as_deref(),
        )
    }
}
