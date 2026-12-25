use super::engine::{TailHost, Tails};
use super::model::*;
use super::store::Folder;
use crate::session_links::broker::{ChildLaunch, HostFuture, LinksHost, SessionInfo};
use crate::session_links::model::{ErrorCode as HostError, LinkedChatState};
use crate::workspace_api::TurnState;
use chrono::{DateTime, TimeDelta, Utc};
use piui_runtime::workspace_runtime::{
    HarnessKind, PermissionMode, PromptMode, SessionStatus, TurnOutcome,
};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::watch;

const CHAT: &str = "chat";

#[derive(Default)]
struct Data {
    sessions: HashMap<String, SessionInfo>,
    turns: HashMap<String, watch::Sender<TurnState>>,
    answers: HashMap<String, String>,
    sent: Vec<(String, String)>,
    launched: Vec<ChildLaunch>,
    closed: Vec<String>,
    /// What each next turn answers; an empty queue leaves the turn running.
    replies: HashMap<&'static str, VecDeque<(TurnOutcome, &'static str)>>,
    checks: VecDeque<Result<Option<String>, ()>>,
    /// Holds the opening of a chat until it is notified.
    opening: Option<Arc<tokio::sync::Notify>>,
    /// The folder: every author turn that edits moves it on.
    folder: u32,
    edits: bool,
    git: bool,
    /// Commits made; a commit step makes one unless it is refused.
    commits: u32,
    refused: bool,
    limit: Option<DateTime<Utc>>,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<Data>>);

impl Fake {
    fn new() -> Self {
        let fake = Self::default();
        fake.data().git = true;
        fake.data().edits = true;
        fake.add(CHAT, PermissionMode::FullAccess);
        fake
    }
    fn data(&self) -> MutexGuard<'_, Data> {
        self.0.lock().unwrap()
    }
    fn add(&self, id: &str, permission_mode: PermissionMode) {
        let mut data = self.data();
        data.sessions.insert(
            id.into(),
            SessionInfo {
                id: id.into(),
                workspace_id: "project".into(),
                title: "Filter".into(),
                harness: HarnessKind::ClaudeCode,
                model: None,
                thinking_level: None,
                permission_mode,
                network_access: false,
                state: LinkedChatState::Idle,
                allowed: true,
            },
        );
        let state = TurnState {
            generation: 0,
            status: SessionStatus::Idle,
            outcome: None,
        };
        data.turns.insert(id.into(), watch::channel(state).0);
    }
    fn reply(&self, who: &'static str, outcome: TurnOutcome, text: &'static str) {
        self.data()
            .replies
            .entry(who)
            .or_default()
            .push_back((outcome, text));
    }
    fn says(&self, who: &'static str, text: &'static str) {
        self.reply(who, TurnOutcome::Succeeded, text);
    }
    /// A turn begins; it ends at once when a reply is ready.
    fn turn(&self, id: &str) {
        let mut data = self.data();
        let who = if id == CHAT { CHAT } else { "reviewer" };
        let reply = data.replies.get_mut(who).and_then(VecDeque::pop_front);
        if reply.is_some() && id == CHAT && data.edits {
            data.folder += 1;
        }
        if let Some((_, text)) = reply {
            data.answers.insert(id.into(), text.into());
        }
        let turns = &data.turns[id];
        let before = *turns.borrow();
        turns.send_replace(TurnState {
            generation: before.generation + u64::from(reply.is_some()),
            status: if reply.is_some() {
                SessionStatus::Idle
            } else {
                SessionStatus::Running
            },
            outcome: reply.map_or(before.outcome, |(outcome, _)| Some(outcome)),
        });
        let state = if reply.is_some() {
            LinkedChatState::Idle
        } else {
            LinkedChatState::Running
        };
        data.sessions.get_mut(id).unwrap().state = state;
    }
    fn sent(&self) -> Vec<String> {
        let data = self.data();
        let author = data.sent.iter().filter(|(id, _)| id == CHAT);
        author.map(|(_, text)| text.clone()).collect()
    }
}

