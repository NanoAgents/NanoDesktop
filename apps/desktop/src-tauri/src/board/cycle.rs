//! Automation card lifecycle rules.
//!
//! Scheduled/event root cards have a fixed, verifiable shape: `createdBy` is
//! `Host`, the id is `automation-<runId>` (`runId` starts with `schedule-` or
//! `event-`) and a matching `CardLink::Run` names that run. Their automated
//! children are direct children created by a `RunMember` of the same run.
//! Ordinary cards never enter these rules.
//!
//! All helpers run inside the board transaction that changed a card. They
//! only use the existing status/comment primitives, so claims, blockers,
//! undo traces and the transaction's single board generation stay intact.
//! Automatic moves are recorded as non-undoable host activity; summaries are
//! deterministic references to child cards, never model output or copied
//! private card/result text.

use super::model::{
    Board, BoardActor, BoardAgentMode, BoardError, CLAIM_LEASE_SECONDS, Card, CardChange,
    CardClaim, CardDraft, CardLink, CardStatus, RunOutcome,
};
use super::ops::{BoardService, Now, comment_in, create_in, set_status_in, truncate_bytes};

impl BoardService {
    /// Creates the deterministic root card for a board-linked timed/event run
    /// once, before its first step starts. Idempotent across recovery and
    /// retries; a closed root or an invalid board mode fails closed.
    pub(crate) fn ensure_automation_root(
        &self,
        workspace_id: &str,
        run_id: &str,
        schedule_name: &str,
        teammate_id: &str,
        require_pi_tool: bool,
    ) -> Result<Card, BoardError> {
        if !(run_id.starts_with("schedule-") || run_id.starts_with("event-")) {
            return Err(BoardError::Invalid(
                "Only scheduled/event runs can own an automation root.",
            ));
        }
        let root_id = format!("{AUTOMATION_PREFIX}{run_id}");
        let (card, _) = self.transact(workspace_id, |board, now| {
            if !board.enabled {
                return Err(BoardError::Disabled);
            }
            if board.settings.agent_mode != BoardAgentMode::Auto {
                return Err(BoardError::Forbidden(
                    "Board-linked automation requires automatic board mode.",
                ));
            }
            if require_pi_tool && !board.settings.pi_board_tool {
                return Err(BoardError::Forbidden(
                    "Enable the Pi board tool for this project before running its automation.",
                ));
            }
            if let Some(existing) = board.card(&root_id).cloned() {
                if !is_root_run(board, &root_id, run_id)
                    || existing.assignee.as_deref() != Some(teammate_id)
                    || existing.status.is_closed()
                {
                    return Err(BoardError::Forbidden(
                        "This automation root card no longer matches its scheduled run.",
                    ));
                }
                return Ok(existing);
            }
            let created_id = create_in(
                board,
                &BoardActor::Host,
                CardDraft {
                    title: schedule_name.to_owned(),
                    description: Some(
                        "Scheduled automation root. Child cards hold delegated results.".to_owned(),
                    ),
                    priority: None,
                    labels: None,
                    blocked_by: None,
                    parent_id: None,
                },
                Some(CardStatus::InProgress),
                None,
                now,
            )?;
            let created = board.card_mut(&created_id).ok_or(BoardError::Io)?;
            created.id = root_id.clone();
            created.assignee = Some(teammate_id.to_owned());
            created.claim = Some(CardClaim {
                actor: BoardActor::Host,
                run_id: Some(run_id.to_owned()),
                claimed_at: now.text.clone(),
                expires_at: now.plus_seconds(CLAIM_LEASE_SECONDS),
            });
            created.links.push(CardLink::Run {
                run_id: run_id.to_owned(),
                teammate_id: Some(teammate_id.to_owned()),
                since: now.text.clone(),
            });
            board.card(&root_id).cloned().ok_or(BoardError::Io)
        })?;
        Ok(card)
    }
}

const AUTOMATION_PREFIX: &str = "automation-";
const MAX_AUTOMATION_BODY_BYTES: usize = 1024;

/// The automation run id of a scheduled/event root card, when every root
/// invariant holds.
fn automation_run_id(card: &Card) -> Option<&str> {
    if card.created_by != BoardActor::Host {
        return None;
    }
    let run_id = card.id.strip_prefix(AUTOMATION_PREFIX)?;
    if !(run_id.starts_with("schedule-") || run_id.starts_with("event-")) {
        return None;
    }
    let linked = card
        .links
        .iter()
        .any(|link| matches!(link, CardLink::Run { run_id: linked, .. } if linked == run_id));
    linked.then_some(run_id)
}

fn is_auto_child(child: &Card, root: &Card, run_id: &str) -> bool {
    child.id != root.id
        && child.parent_id.as_deref() == Some(root.id.as_str())
        && matches!(
            &child.created_by,
            BoardActor::RunMember { run_id: child_run, .. } if child_run == run_id
        )
}

