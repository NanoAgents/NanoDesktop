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
                    || existing.claim.as_ref().and_then(|c| c.run_id.as_deref()) != Some(run_id)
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
                    description: None,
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
            created.review_sources = Some(Vec::new());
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

/// Whether `card_id` is a scheduled/event automation root.
pub(crate) fn is_automation_root(board: &Board, card_id: &str) -> bool {
    board.card(card_id).and_then(automation_run_id).is_some()
}

/// Automation root that owns `card_id`: itself for a root, its parent root
/// for an automated child, otherwise `None`.
pub(crate) fn automation_root_for_card(board: &Board, card_id: &str) -> Option<String> {
    if is_automation_root(board, card_id) {
        return Some(card_id.to_owned());
    }
    auto_parent_id(board, card_id)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ChildState {
    number: u64,
    status: CardStatus,
    failure: Option<&'static str>,
    ready: bool,
    /// A run works on it or waits only for a free slot: nobody has to act.
    moving: bool,
    issue: Option<String>,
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

fn run_outcome_for(card: &Card, run_id: &str) -> Option<RunOutcome> {
    card.activity
        .iter()
        .rev()
        .find_map(|activity| match &activity.change {
            CardChange::RunFinished {
                run_id: finished,
                outcome,
            } if finished == run_id => Some(*outcome),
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
    // A new run replaces the old outcome.
    if card.claim.is_some() {
        return None;
    }
    match latest_run_outcome(card) {
        Some(RunOutcome::Failed) => Some("failed"),
        Some(RunOutcome::Cancelled) => Some("cancelled"),
        _ => None,
    }
}

fn blockers_closed(board: &Board, card: &Card) -> bool {
    card.blocked_by.iter().all(|blocker| {
        board
            .card(blocker)
            .is_none_or(|card| card.status.is_closed())
    })
}

fn has_waiting_start(board: &Board, card_id: &str) -> bool {
    board
        .pending_starts
        .iter()
        .any(|pending| pending.card_id == card_id)
        || board
            .queued_starts
            .iter()
            .any(|queued| queued.card_id == card_id)
}

fn child_state(board: &Board, child: &Card) -> ChildState {
    let failure = child_failure_label(child);
    let issue = if failure.is_some() {
        None
    } else if !is_ready_status(child.status) {
        Some(format!("is {}", child.status.as_str()))
    } else if child.claim.is_some() {
        Some("has an active claim".to_owned())
    } else if has_waiting_start(board, &child.id) {
        Some("has a waiting start".to_owned())
    } else if latest_run_outcome(child) != Some(RunOutcome::Succeeded) {
        Some("has no successful run".to_owned())
    } else if !blockers_closed(board, child) {
        Some("has open blockers".to_owned())
    } else {
        None
    };
    ChildState {
        number: child.number,
        status: child.status,
        failure,
        ready: failure.is_none() && issue.is_none(),
        moving: failure.is_none()
            && (child.claim.is_some()
                || board
                    .queued_starts
                    .iter()
                    .any(|queued| queued.card_id == child.id)),
        issue,
    }
}

fn auto_children<'a>(board: &'a Board, root: &Card, run_id: &str) -> Vec<&'a Card> {
    board
        .cards
        .iter()
        .filter(|card| is_auto_child(card, root, run_id))
        .collect()
}

fn root_children_states(board: &Board, root: &Card, run_id: &str) -> Vec<ChildState> {
    let mut states: Vec<ChildState> = auto_children(board, root, run_id)
        .into_iter()
        .map(|child| child_state(board, child))
        .collect();
    states.sort_by_key(|state| state.number);
    states
}

fn root_run_succeeded(root: &Card, run_id: &str) -> bool {
    run_outcome_for(root, run_id) == Some(RunOutcome::Succeeded)
}

fn root_initial_run_recorded(root: &Card, run_id: &str) -> bool {
    run_outcome_for(root, run_id).is_some()
}

fn root_latest_run_succeeded(root: &Card) -> bool {
    let current = root
        .id
        .strip_prefix(AUTOMATION_PREFIX)
        .map(|run_id| current_review_id(root, run_id));
    // A review that sent work back is settled by the round it started.
    root.activity
        .iter()
        .rev()
        .find_map(|activity| match &activity.change {
            CardChange::RunFinished { run_id, outcome }
                if !run_id.starts_with(crate::board_automation::REVIEW_PREFIX)
                    || Some(run_id) == current.as_ref() =>
            {
                Some(*outcome)
            }
            _ => None,
        })
        == Some(RunOutcome::Succeeded)
}

/// The review run of the round this root is in.
pub(crate) fn current_review_id(root: &Card, run_id: &str) -> String {
    crate::board_automation::review_id(run_id, root.review_round.unwrap_or(0))
}

fn latest_linked_run_unfinished(card: &Card) -> bool {
    card.links.iter().any(|link| match link {
        CardLink::Run { run_id, .. } => run_outcome_for(card, run_id).is_none(),
        CardLink::Session { .. } => false,
    })
}

/// Whether `root_id` is an automation root with its initial run succeeded
/// and every child card genuinely ready for final review.
pub(crate) fn ready_for_summary(board: &Board, root_id: &str) -> bool {
    let Some(root) = board.card(root_id) else {
        return false;
    };
    let Some(run_id) = automation_run_id(root) else {
        return false;
    };
    if root.status.is_closed()
        || !root_run_succeeded(root, run_id)
        || !root_latest_run_succeeded(root)
        || root.claim.is_some()
        || has_waiting_start(board, root_id)
        || !blockers_closed(board, root)
    {
        return false;
    }
    let states = root_children_states(board, root, run_id);
    !states.is_empty() && states.iter().all(|state| state.ready)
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
            _ => {
                if let Some(issue) = &state.issue {
                    pending.push(format!("child card #{} {}", state.number, issue));
                }
            }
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

/// Whether this root still waits for its one review.
pub(crate) fn review_awaited(root: &Card, run_id: &str) -> bool {
    let review_id = current_review_id(root, run_id);
    root.review_sources.is_some() && run_outcome_for(root, &review_id).is_none()
}

/// Whether the director's review of the worker results is under way.
pub(crate) fn review_running(root: &Card, run_id: &str) -> bool {
    let review_id = current_review_id(root, run_id);
    root.links
        .iter()
        .any(|link| matches!(link, CardLink::Run { run_id, .. } if *run_id == review_id))
        && run_outcome_for(root, &review_id).is_none()
}

fn reviewed(board: &Board, root: &Card, run_id: &str) -> bool {
    // Legacy roots without review metadata keep their original acceptance rules.
    let Some(sources) = &root.review_sources else {
        return true;
    };
    let children = crate::board_automation::review_sources(board, run_id);
    if children.is_empty() {
        return true;
    }
    let review_id = current_review_id(root, run_id);
    run_outcome_for(root, &review_id) == Some(RunOutcome::Succeeded)
        && sources.iter().eq(children.iter().map(|(_, id)| id))
}

fn validate_root_children(board: &Board, root: &Card, run_id: &str) -> Result<(), BoardError> {
    let states = root_children_states(board, root, run_id);
    if let Some(state) = states.iter().find(|state| !state.ready) {
        return Err(BoardError::Invalid(match state.failure {
            Some("failed") => "An automation root cannot be closed while a child card failed.",
            Some("cancelled") => {
                "An automation root cannot be closed while a child card is cancelled."
            }
            Some(_) => "An automation root cannot be closed while a child card needs attention.",
            None => "An automation root can only be closed after all child cards succeed.",
        }));
    }
    Ok(())
}

/// Refuses moving an automation root to `done` until its initial run
/// succeeded, no run/start/blocker is pending, every child has a real
/// successful result and the review of those results has ended.
pub(crate) fn validate_root_done(board: &Board, root_id: &str) -> Result<(), BoardError> {
    let Some(root) = board.card(root_id) else {
        return Ok(());
    };
    let Some(run_id) = automation_run_id(root) else {
        return Ok(());
    };
    if !root_initial_run_recorded(root, run_id) {
        return Err(BoardError::Invalid(
            "An automation root cannot be closed before its run finishes.",
        ));
    }
    if root.claim.is_some() || has_waiting_start(board, root_id) {
        return Err(BoardError::Invalid(
            "An automation root cannot be closed while a run or start is pending.",
        ));
    }
    let review_id = current_review_id(root, run_id);
    let review = run_outcome_for(root, &review_id);
    if !root_latest_run_succeeded(root)
        && !matches!(review, Some(RunOutcome::Failed | RunOutcome::Cancelled))
    {
        return Err(BoardError::Invalid(
            "An automation root cannot be closed after its latest run did not succeed.",
        ));
    }
    if !blockers_closed(board, root) {
        return Err(BoardError::Invalid(
            "An automation root cannot be closed while it has open blockers.",
        ));
    }
    validate_root_children(board, root, run_id)?;
    // There is one review per cycle: after it, whatever it said and whatever
    // changed since, the decision is the person's.
    if review.is_none()
        && run_outcome_for(root, run_id) == Some(RunOutcome::Succeeded)
        && !reviewed(board, root, run_id)
    {
        return Err(BoardError::Invalid(
            "Wait for the director to review the worker results.",
        ));
    }
    Ok(())
}

/// Refuses deleting a running or still-awaited automation root/child, which
/// would orphan its run record, children or results.
pub(crate) fn ensure_deletable(board: &Board, card_id: &str) -> Result<(), BoardError> {
    let Some(card) = board.card(card_id) else {
        return Ok(());
    };
    if let Some(run_id) = automation_run_id(card) {
        if card.claim.is_some()
            || has_waiting_start(board, card_id)
            || latest_linked_run_unfinished(card)
        {
            return Err(BoardError::Invalid(
                "This automation root is still running or awaiting its run.",
            ));
        }
        if !card.status.is_closed() {
            return Err(BoardError::Invalid(
                "Close this automation root before deleting it.",
            ));
        }
        for child in auto_children(board, card, run_id) {
            if child.claim.is_some()
                || has_waiting_start(board, &child.id)
                || latest_linked_run_unfinished(child)
                || !child.status.is_closed()
            {
                return Err(BoardError::Invalid(
                    "This automation root still has running or unfinished child cards.",
                ));
            }
        }
        return Ok(());
    }
    if let Some(parent_id) = auto_parent_id(board, card_id) {
        if card.claim.is_some()
            || has_waiting_start(board, card_id)
            || latest_linked_run_unfinished(card)
            || !card.status.is_closed()
        {
            return Err(BoardError::Invalid(
                "This automation child card is still running or awaiting review.",
            ));
        }
        if board
            .card(&parent_id)
            .is_some_and(|parent| !parent.status.is_closed())
        {
            return Err(BoardError::Invalid(
                "Close the automation root before deleting its child cards.",
            ));
        }
    }
    Ok(())
}

pub(crate) fn set_automation_status(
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
    if root.status.is_closed() || !root_initial_run_recorded(&root, &run_id) {
        return Ok(false);
    }
    let states = root_children_states(board, &root, &run_id);
    let blockers_ok = blockers_closed(board, &root);
    if states.iter().any(|state| state.failure.is_some()) {
        return block_root(board, root_id, blocked_body(&states, blockers_ok), now);
    }
    // A different active/queued root run owns the card right now; even if its
    // initial run succeeded, its children must wait for that run to settle.
    if root.claim.is_some() || has_waiting_start(board, root_id) {
        return Ok(false);
    }
    let all_ready = states.iter().all(|state| state.ready);
    if all_ready && blockers_ok && root_latest_run_succeeded(&root) {
        if !reviewed(board, &root, &run_id) {
            let review_id = current_review_id(&root, &run_id);
            let body = if run_outcome_for(&root, &review_id).is_some() {
                "Worker results changed after the review. Check them and close this card."
            } else if run_outcome_for(&root, &run_id) == Some(RunOutcome::Succeeded) {
                return set_automation_status(board, root_id, CardStatus::InProgress, None, now);
            } else {
                "The director’s first run did not succeed, so there is no automatic review. Check the worker results and close this card."
            };
            return block_root(board, root_id, body.into(), now);
        }
        if root.review_sources.is_some() && !states.is_empty() {
            return set_automation_status(board, root_id, CardStatus::InReview, None, now);
        }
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
    // Work goes on without the person: this is progress, not a block.
    if blockers_ok
        && root_latest_run_succeeded(&root)
        && states.iter().all(|state| state.ready || state.moving)
    {
        return set_automation_status(board, root_id, CardStatus::InProgress, None, now);
    }
    if root.status == CardStatus::Blocked {
        return Ok(false);
    }
    block_root(board, root_id, blocked_body(&states, blockers_ok), now)
}

/// The review of this root can no longer start: the root goes to the person
/// without one.
pub(crate) fn release_review(
    board: &mut Board,
    root_id: &str,
    now: &Now,
) -> Result<bool, BoardError> {
    let Some(root) = board.card_mut(root_id) else {
        return Ok(false);
    };
    root.review_sources = None;
    let body = "The director’s review could not start. Check the worker results yourself.";
    add_host_comment_once(board, root_id, body, now)?;
    reconcile_root(board, root_id, now)
}

/// Reconciles an automation root or child after an edit/undo changed its
/// blockers or parent relationship.
pub(crate) fn on_card_changed(
    board: &mut Board,
    card_id: &str,
    now: &Now,
) -> Result<bool, BoardError> {
    if is_automation_root(board, card_id) {
        reconcile_root(board, card_id, now)
    } else {
        on_child_status_changed(board, card_id, now)
    }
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

/// Applies automation rules when a run ends on its card. A later run on the
/// root can reconcile an already-successful initial run, but never
/// substitutes for the initial run or promotes the root on its own.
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
    if root.status.is_closed() {
        return Ok(false);
    }
    let initial = root_run == run_id;
    // A review whose remarks already went back says nothing about this round.
    if run_id.starts_with(crate::board_automation::REVIEW_PREFIX)
        && run_id != current_review_id(&root, root_run)
    {
        return Ok(false);
    }
    match outcome {
        RunOutcome::Succeeded => reconcile_root(board, card_id, now),
        RunOutcome::Failed => {
            if root.status == CardStatus::Blocked {
                return Ok(false);
            }
            let body = if run_id.starts_with(crate::board_automation::REVIEW_PREFIX) {
                "The review did not accept the results. Decide what to do next.".to_owned()
            } else {
                format!(
                    "Automation root card #{} failed. See this card for the failure detail.",
                    root.number
                )
            };
            block_root(board, card_id, body, now)
        }
        RunOutcome::Cancelled => {
            if root.status == CardStatus::Blocked {
                return Ok(false);
            }
            let body = if initial {
                format!(
                    "Automation root card #{} was cancelled. Start a new run after checking its child cards.",
                    root.number
                )
            } else {
                format!(
                    "Automation root card #{} was cancelled. Review its child cards before closing it.",
                    root.number
                )
            };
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

/// A person explicitly moved an automation root to `done`. Its readiness is
/// validated before that move; complete ready `inReview` auto children in
/// the same transaction and return any dependents their closes unblocked so
/// the caller can reconcile and wake them.
pub(crate) fn on_parent_done(
    board: &mut Board,
    root_id: &str,
    now: &Now,
) -> Result<Vec<String>, BoardError> {
    let Some(root) = board.card(root_id).cloned() else {
        return Ok(Vec::new());
    };
    if root.status != CardStatus::Done {
        return Ok(Vec::new());
    }
    let Some(run_id) = automation_run_id(&root).map(str::to_owned) else {
        return Ok(Vec::new());
    };
    validate_root_children(board, &root, &run_id)?;
    let children: Vec<Card> = auto_children(board, &root, &run_id)
        .into_iter()
        .cloned()
        .collect();
    let mut unblocked = Vec::new();
    for child in children {
        if child.status != CardStatus::InReview {
            continue;
        }
        let reason = format!("Completed with automation parent card #{}.", root.number);
        let moved = set_status_in(
            board,
            &child.id,
            CardStatus::Done,
            Some(reason),
            &BoardActor::Host,
            now,
            false,
        )?;
        unblocked.extend(moved.unblocked);
    }
    Ok(unblocked)
}

#[cfg(test)]
mod tests {
    use super::super::model::{
        BoardActor, BoardError, CardChange, CardClaim, CardDraft, CardLink, CardPatch, CardRemark,
        CardStatus, QueuedStartRecord, ReviewRemarks, RunOutcome,
    };
    use super::super::ops::{Availability, BoardService, RunEnd, TeammateRef, push_activity};
    use super::super::store::MemoryBoardStore;
    use super::ready_for_summary;
    use piui_orchestration::{BoardRunCause, TeammateStartRule};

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

    fn record_run(service: &BoardService, card_id: &str, run_id: &str, outcome: RunOutcome) {
        service
            .transact(PROJECT, |board, now| {
                let card = board
                    .card_mut(card_id)
                    .ok_or(BoardError::NotFound("card"))?;
                push_activity(
                    card,
                    &BoardActor::Host,
                    now,
                    CardChange::RunFinished {
                        run_id: run_id.to_owned(),
                        outcome,
                    },
                    false,
                );
                Ok(())
            })
            .expect("records run outcome");
    }

    fn set_claim(service: &BoardService, card_id: &str, claim: Option<CardClaim>) {
        service
            .transact(PROJECT, |board, _| {
                let card = board
                    .card_mut(card_id)
                    .ok_or(BoardError::NotFound("card"))?;
                card.claim = claim;
                Ok(())
            })
            .expect("sets claim");
    }

    #[test]
    fn root_success_waits_for_children_then_promotes_with_safe_summary() {
        let service = self::service();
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
            let service = self::service();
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
        let service = self::service();
        let run_id = "schedule-two";
        let (root_id, _) = root(&service, run_id);
        record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
        let good = child(
            &service,
            &root_id,
            run_id,
            "Good child",
            CardStatus::InReview,
        );
        record_run(&service, &good, "child-good", RunOutcome::Succeeded);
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
            CardChange::Moved {
                from: CardStatus::InReview,
                to: CardStatus::Done,
                reason: Some(reason),
            } if reason.contains("automation parent")
        ));
        assert_eq!(
            board.card(&unrelated_child).unwrap().status,
            CardStatus::InReview
        );
        assert_eq!(board.card(&unrelated).unwrap().status, CardStatus::InReview);
    }

    #[test]
    fn root_done_rejects_premature_or_unsuccessful_children() {
        // Root initial run not finished yet.
        let service = self::service();
        let run_id = "schedule-no-root-run";
        let (root_id, _) = root(&service, run_id);
        let good = child(
            &service,
            &root_id,
            run_id,
            "Good child",
            CardStatus::InReview,
        );
        record_run(&service, &good, "child-good", RunOutcome::Succeeded);
        assert!(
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
                .is_err()
        );
        assert_ne!(
            service.get(PROJECT).unwrap().card(&root_id).unwrap().status,
            CardStatus::Done
        );

        // Root run succeeded, but child status is not a successful result.
        let service = self::service();
        let run_id = "schedule-status-only";
        let (root_id, _) = root(&service, run_id);
        record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
        let status_only = child(
            &service,
            &root_id,
            run_id,
            "Status only",
            CardStatus::InReview,
        );
        assert!(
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
                .is_err()
        );
        assert_eq!(
            service
                .get(PROJECT)
                .unwrap()
                .card(&status_only)
                .unwrap()
                .status,
            CardStatus::InReview
        );

        // Failed or cancelled child results block root completion.
        for outcome in [RunOutcome::Failed, RunOutcome::Cancelled] {
            let service = self::service();
            let run_id = "event-bad-child";
            let (root_id, _) = root(&service, run_id);
            record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
            let bad = child(
                &service,
                &root_id,
                run_id,
                "Bad child",
                CardStatus::InReview,
            );
            record_run(&service, &bad, "child-bad", outcome);
            assert!(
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
                    .is_err(),
                "{outcome:?}"
            );
        }

        // Pending and queued starts, claims and blockers also block it.
        let service = self::service();
        let run_id = "schedule-pending";
        let (root_id, _) = root(&service, run_id);
        record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
        let good = child(
            &service,
            &root_id,
            run_id,
            "Good child",
            CardStatus::InReview,
        );
        record_run(&service, &good, "child-good", RunOutcome::Succeeded);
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
        service
            .transact(PROJECT, |board, now| {
                let card = board.card_mut(&good).unwrap();
                card.claim = Some(CardClaim {
                    actor: BoardActor::Person,
                    run_id: None,
                    claimed_at: now.text.clone(),
                    expires_at: now.plus_seconds(1800),
                });
                card.blocked_by.push(blocker.clone());
                board
                    .pending_starts
                    .push(super::super::model::PendingStart {
                        id: "pending-good".into(),
                        card_id: good.clone(),
                        teammate_id: "t-1".into(),
                        cause: BoardRunCause::Unblocked,
                        requested_by: BoardActor::Person,
                        created_at: now.text.clone(),
                    });
                board.queued_starts.push(QueuedStartRecord {
                    id: "queued-good".into(),
                    card_id: good.clone(),
                    teammate_id: "t-1".into(),
                    cause: BoardRunCause::Unblocked,
                    chain_depth: 0,
                    requested_by: BoardActor::Person,
                    created_at: now.text.clone(),
                });
                Ok(())
            })
            .unwrap();
        assert!(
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
                .is_err()
        );
    }

    #[test]
    fn agent_move_to_done_does_not_auto_close_children() {
        let service = self::service();
        let run_id = "schedule-agent";
        let (root_id, _) = root(&service, run_id);
        record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
        let child_id = child(&service, &root_id, run_id, "Child", CardStatus::InReview);
        record_run(&service, &child_id, "child-run", RunOutcome::Succeeded);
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
    fn claimed_child_blocks_parent_done_until_released() {
        let service = self::service();
        let run_id = "schedule-unsafe";
        let (root_id, _) = root(&service, run_id);
        record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
        let ready = child(&service, &root_id, run_id, "Ready", CardStatus::InReview);
        record_run(&service, &ready, "child-ready", RunOutcome::Succeeded);
        let claimed = child(&service, &root_id, run_id, "Claimed", CardStatus::InReview);
        record_run(&service, &claimed, "child-claimed", RunOutcome::Succeeded);
        set_claim(
            &service,
            &claimed,
            Some(CardClaim {
                actor: BoardActor::ChatAgent {
                    session_id: "chat".into(),
                    harness: "codex".into(),
                },
                run_id: None,
                claimed_at: "2026-01-01T00:00:00.000Z".into(),
                expires_at: "2099-01-01T00:00:00.000Z".into(),
            }),
        );
        assert!(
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
                .is_err()
        );
        let board = service.get(PROJECT).unwrap();
        assert_ne!(board.card(&root_id).unwrap().status, CardStatus::Done);
        assert_eq!(board.card(&ready).unwrap().status, CardStatus::InReview);
        assert_eq!(board.card(&claimed).unwrap().status, CardStatus::InReview);

        set_claim(&service, &claimed, None);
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
            .expect("closes root after release");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(board.card(&root_id).unwrap().status, CardStatus::Done);
        assert_eq!(board.card(&ready).unwrap().status, CardStatus::Done);
        assert_eq!(board.card(&claimed).unwrap().status, CardStatus::Done);
    }

    #[test]
    fn child_blockers_are_respected_before_parent_auto_close() {
        let service = self::service();
        let run_id = "event-blocker";
        let (root_id, _) = root(&service, run_id);
        record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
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
        record_run(&service, &child_id, "child-blocked", RunOutcome::Succeeded);
        assert!(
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
                .is_err()
        );
        let board = service.get(PROJECT).unwrap();
        assert_eq!(
            board.card(&child_id).unwrap().status,
            CardStatus::InReview,
            "open blocker blocks root completion"
        );
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                &blocker,
                CardStatus::Done,
                None,
                None,
                true,
                &[],
            )
            .expect("closes blocker");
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
            .expect("closes root after blocker");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(board.card(&root_id).unwrap().status, CardStatus::Done);
        assert_eq!(board.card(&child_id).unwrap().status, CardStatus::Done);
    }

    #[test]
    fn cascaded_child_close_wakes_unblocked_dependents() {
        let service = self::service();
        let run_id = "schedule-cascade-wake";
        let teammates = [TeammateRef {
            id: "t-1".into(),
            handle: "reviewer".into(),
            name: "Reviewer".into(),
            role: "checks".into(),
            kind: "simple",
            on_assign: TeammateStartRule::Always,
            on_mention: false,
            enabled: true,
            not_assignable_reason: None,
            availability: Availability::Idle,
        }];
        let (root_id, _) = root(&service, run_id);
        record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
        let child_id = child(&service, &root_id, run_id, "Child", CardStatus::InReview);
        record_run(&service, &child_id, "child-run", RunOutcome::Succeeded);
        let dependent = service
            .create_card(
                PROJECT,
                &BoardActor::Person,
                draft("Dependent", None),
                Some(CardStatus::Blocked),
                None,
            )
            .expect("dependent")
            .0
            .id;
        service
            .transact(PROJECT, |board, _| {
                let card = board.card_mut(&dependent).unwrap();
                card.blocked_by = vec![child_id.clone()];
                card.assignee = Some("t-1".into());
                Ok(())
            })
            .unwrap();
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                &root_id,
                CardStatus::Done,
                None,
                None,
                true,
                &teammates,
            )
            .expect("cascades closes");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(board.card(&child_id).unwrap().status, CardStatus::Done);
        let dependent = board.card(&dependent).unwrap();
        assert_eq!(dependent.status, CardStatus::Todo);
        assert!(
            dependent
                .activity
                .iter()
                .any(|activity| matches!(activity.change, CardChange::Unblocked))
        );
        assert!(
            board
                .pending_starts
                .iter()
                .any(|pending| pending.card_id == dependent.id && pending.teammate_id == "t-1")
        );
    }

    #[test]
    fn ready_for_summary_requires_real_success_and_no_pending_or_blocker() {
        let service = self::service();
        let run_id = "schedule-summary-ready";
        let (root_id, _) = root(&service, run_id);
        record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
        assert!(
            !ready_for_summary(&service.get(PROJECT).unwrap(), &root_id),
            "no child yet"
        );
        let child_id = child(&service, &root_id, run_id, "Child", CardStatus::InReview);
        assert!(
            !ready_for_summary(&service.get(PROJECT).unwrap(), &root_id),
            "status alone is not a successful result"
        );
        record_run(&service, &child_id, "child-run", RunOutcome::Succeeded);
        assert!(ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));

        service
            .transact(PROJECT, |board, now| {
                board
                    .pending_starts
                    .push(super::super::model::PendingStart {
                        id: "pending".into(),
                        card_id: child_id.clone(),
                        teammate_id: "t-1".into(),
                        cause: BoardRunCause::Unblocked,
                        requested_by: BoardActor::Person,
                        created_at: now.text.clone(),
                    });
                Ok(())
            })
            .unwrap();
        assert!(!ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));
        service
            .transact(PROJECT, |board, _| {
                board.pending_starts.clear();
                Ok(())
            })
            .unwrap();
        assert!(ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));

        set_claim(
            &service,
            &child_id,
            Some(CardClaim {
                actor: BoardActor::Person,
                run_id: None,
                claimed_at: "2026-01-01T00:00:00.000Z".into(),
                expires_at: "2099-01-01T00:00:00.000Z".into(),
            }),
        );
        assert!(!ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));
        set_claim(&service, &child_id, None);
        assert!(ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));

        let blocker = service
            .create_card(
                PROJECT,
                &BoardActor::Person,
                draft("Blocker", None),
                Some(CardStatus::Todo),
                None,
            )
            .expect("blocker")
            .0
            .id;
        service
            .update_card(
                PROJECT,
                &BoardActor::Person,
                &child_id,
                None,
                CardPatch {
                    blocked_by: Some(vec![blocker.clone()]),
                    ..CardPatch::default()
                },
                false,
            )
            .expect("adds blocker");
        assert!(!ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));
        service
            .update_card(
                PROJECT,
                &BoardActor::Person,
                &child_id,
                None,
                CardPatch {
                    blocked_by: Some(Vec::new()),
                    ..CardPatch::default()
                },
                false,
            )
            .expect("removes blocker");
        assert!(ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));

        record_run(&service, &child_id, "child-retry", RunOutcome::Failed);
        assert!(!ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));
    }

    #[test]
    fn a_review_that_cannot_come_does_not_lock_the_root() {
        let done = |service: &BoardService, root_id: &str| {
            service.move_card(
                PROJECT,
                &BoardActor::Person,
                root_id,
                CardStatus::Done,
                None,
                None,
                false,
                &[],
            )
        };
        let ready = |run_id: &str| {
            let service = self::service();
            let (root_id, _) = root(&service, run_id);
            service
                .transact(PROJECT, |board, _| {
                    let root = board
                        .card_mut(&root_id)
                        .ok_or(BoardError::NotFound("root"))?;
                    root.review_sources = Some(Vec::new());
                    Ok(())
                })
                .unwrap();
            record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
            let child_id = child(&service, &root_id, run_id, "Child", CardStatus::InReview);
            record_run(&service, &child_id, "worker-1", RunOutcome::Succeeded);
            let review_id = crate::board_automation::review_id(run_id, 0);
            service
                .begin_review(PROJECT, &root_id, &review_id, &["worker-1".to_owned()])
                .unwrap();
            assert!(done(&service, &root_id).is_err(), "the review is running");
            (service, root_id, child_id, review_id)
        };

        // The review run was never created; it may start later.
        let (service, root_id, _, review_id) = ready("schedule-changed");
        service
            .abandon_review(PROJECT, &root_id, &review_id)
            .unwrap();
        assert!(ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));
        assert!(done(&service, &root_id).is_err(), "the review is to come");
        // The automation was changed meanwhile, so it never will.
        service
            .transact(PROJECT, |board, now| {
                super::release_review(board, &root_id, now)
            })
            .unwrap();
        let board = service.get(PROJECT).unwrap();
        let card = board.card(&root_id).unwrap();
        assert_eq!(card.status, CardStatus::InReview);
        assert!(!super::review_awaited(card, "schedule-changed"));
        done(&service, &root_id).expect("closes without a review");
        super::ensure_deletable(&service.get(PROJECT).unwrap(), &root_id).expect("deletable");

        // The person cancelled the review run.
        let (service, root_id, _, review_id) = ready("schedule-review-cancelled");
        record_run(&service, &root_id, &review_id, RunOutcome::Cancelled);
        done(&service, &root_id).expect("closes after a cancelled review");

        // The review was accepted, then a worker did its card again.
        let (service, root_id, child_id, review_id) = ready("schedule-rework");
        record_run(&service, &root_id, &review_id, RunOutcome::Succeeded);
        record_run(&service, &child_id, "worker-2", RunOutcome::Succeeded);
        assert!(!super::review_awaited(
            service.get(PROJECT).unwrap().card(&root_id).unwrap(),
            "schedule-rework"
        ));
        done(&service, &root_id).expect("closes after a rework");
    }

    #[test]
    fn a_rejected_review_returns_the_named_work_once() {
        let service = self::service();
        let run_id = "schedule-returned";
        let root_id = service
            .ensure_automation_root(PROJECT, run_id, "Root", "mate-a", false)
            .expect("root")
            .id;
        let finish = |card: &str, run: &str, end: &RunEnd| {
            service
                .finish_run(PROJECT, card, run, None, end)
                .expect("records the end")
        };
        let done = RunEnd::Succeeded {
            result: Some("text".into()),
        };
        let children: Vec<String> = ["One", "Two"]
            .iter()
            .map(|title| child(&service, &root_id, run_id, title, CardStatus::Todo))
            .collect();
        for (index, card) in children.iter().enumerate() {
            service
                .transact(PROJECT, |board, _| {
                    board.card_mut(card).expect("child").assignee = Some("t-2".into());
                    Ok(())
                })
                .expect("assigns");
            claim_child(&service, card, &format!("worker-{index}"));
        }
        finish(&root_id, run_id, &done);
        let status = |card: &str| service.get(PROJECT).unwrap().card(card).unwrap().status;
        assert_eq!(status(&root_id), CardStatus::InProgress, "workers go on");
        finish(&children[0], "worker-0", &done);
        finish(&children[1], "worker-1", &done);
        assert_eq!(
            status(&root_id),
            CardStatus::InProgress,
            "the review is next"
        );

        let teammate = TeammateRef {
            on_assign: TeammateStartRule::Always,
            id: "t-2".into(),
            handle: "worker".into(),
            name: "Worker".into(),
            role: "works".into(),
            kind: "simple",
            on_mention: false,
            enabled: true,
            not_assignable_reason: None,
            availability: Availability::Idle,
        };
        let remarks = ReviewRemarks {
            summary: "not yet".into(),
            cards: vec![3],
            notes: vec![CardRemark {
                card: 3,
                text: "add numbers".into(),
            }],
            answer: false,
        };
        let review = |round: u8, remarks: &ReviewRemarks| {
            let id = crate::board_automation::review_id(run_id, round);
            assert!(ready_for_summary(&service.get(PROJECT).unwrap(), &root_id));
            service
                .begin_review(PROJECT, &root_id, &id, &["worker-0".into()])
                .expect("review starts");
            service
                .finish_review(
                    PROJECT,
                    &root_id,
                    &id,
                    None,
                    remarks,
                    (std::slice::from_ref(&teammate), 1),
                )
                .expect("the verdict is recorded")
        };
        assert!(review(0, &remarks), "the first rejection returns the work");
        let board = service.get(PROJECT).unwrap();
        let root = board.card(&root_id).unwrap();
        assert!(
            !root.activity.iter().any(|entry| matches!(
                entry.change,
                CardChange::Moved {
                    to: CardStatus::Blocked,
                    ..
                }
            )),
            "no refusal is shown while the work goes back by itself"
        );
        assert!(
            crate::board_automation::previous_remarks(root, run_id)
                .is_some_and(|text| text.contains("not yet") && text.contains("#3: add numbers"))
        );
        assert_eq!(status(&root_id), CardStatus::InProgress);
        assert_eq!(status(&children[0]), CardStatus::InReview, "not named");
        assert_eq!(status(&children[1]), CardStatus::Todo);
        assert_eq!(board.queued_starts.len(), 1);
        assert!(!ready_for_summary(&board, &root_id));
        assert!(
            board
                .card(&children[1])
                .unwrap()
                .comments
                .last()
                .unwrap()
                .body
                .contains("add numbers")
        );

        service
            .transact(PROJECT, |board, _| {
                board.queued_starts.clear();
                Ok(())
            })
            .unwrap();
        claim_child(&service, &children[1], "worker-again");
        finish(&children[1], "worker-again", &done);
        assert!(!review(1, &remarks), "the second rejection is the person's");
        assert_eq!(status(&root_id), CardStatus::Blocked);
        assert_eq!(status(&children[1]), CardStatus::InReview);
        let (root, _) = service
            .return_work(PROJECT, &root_id, std::slice::from_ref(&teammate))
            .expect("the person returns it once more");
        assert_eq!(root.status, CardStatus::InProgress);
        assert!(root.review_remarks.is_none());
        assert_eq!(status(&children[1]), CardStatus::Todo);
    }

    #[test]
    fn remarks_and_rework_limits_of_older_files_keep_their_shape() {
        let old = serde_json::json!({"summary": "no", "cards": [2]});
        let remarks: ReviewRemarks = serde_json::from_value(old.clone()).expect("reads");
        assert_eq!(serde_json::to_value(&remarks).expect("writes"), old);
        let old = serde_json::json!({"teammateId": "a", "teammateRevision": 1});
        let mut target: crate::orchestration_schedule::BoardTarget =
            serde_json::from_value(old.clone()).expect("reads");
        assert_eq!(serde_json::to_value(&target).expect("writes"), old);
        assert_eq!(target.rework_limit(), 1);
        assert!(target.valid());
        target.max_rework = Some(4);
        assert!(!target.valid());
    }

    #[test]
    fn a_rejection_returns_only_what_it_names() {
        let done = RunEnd::Succeeded {
            result: Some("text".into()),
        };
        let teammate = TeammateRef {
            on_assign: TeammateStartRule::Always,
            id: "t-2".into(),
            handle: "worker".into(),
            name: "Worker".into(),
            role: "works".into(),
            kind: "simple",
            on_mention: false,
            enabled: true,
            not_assignable_reason: None,
            availability: Availability::Idle,
        };
        let rejected = |run_id: &str, titles: &[&str], answer: bool, limit: u8| {
            let service = self::service();
            let root_id = service
                .ensure_automation_root(PROJECT, run_id, "Root", "mate-a", false)
                .expect("root")
                .id;
            for (index, title) in titles.iter().enumerate() {
                let card = child(&service, &root_id, run_id, title, CardStatus::Todo);
                service
                    .transact(PROJECT, |board, _| {
                        board.card_mut(&card).expect("child").assignee = Some("t-2".into());
                        Ok(())
                    })
                    .expect("assigns");
                let worker = format!("worker-{index}");
                claim_child(&service, &card, &worker);
                service
                    .finish_run(PROJECT, &card, &worker, None, &done)
                    .expect("worker ends");
            }
            service
                .finish_run(PROJECT, &root_id, run_id, None, &done)
                .expect("director ends");
            let id = crate::board_automation::review_id(run_id, 0);
            service
                .begin_review(PROJECT, &root_id, &id, &["worker-0".into()])
                .expect("review starts");
            let remarks = ReviewRemarks {
                summary: "wrong".into(),
                answer,
                ..ReviewRemarks::default()
            };
            let returned = service
                .finish_review(
                    PROJECT,
                    &root_id,
                    &id,
                    None,
                    &remarks,
                    (std::slice::from_ref(&teammate), limit),
                )
                .expect("the verdict is recorded");
            let board = service.get(PROJECT).unwrap();
            let status = board.card(&root_id).unwrap().status;
            let ready = ready_for_summary(&board, &root_id);
            (returned, board.queued_starts.len(), status, ready)
        };
        assert_eq!(
            rejected("schedule-unnamed", &["One", "Two"], false, 1),
            (false, 0, CardStatus::Blocked, false),
            "nobody is named: the person decides"
        );
        assert_eq!(
            rejected("schedule-answer", &["One", "Two"], true, 1),
            (true, 0, CardStatus::InProgress, true),
            "only the answer is written again"
        );
        assert_eq!(
            rejected("schedule-single", &["One"], false, 1),
            (true, 1, CardStatus::InProgress, false),
            "there is only one card to redo"
        );
        assert_eq!(
            rejected("schedule-zero", &["One"], false, 0),
            (false, 0, CardStatus::Blocked, false),
            "no automatic rework"
        );
    }

    #[test]
    fn false_in_review_prevented_and_retry_reconciles() {
        let service = self::service();
        let run_id = "schedule-retry-reconcile";
        let (root_id, _) = root(&service, run_id);
        let child_id = child(&service, &root_id, run_id, "Child", CardStatus::InReview);
        service
            .finish_run(
                PROJECT,
                &root_id,
                run_id,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("root finishes");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(
            board.card(&root_id).unwrap().status,
            CardStatus::Blocked,
            "InReview child without a successful run is not ready"
        );
        record_run(&service, &child_id, "child-run", RunOutcome::Succeeded);
        service
            .finish_run(
                PROJECT,
                &root_id,
                run_id,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("retry reconciles");
        assert_eq!(
            service.get(PROJECT).unwrap().card(&root_id).unwrap().status,
            CardStatus::InReview
        );

        service
            .transact(PROJECT, |board, now| {
                board
                    .pending_starts
                    .push(super::super::model::PendingStart {
                        id: "pending".into(),
                        card_id: child_id.clone(),
                        teammate_id: "t-1".into(),
                        cause: BoardRunCause::Unblocked,
                        requested_by: BoardActor::Person,
                        created_at: now.text.clone(),
                    });
                Ok(())
            })
            .unwrap();
        service
            .finish_run(
                PROJECT,
                &root_id,
                run_id,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("retry blocks pending child");
        assert_eq!(
            service.get(PROJECT).unwrap().card(&root_id).unwrap().status,
            CardStatus::Blocked
        );
        service
            .transact(PROJECT, |board, _| {
                board.pending_starts.clear();
                Ok(())
            })
            .unwrap();
        service
            .finish_run(
                PROJECT,
                &root_id,
                run_id,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("retry promotes");
        assert_eq!(
            service.get(PROJECT).unwrap().card(&root_id).unwrap().status,
            CardStatus::InReview
        );

        // An active root claim prevents a false promotion.
        set_claim(
            &service,
            &root_id,
            Some(CardClaim {
                actor: BoardActor::Host,
                run_id: Some("manual-root-run".into()),
                claimed_at: "2026-01-01T00:00:00.000Z".into(),
                expires_at: "2099-01-01T00:00:00.000Z".into(),
            }),
        );
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                &root_id,
                CardStatus::Blocked,
                None,
                None,
                true,
                &[],
            )
            .expect("blocks root for test");
        service
            .finish_run(
                PROJECT,
                &root_id,
                run_id,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("retry sees active root run");
        assert_eq!(
            service.get(PROJECT).unwrap().card(&root_id).unwrap().status,
            CardStatus::Blocked
        );
    }

    #[test]
    fn delete_rejects_running_or_awaiting_automation_root_and_children() {
        let service = self::service();
        let run_id = "schedule-delete";
        let root = service
            .ensure_automation_root(PROJECT, run_id, "Root", "mate-a", false)
            .expect("root");
        let current = service
            .get(PROJECT)
            .unwrap()
            .card(&root.id)
            .unwrap()
            .clone();
        assert!(
            service
                .delete_card(PROJECT, &root.id, current.revision)
                .is_err()
        );
        let child_id = child(&service, &root.id, run_id, "Child", CardStatus::InProgress);
        service
            .finish_run(
                PROJECT,
                &root.id,
                run_id,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("root run ends");
        let current = service
            .get(PROJECT)
            .unwrap()
            .card(&root.id)
            .unwrap()
            .clone();
        assert_eq!(current.status, CardStatus::Blocked);
        assert!(
            service
                .delete_card(PROJECT, &root.id, current.revision)
                .is_err(),
            "root awaiting child cannot be deleted"
        );
        let current_child = service
            .get(PROJECT)
            .unwrap()
            .card(&child_id)
            .unwrap()
            .clone();
        assert!(
            service
                .delete_card(PROJECT, &child_id, current_child.revision)
                .is_err(),
            "running/awaiting auto child cannot be deleted"
        );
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
            .expect("child ends");
        service
            .begin_review(
                PROJECT,
                &root.id,
                "board-review-schedule-delete",
                &["child-run".into()],
            )
            .expect("starts review");
        service
            .finish_run(
                PROJECT,
                &root.id,
                "board-review-schedule-delete",
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("review succeeds");
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                &root.id,
                CardStatus::Done,
                None,
                None,
                true,
                &[],
            )
            .expect("closes root after successful child and review");
        let current = service
            .get(PROJECT)
            .unwrap()
            .card(&root.id)
            .unwrap()
            .clone();
        service
            .delete_card(PROJECT, &root.id, current.revision)
            .expect("closed automation root can be deleted");
    }

    #[test]
    fn extra_root_run_does_not_false_promote() {
        let service = self::service();
        let run_id = "event-extra-root";
        let (root_id, _) = root(&service, run_id);
        record_run(&service, &root_id, run_id, RunOutcome::Succeeded);
        let child_id = child(&service, &root_id, run_id, "Child", CardStatus::InProgress);
        service
            .finish_run(
                PROJECT,
                &root_id,
                "manual-root-run",
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("extra run ends");
        let board = service.get(PROJECT).unwrap();
        assert_ne!(
            board.card(&root_id).unwrap().status,
            CardStatus::InReview,
            "extra root run cannot promote unfinished children"
        );
        assert_eq!(
            board.card(&child_id).unwrap().status,
            CardStatus::InProgress
        );
    }

    #[test]
    fn failed_root_retry_success_reconciles_but_summary_keeps_initial_rule() {
        let service = self::service();
        let run_id = "event-retry-root";
        let root = service
            .ensure_automation_root(PROJECT, run_id, "Root", "mate-a", false)
            .expect("root");
        service
            .finish_run(
                PROJECT,
                &root.id,
                run_id,
                None,
                &RunEnd::Failed {
                    reason: "first attempt".into(),
                },
            )
            .expect("first root attempt ends");
        assert_eq!(
            service.get(PROJECT).unwrap().card(&root.id).unwrap().status,
            CardStatus::Blocked
        );
        let child_id = child(&service, &root.id, run_id, "Child", CardStatus::InReview);
        record_run(&service, &child_id, "child-run", RunOutcome::Succeeded);
        service
            .finish_run(
                PROJECT,
                &root.id,
                "manual-retry-run",
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("retry root run ends");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(board.card(&root.id).unwrap().status, CardStatus::Blocked);
        assert!(
            !ready_for_summary(&board, &root.id),
            "the initial run itself did not succeed"
        );
    }

    #[test]
    fn undo_reconciles_parent_automation_state() {
        let service = self::service();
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
        let service = self::service();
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
        let service = self::service();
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
    fn review_is_required_after_children_succeed_and_unlocks_owner_close() {
        let service = self::service();
        let run_id = "schedule-review-needed";
        let root = service
            .ensure_automation_root(PROJECT, run_id, "Root", "mate-a", false)
            .expect("root");
        let child_id = child(
            &service,
            &root.id,
            run_id,
            "Child work",
            CardStatus::InProgress,
        );
        service
            .finish_run(
                PROJECT,
                &root.id,
                run_id,
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("root ends");
        claim_child(&service, &child_id, "child-review-run");
        service
            .finish_run(
                PROJECT,
                &child_id,
                "child-review-run",
                None,
                &RunEnd::Succeeded {
                    result: Some("evidence".into()),
                },
            )
            .expect("child ends");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(board.card(&root.id).unwrap().status, CardStatus::InProgress);
        assert!(ready_for_summary(&board, &root.id));
        assert!(
            service
                .move_card(
                    PROJECT,
                    &BoardActor::Person,
                    &root.id,
                    CardStatus::Done,
                    None,
                    None,
                    true,
                    &[],
                )
                .is_err(),
            "owner cannot close before the director review"
        );
        let ids: Vec<String> = crate::board_automation::review_sources(&board, run_id)
            .into_iter()
            .map(|(_, id)| id)
            .collect();
        service
            .begin_review(
                PROJECT,
                &root.id,
                &crate::board_automation::review_id(run_id, 0),
                &ids,
            )
            .expect("review starts");
        service
            .finish_run(
                PROJECT,
                &root.id,
                &crate::board_automation::review_id(run_id, 0),
                None,
                &RunEnd::Succeeded {
                    result: Some("accepted".into()),
                },
            )
            .expect("review ends");
        let board = service.get(PROJECT).unwrap();
        assert_eq!(board.card(&root.id).unwrap().status, CardStatus::InReview);
        service
            .move_card(
                PROJECT,
                &BoardActor::Person,
                &root.id,
                CardStatus::Done,
                None,
                None,
                true,
                &[],
            )
            .expect("owner closes reviewed root");
        assert_eq!(
            service
                .get(PROJECT)
                .unwrap()
                .card(&child_id)
                .unwrap()
                .status,
            CardStatus::Done
        );
    }

    #[test]
    fn cancelled_or_failed_root_becomes_blocked_with_a_visible_reason() {
        let service = self::service();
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
        let service = self::service();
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
        let service = self::service();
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
            .finish_run(
                PROJECT,
                root_id,
                "schedule-pi",
                None,
                &RunEnd::Succeeded { result: None },
            )
            .expect("root run finishes");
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