impl LinksHost for Fake {
    fn session(&self, id: &str) -> Result<SessionInfo, HostError> {
        let data = self.data();
        data.sessions
            .get(id)
            .cloned()
            .ok_or(HostError::UnknownSession)
    }
    fn available(&self, _: HarnessKind) -> bool {
        true
    }
    fn launch(&self, launch: ChildLaunch) -> HostFuture<Result<(), HostError>> {
        self.add(&launch.session_id, launch.permission_mode);
        self.data().launched.push(launch);
        Box::pin(async { Ok(()) })
    }
    fn ensure_live(&self, _: String) -> HostFuture<Result<(), HostError>> {
        let opening = self.data().opening.clone();
        Box::pin(async move {
            if let Some(opening) = opening {
                opening.notified().await;
            }
            Ok(())
        })
    }
    fn turns(&self, id: &str) -> Result<watch::Receiver<TurnState>, HostError> {
        Ok(self.data().turns[id].subscribe())
    }
    fn send(&self, id: String, text: String, _: PromptMode) -> HostFuture<Result<(), HostError>> {
        let mut data = self.data();
        if text.contains("Commit the work") && !data.refused {
            data.commits += 1;
        }
        data.sent.push((id.clone(), text));
        drop(data);
        self.turn(&id);
        Box::pin(async { Ok(()) })
    }
    fn interrupt(&self, _: String) -> HostFuture<Result<(), HostError>> {
        Box::pin(async { Ok(()) })
    }
    fn close(&self, id: String) -> HostFuture<()> {
        self.data().closed.push(id);
        Box::pin(async {})
    }
    fn last_answer(&self, id: String) -> HostFuture<Result<Option<(String, String)>, HostError>> {
        let answer = self.data().answers.get(&id).cloned();
        Box::pin(async move { Ok(answer.map(|text| ("block".into(), text))) })
    }
    fn answer(&self, _: String, _: String) -> HostFuture<Result<Option<String>, HostError>> {
        Box::pin(async { Ok(None) })
    }
}

impl TailHost for Fake {
    fn queued(&self, _: &str) -> bool {
        false
    }
    fn limit(&self, _: &str) -> Option<DateTime<Utc>> {
        self.data().limit.take()
    }
    fn task(&self, _: String) -> HostFuture<Option<String>> {
        Box::pin(async { Some("Add a filter".into()) })
    }
    fn adopt(&self, _: String, _: String) -> HostFuture<()> {
        Box::pin(async {})
    }
    fn snapshot(&self, _: String) -> HostFuture<Result<Option<String>, ()>> {
        let data = self.data();
        // Two commits of the same unclean folder differ in their ids.
        let commit = data
            .git
            .then(|| format!("{}@{}", data.folder, uuid::Uuid::new_v4()));
        Box::pin(async { Ok(commit) })
    }
    fn head(&self, _: String) -> HostFuture<Option<String>> {
        let head = format!("commit {}", self.data().commits);
        Box::pin(async { Some(head) })
    }
    fn work_base(&self, _: String) -> HostFuture<Option<String>> {
        Box::pin(async { Some("base".into()) })
    }
    fn changes(
        &self,
        _: String,
        from: String,
        to: String,
    ) -> HostFuture<Result<(u32, String), ()>> {
        let tree = |commit: &str| commit.split('@').next().map(str::to_owned);
        let changed = u32::from(tree(&from) != tree(&to));
        Box::pin(async move { Ok((changed, format!("+{from}..{to}"))) })
    }
    fn check(&self, _: String, _: String) -> HostFuture<Result<Option<String>, ()>> {
        let next = self.data().checks.pop_front();
        Box::pin(async move {
            match next {
                Some(result) => result,
                None => std::future::pending().await,
            }
        })
    }
}

fn check() -> Step {
    Step::Check {
        command: "npm test".into(),
    }
}
fn review(count: usize) -> Step {
    let reviewer = Reviewer {
        harness: HarnessKind::Codex,
        model: None,
        thinking_level: None,
    };
    Step::Review {
        reviewers: vec![reviewer; count],
    }
}
fn failed(text: &str) -> Result<Option<String>, ()> {
    Ok(Some(text.into()))
}

struct Bench {
    fake: Fake,
    tails: Tails,
    root: tempfile::TempDir,
}