/// Parent automation root id for an auto child, if `card_id` is one.
fn auto_parent_id(board: &Board, card_id: &str) -> Option<String> {
    let child = board.card(card_id)?;
    let parent_id = child.parent_id.as_deref()?;
    let root = board.card(parent_id)?;
    let run_id = automation_run_id(root)?;
    let BoardActor::RunMember {
        run_id: child_run, ..
    } = &child.created_by
    else {
        return None;
    };
    (child_run == run_id).then(|| root.id.clone())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ChildState {
    number: u64,
    status: CardStatus,
    failure: Option<&'static str>,
}

fn latest_run_outcome(card: &Card) -> Option<RunOutcome> {
    card.activity
        .iter()
        .rev()
        .find_map(|activity| match &activity.change {
            CardChange::RunFinished { outcome, .. } => Some(*outcome),
            _ => None,
        })
}

fn is_ready_status(status: CardStatus) -> bool {
    matches!(status, CardStatus::InReview | CardStatus::Done)
}

fn child_failure_label(card: &Card) -> Option<&'static str> {
    if card.status == CardStatus::Cancelled {
        return Some("cancelled");
    }
    // A ready card has been intentionally finished/reviewed; an older failed
    // attempt does not turn it back into a failure.
    if is_ready_status(card.status) {
        return None;
    }
    match latest_run_outcome(card) {
        Some(RunOutcome::Failed) => Some("failed"),
        Some(RunOutcome::Cancelled) => Some("cancelled"),
        _ => None,
    }
}

fn child_state(child: &Card) -> ChildState {
    ChildState {
        number: child.number,
        status: child.status,
        failure: child_failure_label(child),
    }
}

fn blockers_closed(board: &Board, card: &Card) -> bool {
    card.blocked_by.iter().all(|blocker| {
        board
            .card(blocker)
            .is_none_or(|card| card.status.is_closed())
    })
}

fn root_children_states(board: &Board, root: &Card, run_id: &str) -> Vec<ChildState> {
    let mut states: Vec<ChildState> = board
        .cards
        .iter()
        .filter(|card| is_auto_child(card, root, run_id))
        .map(child_state)
        .collect();
    states.sort_by_key(|state| state.number);
    states
}

fn root_run_succeeded(root: &Card, run_id: &str) -> bool {
    root.activity.iter().rev().any(|activity| {
        matches!(
            &activity.change,
            CardChange::RunFinished {
                run_id: finished,
                outcome: RunOutcome::Succeeded,
            } if finished == run_id
        )
    })
}

fn summary_body(states: &[ChildState]) -> String {
    if states.is_empty() {
        return "Automation summary: no child cards.".to_owned();
    }
    let parts: Vec<String> = states
        .iter()
        .map(|state| format!("#{} {}", state.number, state.status.as_str()))
        .collect();
    truncate_bytes(
        format!(
            "Automation summary: {}. Results stay on each child card.",
            parts.join(", ")
        ),
        MAX_AUTOMATION_BODY_BYTES,
    )
}

fn blocked_body(states: &[ChildState], blockers_closed: bool) -> String {
    let mut pending = Vec::new();
    for state in states {
        match state.failure {
            Some("failed") => {
                pending.push(format!("child card #{} failed", state.number));
            }
            Some("cancelled") => {
                pending.push(format!("child card #{} was cancelled", state.number));
            }
            _ if !is_ready_status(state.status) => {
                pending.push(format!(
                    "child card #{} is {}",
                    state.number,
                    state.status.as_str()
                ));
            }
            _ => {}
        }
    }
    if !blockers_closed {
        pending.push("this card still has open blockers".to_owned());
    }
    if pending.is_empty() {
        pending.push("not all child cards are ready".to_owned());
    }
    truncate_bytes(
        format!("Automation root is blocked: {}.", pending.join("; ")),
        MAX_AUTOMATION_BODY_BYTES,
    )
}

fn set_automation_status(
    board: &mut Board,
    card_id: &str,
    to: CardStatus,
    reason: Option<String>,
    now: &Now,
) -> Result<bool, BoardError> {
    let Some(card) = board.card(card_id) else {
        return Ok(false);
    };
    if card.status == to || card.status.is_closed() {
        return Ok(false);
    }
    let moved = set_status_in(board, card_id, to, reason, &BoardActor::Host, now, false)?;
    Ok(moved.changed)
}

fn add_host_comment_once(
    board: &mut Board,
    card_id: &str,
    body: &str,
    now: &Now,
) -> Result<bool, BoardError> {
    let Some(card) = board.card(card_id) else {
        return Ok(false);
    };
    if card
        .comments
        .last()
        .is_some_and(|comment| comment.actor == BoardActor::Host && comment.body == body)
    {
        return Ok(false);
    }
    match comment_in(
        board,
        card_id,
        &BoardActor::Host,
        body.to_owned(),
        Vec::new(),
        None,
        now,
    ) {
        Ok(()) => Ok(true),
        Err(BoardError::Limit(_)) => Ok(false),
        Err(error) => Err(error),
    }
}

