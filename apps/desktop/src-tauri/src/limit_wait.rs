//! Work a provider's usage limit stopped (ADR-104): when the limit resets,
//! and a pipeline step that continues in the same chat after it.

use crate::orchestration_scheduler::{
    ActiveExecution, authorize_live_workspace, wait_for_terminal_outcome,
};
use crate::state::HostState;
use crate::workspace_api::{PromptMode, SessionStatus, TurnOutcome, TurnState};
use chrono::{DateTime, TimeDelta, Utc};
use piui_runtime::workspace_runtime::{BlockKind, BlockStatus, NativeBlock};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::sync::watch;

/// A longer wait fails the step with its reason instead of holding the run.
const LONGEST_WAIT: TimeDelta = TimeDelta::hours(6);
/// Clocks differ, and a provider opens a window a moment after its time.
const GRACE: TimeDelta = TimeDelta::seconds(if cfg!(test) { 0 } else { 30 });
/// The wall clock is read this often: a timer alone stops while the computer sleeps.
const LOOK: Duration = Duration::from_secs(2);
const CONTINUE: &str = "A usage limit stopped your previous turn and has now reset. Continue the task from where you stopped.";

/// The usage limit a harness bridge reports in its own words.
pub(crate) fn usage_limit(block: &NativeBlock) -> Option<&str> {
    (block.kind == BlockKind::Custom
        && block.label == "Usage limit"
        && block.status == BlockStatus::Failed)
        .then(|| block.text.as_deref().unwrap_or_default())
}

/// `… It resets at 2026-12-24T15:00:00.000Z.`, as the harness bridges say it.
pub(crate) fn resets_at(text: &str) -> Option<DateTime<Utc>> {
    let (_, rest) = text.split_once("resets at ")?;
    let time = rest.split_whitespace().next()?.trim_end_matches('.');
    Some(DateTime::parse_from_rfc3339(time).ok()?.to_utc())
}

/// When stopped work may go on, if that is near enough to wait for.
pub(crate) fn worth_waiting(limit: &str, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    resets_at(limit).filter(|reset| *reset > now && *reset - now <= LONGEST_WAIT)
}

/// How a step's work ended. A turn stopped by a usage limit that resets soon
/// is continued in the same chat, so nothing it already did runs twice.
/// `None`: the step was cancelled and its canceller records the end.
pub(crate) async fn step_outcome(
    host: &HostState,
    workspace_id: &str,
    execution: &ActiveExecution,
    turns: &mut watch::Receiver<TurnState>,
    mut seen: u64,
) -> Option<Result<TurnOutcome, ()>> {
    let cancelled = || execution.cancelling.load(Ordering::Acquire);
    loop {
        let outcome = wait_for_terminal_outcome(turns, seen).await;
        if outcome == Ok(TurnOutcome::Interrupted) && cancelled() {
            return None;
        }
        let reset = match outcome {
            Ok(TurnOutcome::Failed) => execution.handle.limit_wait(),
            _ => None,
        };
        let Some(reset) = reset else {
            return Some(outcome);
        };
        seen = turns.borrow().generation;
        let moved = |turn: &TurnState| turn.generation > seen;
        let running = |turn: &TurnState| turn.status == SessionStatus::Running;
        // The status follows the outcome.
        let _ = turns.wait_for(|turn| moved(turn) || !running(turn)).await;
        execution.waiting.store(true, Ordering::Release);
        while !cancelled() && Utc::now() < reset + GRACE {
            let left = (reset + GRACE - Utc::now()).to_std().unwrap_or_default();
            tokio::select! {
                () = tokio::time::sleep(left.min(LOOK)) => {}
                // Continued by someone else, or its process has ended.
                _ = turns.wait_for(|turn| moved(turn) || turn.status != SessionStatus::Idle) => break,
            }
        }
        let _operation = host.live_runtime_operation_gate.lock().await;
        execution.waiting.store(false, Ordering::Release);
        if cancelled() {
            return None;
        }
        let turn = *turns.borrow();
        if moved(&turn) || running(&turn) {
            continue;
        }
        if turn.status != SessionStatus::Idle
            || turns.has_changed().is_err()
            || authorize_live_workspace(host, workspace_id).is_err()
        {
            return Some(outcome);
        }
        if execution
            .handle
            .send(CONTINUE.into(), PromptMode::Prompt)
            .await
            .is_err()
        {
            return Some(Err(()));
        }
    }
}

#[cfg(test)]
#[path = "limit_wait_tests.rs"]
mod tests;