impl Bench {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let fake = Fake::new();
        let tails = Self::tails(&fake, &root);
        Self { fake, tails, root }
    }
    fn tails(fake: &Fake, root: &tempfile::TempDir) -> Tails {
        let folder = Folder::open(root.path().into()).unwrap();
        Tails::new(Arc::new(fake.clone()), folder)
    }
    /// The person's message with these steps under it.
    async fn write(&self, steps: Vec<Step>) {
        self.tails
            .start(CHAT, steps, When::AfterTurn, false)
            .await
            .unwrap();
        self.fake.turn(CHAT);
    }
    async fn until(&self, what: impl Fn(&Tail) -> bool) -> Tail {
        for _ in 0..500 {
            if let Some(tail) = self.tails.get(CHAT)
                && what(&tail)
            {
                return tail;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("never happened: {:?}", self.tails.get(CHAT));
    }
    async fn needs(&self, reason: Reason) -> Tail {
        self.until(|tail| tail.state == TailState::NeedsYou && tail.reason == Some(reason))
            .await
    }
    async fn done(&self) -> Tail {
        self.until(|tail| tail.state == TailState::Done).await
    }
}

#[tokio::test]
async fn a_red_check_and_remarks_return_to_the_same_chat_until_both_pass() {
    let bench = Bench::new();
    let fake = &bench.fake;
    fake.says(CHAT, "Done.");
    fake.data().checks = [failed("1 failed"), Ok(None), Ok(None)].into();
    fake.says(CHAT, "Fixed the test.");
    fake.says("reviewer", "1. a.rs:3 loses the filter\nVERDICT: CHANGES");
    fake.says(CHAT, "1. Fixed.");
    fake.says("reviewer", "VERDICT: APPROVED");
    fake.says(CHAT, "Opened https://github.com/a/b/pull/7.");
    bench.write(vec![check(), review(1), Step::Pr {}]).await;

    let tail = bench.done().await;
    assert_eq!(tail.url.as_deref(), Some("https://github.com/a/b/pull/7"));
    assert_eq!(tail.reviews[0].state, ReviewState::Approved);
    assert!(tail.check.unwrap().ok);
    let sent = fake.sent();
    assert_eq!(sent.len(), 3, "{sent:?}");
    assert!(sent.iter().all(|text| text.starts_with(MESSAGE_PREFIX)));
    assert!(sent[0].contains("1 failed"));
    assert!(sent[1].contains("a.rs:3 loses the filter") && !sent[1].contains("VERDICT"));
    let data = fake.data();
    // One reviewer chat for both rounds, limited to reading, closed at the end.
    assert_eq!(data.launched.len(), 1);
    assert_eq!(data.launched[0].permission_mode, PermissionMode::ReadOnly);
    assert_eq!(data.closed, [data.launched[0].session_id.clone()]);
}

#[tokio::test]
async fn a_check_that_stays_red_asks_after_two_fixes() {
    let bench = Bench::new();
    bench.fake.data().checks = [failed("a"), failed("b"), failed("c"), Ok(None)].into();
    for _ in 0..3 {
        bench.fake.says(CHAT, "Tried.");
    }
    bench.write(vec![check()]).await;
    let tail = bench.needs(Reason::CheckFailed).await;
    assert_eq!(tail.check.unwrap().output.as_deref(), Some("c"));
    bench.tails.resume(CHAT, false).await.unwrap();
    bench.done().await;
}

#[tokio::test]
async fn remarks_left_after_two_rounds_are_the_persons_call() {
    let bench = Bench::new();
    for _ in 0..2 {
        bench
            .fake
            .says("reviewer", "1. Still wrong\nVERDICT: CHANGES");
        bench.fake.says(CHAT, "Changed.");
    }
    bench.write(vec![review(1)]).await;
    bench.needs(Reason::RemarksLeft).await;
    bench.tails.resume(CHAT, false).await.unwrap();
    bench.done().await;
}

#[tokio::test]
async fn an_author_that_rejects_every_remark_is_not_reviewed_again() {
    let bench = Bench::new();
    bench.fake.says(CHAT, "Done.");
    bench
        .fake
        .says("reviewer", "1. Rename it\nVERDICT: CHANGES");
    bench
        .tails
        .start(CHAT, vec![review(1)], When::AfterTurn, false)
        .await
        .unwrap();
    bench.fake.turn(CHAT);
    bench.fake.data().edits = false;
    bench.fake.says(CHAT, "1. Rejected: the name is public.");
    let tail = bench.done().await;
    assert_eq!(tail.reviews[0].state, ReviewState::Remarks);
    assert_eq!(bench.fake.data().launched.len(), 1);
}

#[tokio::test]
async fn a_question_or_no_change_stops_before_any_step() {
    let bench = Bench::new();
    bench.fake.says(CHAT, "Which list do you mean?");
    bench.write(vec![check()]).await;
    bench.needs(Reason::Question).await;
    // The person's answer arms the same steps again.
    bench.tails.person_message(CHAT).await;
    assert_eq!(bench.tails.get(CHAT).unwrap().state, TailState::Armed);
    bench.fake.data().checks = [Ok(None)].into();
    bench.fake.says(CHAT, "Done.");
    bench.fake.turn(CHAT);
    bench.done().await;

    let bench = Bench::new();
    bench.fake.data().edits = false;
    bench.fake.says(CHAT, "Nothing to do.");
    bench.write(vec![check()]).await;
    bench.needs(Reason::NothingChanged).await;

    // The project's own steps leave a plain answer alone.
    let bench = Bench::new();
    bench.fake.data().edits = false;
    bench.fake.says(CHAT, "It works like this.");
    let start = bench
        .tails
        .start(CHAT, vec![check()], When::AfterTurn, true);
    start.await.unwrap();
    bench.fake.turn(CHAT);
    for _ in 0..200 {
        if bench.tails.get(CHAT).is_none() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the steps stayed");
}

#[tokio::test]
async fn a_persons_message_pauses_and_closes_the_reviewers() {
    let bench = Bench::new();
    bench.fake.says(CHAT, "Done.");
    bench.write(vec![review(2)]).await;
    bench
        .until(|tail| {
            tail.reviews
                .iter()
                .all(|it| it.state == ReviewState::Running)
                && bench.fake.data().sent.len() == 2
        })
        .await;
    bench.tails.person_message(CHAT).await;
    let tail = bench.tails.get(CHAT).unwrap();
    assert_eq!(tail.state, TailState::Paused);
    assert!(
        tail.reviews
            .iter()
            .all(|it| it.state == ReviewState::Waiting)
    );
    assert_eq!(bench.fake.data().closed.len(), 2);
    bench.fake.says("reviewer", "VERDICT: APPROVED");
    bench.fake.says("reviewer", "VERDICT: APPROVED");
    bench.tails.resume(CHAT, false).await.unwrap();
    bench.done().await;
}

#[tokio::test]
async fn deploy_is_sent_only_after_approval() {
    let bench = Bench::new();
    bench.fake.says(CHAT, "Done.");
    let deploy = Step::Deploy {
        text: "Release it".into(),
    };
    bench.write(vec![deploy]).await;
    bench.needs(Reason::Deploy).await;
    assert!(bench.fake.sent().is_empty());
    assert!(bench.tails.resume(CHAT, false).await.is_err());
    bench.fake.says(CHAT, "Released.");
    bench.tails.resume(CHAT, true).await.unwrap();
    bench.done().await;
    assert!(bench.fake.sent()[0].ends_with("Release it"));
}

fn deploy() -> Step {
    Step::Deploy {
        text: "Release it".into(),
    }
}

/// A tail whose deploy was allowed and is under way.
async fn deploying() -> Bench {
    let bench = Bench::new();
    bench.fake.says(CHAT, "Done.");
    bench.write(vec![deploy()]).await;
    bench.needs(Reason::Deploy).await;
    bench.tails.resume(CHAT, true).await.unwrap();
    bench.until(|_| bench.fake.sent().len() == 1).await;
    bench
}

#[tokio::test]
async fn a_held_deploy_is_never_sent_again_without_a_new_permission() {
    // Paused by the button: the same turn is read to its end.
    let bench = deploying().await;
    bench.tails.pause(CHAT).await.unwrap();
    bench.fake.says(CHAT, "Released.");
    bench.fake.turn(CHAT);
    bench.tails.resume(CHAT, false).await.unwrap();
    bench.done().await;
    assert_eq!(bench.fake.sent().len(), 1);

    // The person wrote meanwhile: nobody knows what came of it.
    let bench = deploying().await;
    bench.tails.person_message(CHAT).await;
    bench.fake.says(CHAT, "Released.");
    bench.fake.turn(CHAT);
    bench.fake.says(CHAT, "Not released, as you asked.");
    bench.fake.turn(CHAT);
    bench.tails.resume(CHAT, false).await.unwrap();
    bench.needs(Reason::Deploy).await;
    assert_eq!(bench.fake.sent().len(), 1);
}

#[tokio::test]
async fn words_after_stop_are_not_taken_for_the_stopped_step() {
    let bench = Bench::new();
    bench.fake.says(CHAT, "Done.");
    bench.write(vec![Step::Commit {}, Step::Pr {}]).await;
    bench.until(|_| bench.fake.sent().len() == 1).await;
    bench.fake.reply(CHAT, TurnOutcome::Interrupted, "");
    bench.fake.turn(CHAT);
    bench
        .until(|tail| tail.reason == Some(Reason::AuthorStopped))
        .await;
    bench.tails.person_message(CHAT).await;
    bench.fake.says(CHAT, "Changed it.");
    bench.fake.says(CHAT, "Committed.");
    bench
        .fake
        .says(CHAT, "https://github.com/a/b/pull/7. Shall I merge it?");
    bench.fake.turn(CHAT);
    bench.done().await;
    let sent = bench.fake.sent();
    assert_eq!(sent.len(), 3);
    assert_eq!(sent[0], sent[1]);
}

#[tokio::test]
async fn a_commit_nobody_made_is_not_counted() {
    let bench = Bench::new();
    bench.fake.data().refused = true;
    bench.fake.says(CHAT, "Done.");
    bench.fake.says(CHAT, "You denied the command.");
    bench.write(vec![Step::Commit {}]).await;
    bench.needs(Reason::NotDone).await;
    bench.fake.data().refused = false;
    bench.fake.says(CHAT, "Committed.");
    bench.tails.resume(CHAT, false).await.unwrap();
    bench.done().await;

    // Claude Code runs no commands here at all.
    let bench = Bench::new();
    let mode = PermissionMode::WorkspaceWrite;
    {
        let mut data = bench.fake.data();
        data.sessions.get_mut(CHAT).unwrap().permission_mode = mode;
    }
    let start = |steps| bench.tails.start(CHAT, steps, When::AfterTurn, false);
    let refused = start(vec![Step::Commit {}]).await;
    assert_eq!(refused.unwrap_err(), ErrorCode::CommandsRefused);
    assert!(start(vec![check(), review(1)]).await.is_ok());
}

#[tokio::test]
async fn a_turn_that_failed_during_a_pause_is_not_taken_for_finished_work() {
    let bench = Bench::new();
    bench.write(vec![check()]).await;
    bench.tails.pause(CHAT).await.unwrap();
    bench.fake.reply(CHAT, TurnOutcome::Failed, "");
    bench.fake.turn(CHAT);
    bench.tails.resume(CHAT, false).await.unwrap();
    bench.needs(Reason::AuthorFailed).await;
}

#[tokio::test]
async fn stop_wins_over_a_continue_that_still_opens_the_chat() {
    let bench = Bench::new();
    bench.fake.says(CHAT, "Done.");
    bench.write(vec![deploy()]).await;
    bench.needs(Reason::Deploy).await;
    let opening = Arc::new(tokio::sync::Notify::new());
    bench.fake.data().opening = Some(opening.clone());
    let tails = bench.tails.clone();
    let approve = tokio::spawn(async move { tails.resume(CHAT, true).await });
    tokio::time::sleep(Duration::from_millis(50)).await;
    bench.tails.stop(CHAT).await.unwrap();
    bench.fake.data().opening = None;
    opening.notify_one();
    assert_eq!(approve.await.unwrap().unwrap_err(), ErrorCode::Busy);
    assert_eq!(bench.tails.get(CHAT).unwrap().state, TailState::Stopped);
    assert!(bench.fake.sent().is_empty());
}

#[tokio::test]
async fn an_interrupted_second_reading_is_not_skipped() {
    let bench = Bench::new();
    bench.fake.says(CHAT, "Done.");
    bench
        .fake
        .says("reviewer", "1. Rename it\nVERDICT: CHANGES");
    bench.fake.says(CHAT, "1. Fixed.");
    bench.write(vec![review(1)]).await;
    bench
        .until(|tail| tail.round == 2 && tail.activity == Some(Activity::Reviewing))
        .await;
    bench.tails.pause(CHAT).await.unwrap();
    bench.fake.says("reviewer", "VERDICT: APPROVED");
    bench.tails.resume(CHAT, false).await.unwrap();
    let tail = bench.done().await;
    assert_eq!(tail.reviews[0].state, ReviewState::Approved);
}

#[tokio::test]
async fn a_usage_limit_is_waited_out_in_the_same_chat() {
    let bench = Bench::new();
    bench.fake.data().limit = Some(Utc::now() + TimeDelta::seconds(1));
    bench.fake.reply(CHAT, TurnOutcome::Failed, "");
    bench.fake.says(CHAT, "Done.");
    bench.fake.data().checks = [Ok(None)].into();
    bench.write(vec![check()]).await;
    bench
        .until(|tail| tail.activity == Some(Activity::Limit) && tail.resumes_at.is_some())
        .await;
    let tail = bench.done().await;
    assert_eq!(tail.resumes_at, None);
    assert_eq!(bench.fake.sent().len(), 1);
}

#[tokio::test]
async fn after_a_restart_reading_repeats_and_an_unfinished_turn_asks() {
    let bench = Bench::new();
    bench.fake.says(CHAT, "Done.");
    bench.write(vec![check()]).await;
    bench
        .until(|tail| tail.activity == Some(Activity::Checking))
        .await;
    bench.fake.data().checks = [Ok(None)].into();
    let again = Bench {
        tails: Bench::tails(&bench.fake, &bench.root),
        fake: bench.fake.clone(),
        root: tempfile::tempdir().unwrap(),
    };
    again.tails.recover();
    again.done().await;

    let bench = Bench::new();
    bench.write(vec![check()]).await;
    let again = Bench {
        tails: Bench::tails(&bench.fake, &bench.root),
        fake: bench.fake.clone(),
        root: tempfile::tempdir().unwrap(),
    };
    again.tails.recover();
    again.needs(Reason::Restarted).await;
    assert!(again.fake.sent().is_empty());
}

#[tokio::test]
async fn unsuitable_steps_are_refused_before_anything_starts() {
    let bench = Bench::new();
    let start = |steps| bench.tails.start(CHAT, steps, When::AfterTurn, false);
    assert_eq!(start(vec![]).await.unwrap_err(), ErrorCode::Invalid);
    let twice = vec![Step::Pr {}, Step::Commit {}];
    assert_eq!(start(twice).await.unwrap_err(), ErrorCode::Invalid);
    let lines = Step::Check {
        command: "a\nb".into(),
    };
    assert_eq!(start(vec![lines]).await.unwrap_err(), ErrorCode::Invalid);
    let reviewer = Reviewer {
        harness: HarnessKind::Hermes,
        model: None,
        thinking_level: None,
    };
    let hermes = Step::Review {
        reviewers: vec![reviewer],
    };
    assert_eq!(
        start(vec![hermes]).await.unwrap_err(),
        ErrorCode::ReviewerUnsupported
    );
    bench.fake.data().git = false;
    assert_eq!(start(vec![review(1)]).await.unwrap_err(), ErrorCode::NoGit);
    assert!(bench.tails.get(CHAT).is_none());
}

#[test]
fn a_project_offers_steps_after_the_third_use_and_never_after_a_no() {
    let mut project = ProjectDocument::default();
    let steps = vec![check()];
    for _ in 0..2 {
        project.use_steps(&steps);
    }
    assert_eq!(project.offer(), None);
    project.use_steps(&steps);
    assert_eq!(project.offer(), Some(steps.clone()));
    let view = project.view("p", vec!["npm test".into(), "npm run lint".into()]);
    assert_eq!(view.checks, ["npm test", "npm run lint"]);
    project.muted.push(steps);
    assert_eq!(project.offer(), None);
}

#[test]
fn a_damaged_file_is_kept() {
    let root = tempfile::tempdir().unwrap();
    let folder = Folder::<ProjectDocument>::open(root.path().into()).unwrap();
    std::fs::write(root.path().join("p.json"), "{").unwrap();
    assert!(folder.load("p").is_none());
    folder.save("p", &ProjectDocument::default()).unwrap();
    assert!(folder.load("p").is_some());
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 2);
}

#[test]
fn the_wire_matches_the_contract() {
    let command: Command = serde_json::from_str(
        r#"{"op":"start","sessionId":"s","when":"after-turn","steps":[{"kind":"check","command":"npm test"},{"kind":"review","reviewers":[{"harness":"codex","model":{"provider":"openai","id":"m"},"thinkingLevel":"high"}]},{"kind":"commit"},{"kind":"pr"},{"kind":"deploy","text":"go"}]}"#,
    )
    .unwrap();
    let Command::Start { steps, .. } = command else {
        panic!("not a start");
    };
    assert!(valid(&steps));
    for command in [
        r#"{"op":"get","sessionId":"s"}"#,
        r#"{"op":"list"}"#,
        r#"{"op":"approve","sessionId":"s"}"#,
        r#"{"op":"project","workspaceId":"w"}"#,
        r#"{"op":"always","workspaceId":"w"}"#,
        r#"{"op":"mute","workspaceId":"w","steps":[{"kind":"pr"}]}"#,
    ] {
        serde_json::from_str::<Command>(command).unwrap();
    }
    let result = serde_json::to_value(CommandResult::Tail {
        session_id: "s".into(),
        tail: None,
    })
    .unwrap();
    assert_eq!(result, serde_json::json!({"type":"tail","sessionId":"s"}));
}