fn block_root(
    board: &mut Board,
    root_id: &str,
    body: String,
    now: &Now,
) -> Result<bool, BoardError> {
    let body = truncate_bytes(body, MAX_AUTOMATION_BODY_BYTES);
    let Some(root) = board.card(root_id) else {
        return Ok(false);
    };
    if root.status.is_closed() {
        return Ok(false);
    }
    let already_blocked = root.status == CardStatus::Blocked;
    let mut changed = false;
    if !already_blocked {
        changed |=
            set_automation_status(board, root_id, CardStatus::Blocked, Some(body.clone()), now)?;
    }
    changed |= add_host_comment_once(board, root_id, &body, now)?;
    Ok(changed)
}

fn block_child_issue(
    board: &mut Board,
    parent_id: &str,
    child: &Card,
    kind: &str,
    now: &Now,
) -> Result<bool, BoardError> {
    let wording = match kind {
        "failed" => "failed",
        "cancelled" => "was cancelled",
        _ => "needs attention",
    };
    let body = format!(
        "Automation blocked: child card #{} {}. See card #{} for details.",
        child.number, wording, child.number
    );
    block_root(board, parent_id, body, now)
}

fn reconcile_root(board: &mut Board, root_id: &str, now: &Now) -> Result<bool, BoardError> {
    let Some(root) = board.card(root_id).cloned() else {
        return Ok(false);
    };
    let Some(run_id) = automation_run_id(&root).map(str::to_owned) else {
        return Ok(false);
    };
    if root.status.is_closed() || !root_run_succeeded(&root, &run_id) {
        return Ok(false);
    }
    let states = root_children_states(board, &root, &run_id);
    let has_failure = states.iter().any(|state| state.failure.is_some());
    let all_ready = states.iter().all(|state| is_ready_status(state.status));
    let blockers_ok = blockers_closed(board, &root);
    if has_failure {
        return block_root(board, root_id, blocked_body(&states, blockers_ok), now);
    }
    if all_ready && blockers_ok {
        let mut changed = false;
        if root.status != CardStatus::InReview {
            changed |= set_automation_status(
                board,
                root_id,
                CardStatus::InReview,
                Some("All automation child cards are ready.".to_owned()),
                now,
            )?;
        }
        let has_summary = board.card(root_id).is_some_and(|card| {
            card.comments.iter().any(|comment| {
                comment.actor == BoardActor::Host && comment.body.starts_with("Automation summary:")
            })
        });
        if !has_summary {
            changed |= add_host_comment_once(board, root_id, &summary_body(&states), now)?;
        }
        return Ok(changed);
    }
    if root.status == CardStatus::Blocked {
        return Ok(false);
    }
    block_root(board, root_id, blocked_body(&states, blockers_ok), now)
}

/// Whether `run_id` is the linked run of an automation root card.
pub(crate) fn is_root_run(board: &Board, card_id: &str, run_id: &str) -> bool {
    board
        .card(card_id)
        .and_then(automation_run_id)
        .is_some_and(|root_run| root_run == run_id)
}

/// Whether `card_id` is an automated child of an automation root.
pub(crate) fn has_auto_parent(board: &Board, card_id: &str) -> bool {
    auto_parent_id(board, card_id).is_some()
}

/// Applies automation rules when a run ends on its card.
pub(crate) fn on_root_run_end(
    board: &mut Board,
    card_id: &str,
    run_id: &str,
    outcome: RunOutcome,
    now: &Now,
) -> Result<bool, BoardError> {
    let Some(root) = board.card(card_id).cloned() else {
        return Ok(false);
    };
    let Some(root_run) = automation_run_id(&root) else {
        return Ok(false);
    };
    if root_run != run_id || root.status.is_closed() {
        return Ok(false);
    }
    match outcome {
        RunOutcome::Succeeded => reconcile_root(board, card_id, now),
        RunOutcome::Failed => {
            if root.status == CardStatus::Blocked {
                return Ok(false);
            }
            let body = format!(
                "Automation root card #{} failed. See this card for the failure detail.",
                root.number
            );
            block_root(board, card_id, body, now)
        }
        RunOutcome::Cancelled => {
            if root.status == CardStatus::Blocked {
                return Ok(false);
            }
            let body = format!(
                "Automation root card #{} was cancelled. Start a new run after checking its child cards.",
                root.number
            );
            block_root(board, card_id, body, now)
        }
    }
}

/// Applies automation rules after an auto child's run ends.
pub(crate) fn on_child_run_end(
    board: &mut Board,
    card_id: &str,
    outcome: RunOutcome,
    now: &Now,
) -> Result<bool, BoardError> {
    let Some(parent_id) = auto_parent_id(board, card_id) else {
        return Ok(false);
    };
    match outcome {
        RunOutcome::Succeeded => reconcile_root(board, &parent_id, now),
        RunOutcome::Failed => {
            let Some(child) = board.card(card_id).cloned() else {
                return Ok(false);
            };
            block_child_issue(board, &parent_id, &child, "failed", now)
        }
        RunOutcome::Cancelled => {
            let Some(child) = board.card(card_id).cloned() else {
                return Ok(false);
            };
            block_child_issue(board, &parent_id, &child, "cancelled", now)
        }
    }
}

/// Applies automation rules after an auto child's status changed (human
/// close, undo, accepted proposal, or an unblocked child).
pub(crate) fn on_child_status_changed(
    board: &mut Board,
    card_id: &str,
    now: &Now,
) -> Result<bool, BoardError> {
    let Some(parent_id) = auto_parent_id(board, card_id) else {
        return Ok(false);
    };
    let Some(child) = board.card(card_id).cloned() else {
        return Ok(false);
    };
    if child.status == CardStatus::Cancelled {
        return block_child_issue(board, &parent_id, &child, "cancelled", now);
    }
    if is_ready_status(child.status) {
        return reconcile_root(board, &parent_id, now);
    }
    match child_failure_label(&child) {
        Some(kind) => block_child_issue(board, &parent_id, &child, kind, now),
        None => reconcile_root(board, &parent_id, now),
    }
}

/// A card that was just unblocked: reconcile its automation parent, or treat
/// it as an automation root whose blockers may now be closed.
pub(crate) fn on_unblocked(
    board: &mut Board,
    card_id: &str,
    now: &Now,
) -> Result<bool, BoardError> {
    let is_root = board.card(card_id).and_then(automation_run_id).is_some();
    if is_root {
        reconcile_root(board, card_id, now)
    } else {
        on_child_status_changed(board, card_id, now)
    }
}

/// A person explicitly moved an automation root to `done`. Complete safe,
/// successful `inReview` auto children in the same transaction and leave
/// cancelled/failed/unrelated cards untouched. Unsafe items are deferred and
/// reported on the root, never forced.
pub(crate) fn on_parent_done(
    board: &mut Board,
    root_id: &str,
    now: &Now,
) -> Result<bool, BoardError> {
    let Some(root) = board.card(root_id).cloned() else {
        return Ok(false);
    };
    if root.status != CardStatus::Done {
        return Ok(false);
    }
    let Some(run_id) = automation_run_id(&root).map(str::to_owned) else {
        return Ok(false);
    };
    let children: Vec<Card> = board
        .cards
        .iter()
        .filter(|card| is_auto_child(card, &root, &run_id))
        .cloned()
        .collect();
    if children.is_empty() {
        return Ok(false);
    }
    if !blockers_closed(board, &root) {
        return add_host_comment_once(
            board,
            root_id,
            "Automation auto-close deferred: the parent card still has open blockers.",
            now,
        );
    }
    let mut eligible: Vec<(String, u64)> = Vec::new();
    let mut deferred: Vec<String> = Vec::new();
    for child in &children {
        if matches!(child.status, CardStatus::Done | CardStatus::Cancelled) {
            continue;
        }
        if child.status == CardStatus::InReview {
            if child_failure_label(child).is_some() {
                continue;
            }
            if !blockers_closed(board, child) {
                deferred.push(format!("card #{} has open blockers", child.number));
                continue;
            }
            if child.claim.is_some() {
                deferred.push(format!("card #{} has an active claim", child.number));
                continue;
            }
            let has_waiting_start = board
                .pending_starts
                .iter()
                .any(|pending| pending.card_id == child.id)
                || board
                    .queued_starts
                    .iter()
                    .any(|queued| queued.card_id == child.id);
            if has_waiting_start {
                deferred.push(format!("card #{} has a waiting start", child.number));
                continue;
            }
            eligible.push((child.id.clone(), child.number));
        } else if child_failure_label(child).is_none() {
            deferred.push(format!(
                "card #{} is {}",
                child.number,
                child.status.as_str()
            ));
        }
    }
    let mut changed = false;
    let mut completed = Vec::new();
    for (card_id, number) in &eligible {
        let reason = format!("Completed with automation parent card #{}.", root.number);
        if set_automation_status(board, card_id, CardStatus::Done, Some(reason), now)? {
            completed.push(format!("#{number}"));
            changed = true;
        }
    }
    if !completed.is_empty() {
        let body = format!(
            "Automation completed child card(s) {}.",
            completed.join(", ")
        );
        changed |= add_host_comment_once(board, root_id, &body, now)?;
    }
    if !deferred.is_empty() {
        let body = format!("Automation auto-close deferred: {}.", deferred.join("; "));
        changed |= add_host_comment_once(board, root_id, &body, now)?;
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::super::model::{
        BoardActor, BoardError, CardClaim, CardDraft, CardLink, CardStatus, RunOutcome,
    };
    use super::super::ops::{BoardService, RunEnd};
    use super::super::store::MemoryBoardStore;

    const PROJECT: &str = "project";

    fn service() -> BoardService {
        let service = BoardService::new(Box::new(MemoryBoardStore::default()), false);
        service.set_enabled(PROJECT, true).expect("enables");
        service
    }

    fn draft(title: &str, parent: Option<&str>) -> CardDraft {
        CardDraft {
            title: title.to_owned(),
            description: Some("PRIVATE_DESCRIPTION".to_owned()),
            priority: None,
            labels: None,
            blocked_by: None,
            parent_id: parent.map(str::to_owned),
        }
    }

    fn root(service: &BoardService, run_id: &str) -> (String, u64) {
        let (card, _) = service
            .create_card(
                PROJECT,
                &BoardActor::Host,
                draft("Automation root", None),
                Some(CardStatus::InProgress),
                None,
            )
            .expect("creates root");
        let id = format!("automation-{run_id}");
        let (id, number) = (id.clone(), card.number);
        service
            .transact(PROJECT, |board, now| {
                let root = board
                    .card_mut(&card.id)
                    .ok_or(BoardError::NotFound("root"))?;
                root.id = id.clone();
                root.links.push(CardLink::Run {
                    run_id: run_id.to_owned(),
                    teammate_id: None,
                    since: now.text.clone(),
                });
                Ok(())
            })
            .expect("shapes root");
        (id, number)
    }

    fn child(
        service: &BoardService,
        root_id: &str,
        run_id: &str,
        title: &str,
        status: CardStatus,
    ) -> String {
        let actor = BoardActor::RunMember {
            run_id: run_id.to_owned(),
            member_id: "member".to_owned(),
            profile_id: "profile".to_owned(),
            teammate_id: None,
        };
        service
            .create_card(
                PROJECT,
                &actor,
                draft(title, Some(root_id)),
                Some(status),
                None,
            )
            .expect("creates child")
            .0
            .id
    }

    fn claim_child(service: &BoardService, child_id: &str, run_id: &str) {
        service
            .transact(PROJECT, |board, now| {
                let card = board
                    .card_mut(child_id)
                    .ok_or(BoardError::NotFound("child"))?;
                card.status = CardStatus::InProgress;
                card.claim = Some(CardClaim {
                    actor: BoardActor::Host,
                    run_id: Some(run_id.to_owned()),
                    claimed_at: now.text.clone(),
                    expires_at: now.plus_seconds(1800),
                });
                card.links.push(CardLink::Run {
                    run_id: run_id.to_owned(),
                    teammate_id: None,
                    since: now.text.clone(),
                });
                Ok(())
            })
            .expect("claims child");
    }

    #[test]
    fn root_success_waits_for_children_then_promotes_with_safe_summary() {
        let service = service();
        let run_id = "schedule-one";
        let (root_id, _) = root(&service, run_id);
        let child_id = child(
            &service,
            &root_id,
            run_id,
            "Child work",
            CardStatus::InProgress,
        );
        service
            .finish_run(
                PROJECT,
                &root_id,
                run_id,
                None,
                &RunEnd::Succeeded {
                    result: Some("ROOT_SECRET".into()),
                },
            )
            .expect("finishes root");
        let board = service.get(PROJECT).expect("reads");
        let stored_root = board.card(&root_id).expect("root");
        assert_eq!(stored_root.status, CardStatus::Blocked);

        let child_run = "child-run-one";
        claim_child(&service, &child_id, child_run);
        service
            .finish_run(
                PROJECT,
                &child_id,
                child_run,
                None,
                &RunEnd::Succeeded {
                    result: Some("CHILD_SECRET_RESULT".into()),
                },
            )
            .expect("finishes child");
        let board = service.get(PROJECT).expect("reads");
        let stored_root = board.card(&root_id).expect("root");
        let stored_child = board.card(&child_id).expect("child");
        assert_eq!(stored_child.status, CardStatus::InReview);
        assert_eq!(stored_root.status, CardStatus::InReview);
        let summary = stored_root
            .comments
            .last()
            .expect("summary comment")
            .body
            .clone();
        assert!(summary.contains("#2"), "{summary}");
        assert!(!summary.contains("SECRET"), "{summary}");
        assert!(!summary.to_lowercase().contains("model"), "{summary}");
    }

    #[test]
    fn failed_and_cancelled_children_block_parent_with_explicit_reasons() {
        for (outcome, wording) in [
            (
                RunEnd::Failed {
                    reason: "CHILD_PRIVATE_FAILURE".into(),
                },
                "failed",
            ),
            (RunEnd::Cancelled, "cancelled"),
        ] {
            let service = service();
            let run_id = "event-one";
            let (root_id, _) = root(&service, run_id);
            let child_id = child(
                &service,
                &root_id,
                run_id,
                "Child work",
                CardStatus::InProgress,
            );
            service
                .finish_run(
                    PROJECT,
                    &root_id,
                    run_id,
                    None,
                    &RunEnd::Succeeded { result: None },
                )
                .expect("finishes root");
            let child_run = "child-run";
            claim_child(&service, &child_id, child_run);
            service
                .finish_run(PROJECT, &child_id, child_run, None, &outcome)
                .expect("finishes child");
            let board = service.get(PROJECT).expect("reads");
            let stored_root = board.card(&root_id).expect("root");
            assert_eq!(stored_root.status, CardStatus::Blocked);
            let reasons: String = stored_root
                .comments
                .iter()
                .map(|comment| comment.body.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            assert!(reasons.contains("#2"), "{reasons}");
            assert!(reasons.contains(wording), "{reasons}");
            assert!(!reasons.contains("CHILD_PRIVATE_FAILURE"), "{reasons}");
        }
    }

    #[test]
    fn person_done_completes_only_successful_auto_children() {
        let service = service();
        let run_id = "schedule-two";
        let (root_id, _) = root(&service, run_id);
        let good = child(
            &service,
            &root_id,
            run_id,
            "Good child",
            CardStatus::InReview,
        );
        let cancelled = child(
            &service,
            &root_id,
            run_id,
            "Cancelled child",
            CardStatus::Cancelled,
        );
        let failed = child(
            &service,
            &root_id,
            run_id,
            "Failed child",
            CardStatus::Blocked,
        );
        // Record a failed run outcome on the blocked child.
        service
            .transact(PROJECT, |board, now| {
                let card = board
                    .card_mut(&failed)
                    .ok_or(BoardError::NotFound("failed"))?;
                super::super::ops::push_activity(
                    card,
                    &BoardActor::Host,
                    now,
                    super::super::model::CardChange::RunFinished {
                        run_id: "child-run".into(),
                        outcome: RunOutcome::Failed,
                    },
                    false,
                );
                Ok(())
            })
            .expect("records failure");
        let unrelated_child = service
            .create_card(
                PROJECT,
                &BoardActor::Person,
                draft("Manual child", Some(&root_id)),
                Some(CardStatus::InReview),
                None,
            )
            .expect("manual child")
            .0
            .id;
        let unrelated = service
            .create_card(
                PROJECT,
                &BoardActor::Person,
                draft("Unrelated", None),
                Some(CardStatus::InReview),
                None,
            )
            .expect("unrelated")
            .0
            .id;
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                &root_id,
                CardStatus::Done,
                None,
                None,
                true,
                &[],
            )
            .expect("closes root");
        let board = service.get(PROJECT).expect("reads");
        assert_eq!(board.card(&root_id).unwrap().status, CardStatus::Done);
        let closed_good = board.card(&good).unwrap();
        assert_eq!(closed_good.status, CardStatus::Done);
        let trace = closed_good.activity.last().expect("trace");
        assert_eq!(trace.actor, BoardActor::Host);
        assert!(matches!(
            &trace.change,
            super::super::model::CardChange::Moved {
                from: CardStatus::InReview,
                to: CardStatus::Done,
                reason: Some(reason),
            } if reason.contains("automation parent")
        ));
        assert_eq!(
            board.card(&cancelled).unwrap().status,
            CardStatus::Cancelled
        );
        assert_eq!(board.card(&failed).unwrap().status, CardStatus::Blocked);
        assert_eq!(
            board.card(&unrelated_child).unwrap().status,
            CardStatus::InReview
        );
        assert_eq!(board.card(&unrelated).unwrap().status, CardStatus::InReview);
    }

    #[test]
    fn agent_move_to_done_does_not_auto_close_children() {
        let service = service();
        let run_id = "schedule-agent";
        let (root_id, _) = root(&service, run_id);
        let child_id = child(&service, &root_id, run_id, "Child", CardStatus::InReview);
        service
            .move_card(
                PROJECT,
                &BoardActor::ChatAgent {
                    session_id: "chat".into(),
                    harness: "codex".into(),
                },
                &root_id,
                CardStatus::Done,
                None,
                None,
                true,
                &[],
            )
            .expect("agent move");
        let board = service.get(PROJECT).expect("reads");
        assert_eq!(board.card(&root_id).unwrap().status, CardStatus::Done);
        assert_eq!(
            board.card(&child_id).unwrap().status,
            CardStatus::InReview,
            "only an explicit person move may cascade"
        );
    }

    #[test]
    fn unsafe_child_is_deferred_and_reported() {
        let service = service();
        let run_id = "schedule-unsafe";
        let (root_id, _) = root(&service, run_id);
        let ready = child(&service, &root_id, run_id, "Ready", CardStatus::InReview);
        let claimed = child(&service, &root_id, run_id, "Claimed", CardStatus::InReview);
        service
            .transact(PROJECT, |board, now| {
                let card = board
                    .card_mut(&claimed)
                    .ok_or(BoardError::NotFound("claimed"))?;
                card.claim = Some(CardClaim {
                    actor: BoardActor::ChatAgent {
                        session_id: "chat".into(),
                        harness: "codex".into(),
                    },
                    run_id: None,
                    claimed_at: now.text.clone(),
                    expires_at: now.plus_seconds(1800),
                });
                Ok(())
            })
            .expect("claims");
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                &root_id,
                CardStatus::Done,
                None,
                None,
                true,
                &[],
            )
            .expect("closes root");
        let board = service.get(PROJECT).expect("reads");
        assert_eq!(board.card(&root_id).unwrap().status, CardStatus::Done);
        assert_eq!(
            board.card(&ready).unwrap().status,
            CardStatus::Done,
            "safe sibling still completes"
        );
        assert_eq!(
            board.card(&claimed).unwrap().status,
            CardStatus::InReview,
            "claimed child is not force-closed"
        );
        let report = board
            .card(&root_id)
            .unwrap()
            .comments
            .iter()
            .map(|comment| comment.body.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(report.contains("deferred"), "{report}");
        assert!(report.contains("#3"), "{report}");
    }

    #[test]
    fn child_blockers_are_respected_before_parent_auto_close() {
        let service = service();
        let run_id = "event-blocker";
        let (root_id, _) = root(&service, run_id);
        let blocker = service
            .create_card(
                PROJECT,
                &BoardActor::Person,
                draft("Open blocker", None),
                Some(CardStatus::Todo),
                None,
            )
            .expect("blocker")
            .0
            .id;
        let mut child_draft = draft("Blocked child", Some(&root_id));
        child_draft.blocked_by = Some(vec![blocker.clone()]);
        let actor = BoardActor::RunMember {
            run_id: run_id.to_owned(),
            member_id: "m".into(),
            profile_id: "p".into(),
            teammate_id: None,
        };
        let child_id = service
            .create_card(
                PROJECT,
                &actor,
                child_draft,
                Some(CardStatus::InReview),
                None,
            )
            .expect("child")
            .0
            .id;
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                &root_id,
                CardStatus::Done,
                None,
                None,
                true,
                &[],
            )
            .expect("closes root");
        let board = service.get(PROJECT).expect("reads");
        assert_eq!(
            board.card(&child_id).unwrap().status,
            CardStatus::InReview,
            "open blocker defers auto-close"
        );
        let report = board
            .card(&root_id)
            .unwrap()
            .comments
            .last()
            .expect("report")
            .body
            .clone();
        assert!(report.contains("open blockers"), "{report}");
    }

    #[test]
    fn undo_reconciles_parent_automation_state() {
        let service = service();
        let run_id = "schedule-undo";
        let (root_id, _) = root(&service, run_id);
        let child_id = child(&service, &root_id, run_id, "Child", CardStatus::InProgress);
        service
            .finish_run(
                PROJECT,
                &root_id,
                run_id,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("root finish");
        let child_run = "child-run";
        claim_child(&service, &child_id, child_run);
        service
            .finish_run(
                PROJECT,
                &child_id,
                child_run,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("child finish");
        assert_eq!(
            service.get(PROJECT).unwrap().card(&root_id).unwrap().status,
            CardStatus::InReview
        );
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                &child_id,
                CardStatus::InProgress,
                None,
                None,
                true,
                &[],
            )
            .expect("reopens child");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(board.card(&root_id).unwrap().status, CardStatus::Blocked);
        let moved = board
            .card(&child_id)
            .unwrap()
            .activity
            .last()
            .expect("moved")
            .id
            .clone();
        service
            .undo(PROJECT, &child_id, &moved)
            .expect("undoes child move");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(board.card(&child_id).unwrap().status, CardStatus::InReview);
        assert_eq!(board.card(&root_id).unwrap().status, CardStatus::InReview);
    }

    #[test]
    fn ordinary_cards_never_receive_automation_rules() {
        let service = service();
        let (ordinary_root, _) = service
            .create_card(
                PROJECT,
                &BoardActor::Person,
                draft("Ordinary", None),
                Some(CardStatus::InProgress),
                None,
            )
            .expect("ordinary root");
        claim_child(&service, &ordinary_root.id, "ordinary-run");
        service
            .finish_run(
                PROJECT,
                &ordinary_root.id,
                "ordinary-run",
                None,
                &RunEnd::Succeeded {
                    result: Some("done".into()),
                },
            )
            .expect("ordinary finish");
        let board = service.get(PROJECT).unwrap();
        let card = board.card(&ordinary_root.id).unwrap();
        assert_eq!(card.status, CardStatus::InReview);
        assert!(
            !card
                .comments
                .iter()
                .any(|comment| comment.body.contains("Automation summary"))
        );
    }

    #[test]
    fn root_finish_without_children_promotes_in_review() {
        let service = service();
        let run_id = "schedule-empty";
        let (root_id, _) = root(&service, run_id);
        service
            .finish_run(
                PROJECT,
                &root_id,
                run_id,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("root finish");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(board.card(&root_id).unwrap().status, CardStatus::InReview);
    }

    #[test]
    fn cancelled_or_failed_root_becomes_blocked_with_a_visible_reason() {
        let service = service();
        for (run_id, end, expected) in [
            ("schedule-cancel", RunEnd::Cancelled, "was cancelled"),
            (
                "event-fail",
                RunEnd::Failed {
                    reason: "model unavailable".into(),
                },
                "failed",
            ),
        ] {
            let root = service
                .ensure_automation_root(PROJECT, run_id, "Automation root", "mate-a", false)
                .expect("creates root");
            service
                .finish_run(PROJECT, &root.id, run_id, None, &end)
                .expect("records end");
            let board = service.get(PROJECT).unwrap();
            let card = board.card(&root.id).expect("root remains");
            assert_eq!(card.status, CardStatus::Blocked, "{run_id}");
            assert_ne!(card.status, CardStatus::InProgress, "{run_id}");
            assert!(
                card.comments
                    .iter()
                    .any(|comment| comment.body.contains(expected)),
                "{run_id}: {:?}",
                card.comments
            );
        }
    }

    #[test]
    fn ensure_automation_root_creates_one_tracked_root_and_is_idempotent() {
        use super::super::model::{BoardActor, CardLink};
        let service = service();
        let run_id = "schedule-root-create";
        let card = service
            .ensure_automation_root(PROJECT, run_id, "Weekly growth review", "mate-a", false)
            .expect("creates root");
        assert_eq!(card.id, format!("automation-{run_id}"));
        assert_eq!(card.created_by, BoardActor::Host);
        assert_eq!(card.status, CardStatus::InProgress);
        assert_eq!(card.assignee.as_deref(), Some("mate-a"));
        assert_eq!(
            card.claim
                .as_ref()
                .and_then(|claim| claim.run_id.as_deref()),
            Some(run_id)
        );
        assert!(card.links.iter().any(|link| matches!(
            link,
            CardLink::Run { run_id: id, teammate_id, .. }
                if id == run_id && teammate_id.as_deref() == Some("mate-a")
        )));
        let revision = service.get(PROJECT).unwrap().revision;
        let again = service
            .ensure_automation_root(PROJECT, run_id, "Ignored new title", "mate-a", false)
            .expect("idempotent root");
        assert_eq!(again.id, card.id);
        assert_eq!(again.number, card.number);
        assert_eq!(again.title, "Weekly growth review");
        assert_eq!(service.get(PROJECT).unwrap().revision, revision);
    }

    #[test]
    fn ensure_automation_root_fails_closed_for_board_settings_and_mismatch() {
        use super::super::model::{BoardActor, BoardAgentMode, BoardError};
        let disabled = BoardService::new(Box::new(MemoryBoardStore::default()), false);
        assert!(matches!(
            disabled.ensure_automation_root(PROJECT, "schedule-off", "Review", "mate-a", false),
            Err(BoardError::Disabled)
        ));
        let service = service();
        let board = service.get(PROJECT).unwrap();
        let mut settings = board.settings.clone();
        settings.agent_mode = BoardAgentMode::Proposal;
        service
            .update_settings(PROJECT, board.revision, settings)
            .unwrap();
        assert!(matches!(
            service.ensure_automation_root(PROJECT, "schedule-proposal", "Review", "mate-a", false),
            Err(BoardError::Forbidden(_))
        ));
        let board = service.get(PROJECT).unwrap();
        let mut settings = board.settings.clone();
        settings.agent_mode = BoardAgentMode::Auto;
        service
            .update_settings(PROJECT, board.revision, settings.clone())
            .unwrap();
        assert!(matches!(
            service.ensure_automation_root(PROJECT, "schedule-pi", "Review", "mate-a", true),
            Err(BoardError::Forbidden(_))
        ));
        let board = service.get(PROJECT).unwrap();
        settings.pi_board_tool = true;
        service
            .update_settings(PROJECT, board.revision, settings)
            .unwrap();
        service
            .ensure_automation_root(PROJECT, "schedule-pi", "Review", "mate-a", true)
            .expect("opted-in Pi root");
        assert!(matches!(
            service.ensure_automation_root(PROJECT, "schedule-pi", "Review", "mate-b", true),
            Err(BoardError::Forbidden(_))
        ));
        let root_id = "automation-schedule-pi";
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                root_id,
                CardStatus::Done,
                None,
                None,
                true,
                &[],
            )
            .expect("person closes root");
        assert!(matches!(
            service.ensure_automation_root(PROJECT, "schedule-pi", "Review", "mate-a", true),
            Err(BoardError::Forbidden(_))
        ));
    }
}
