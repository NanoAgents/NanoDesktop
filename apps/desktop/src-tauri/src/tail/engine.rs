//! Drives one tail per chat. The harness owns every turn; this only decides
//! what is sent next and when a person is needed.

use super::model::*;
use super::store::Folder;
use super::words;
use crate::session_links::broker::{ChildLaunch, HostFuture, LinksHost, SessionInfo};
use crate::session_links::model::{ErrorCode as HostError, LinkedChatState};
use crate::workspace_api::TurnState;
use chrono::{DateTime, TimeDelta, Utc};
use piui_runtime::workspace_runtime::{
    HarnessKind, PermissionMode, PromptMode, SessionStatus, TurnOutcome,
};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::sync::watch;

/// A queued message starts its turn a moment after the previous one ended.
const SETTLE: Duration = Duration::from_millis(if cfg!(test) { 20 } else { 1500 });
/// The wall clock is read this often: a timer alone stops while the computer sleeps.
const LOOK: Duration = Duration::from_millis(if cfg!(test) { 10 } else { 2000 });
const GRACE: TimeDelta = TimeDelta::seconds(if cfg!(test) { 0 } else { 30 });

/// The linked-chat seam plus what only a tail needs.
pub(crate) trait TailHost: LinksHost {
    /// Messages of the person that still wait for their turn.
    fn queued(&self, session_id: &str) -> bool;
    /// When the usage limit that stopped the last turn resets, if soon.
    fn limit(&self, session_id: &str) -> Option<DateTime<Utc>>;
    /// The person's last own message.
    fn task(&self, session_id: String) -> HostFuture<Option<String>>;
    /// Shows a reviewer under its chat; a tail works without it.
    fn adopt(&self, parent: String, child: String) -> HostFuture<()>;
    /// The chat's folder as one commit. `None` outside git or before the first commit.
    fn snapshot(&self, session_id: String) -> HostFuture<Result<Option<String>, ()>>;
    /// Where finished work began, when no snapshot was taken before it.
    fn work_base(&self, session_id: String) -> HostFuture<Option<String>>;
    /// Changed files and the patch between two snapshots.
    fn changes(
        &self,
        session_id: String,
        from: String,
        to: String,
    ) -> HostFuture<Result<(u32, String), ()>>;
    /// `Ok(None)`: passed. `Ok(Some(tail))`: failed, with the end of its output.
    fn check(&self, session_id: String, command: String) -> HostFuture<Result<Option<String>, ()>>;
}

type Notifier = Arc<dyn Fn(Changed) + Send + Sync>;

struct Entry {
    document: Document,
    /// Every person's action starts a new one; work of an older one is void.
    epoch: u64,
    task: Option<tokio::task::JoinHandle<()>>,
}

struct Inner {
    host: Arc<dyn TailHost>,
    store: Folder<Document>,
    entries: Mutex<HashMap<String, Entry>>,
    starting: Mutex<HashSet<String>>,
    notifier: Mutex<Option<Notifier>>,
}

#[derive(Clone)]
pub(crate) struct Tails {
    inner: Arc<Inner>,
}

/// How a drive begins.
enum Begin {
    /// The author's turn after this generation is awaited.
    Wait(u64),
    /// The author is asked to go on first.
    Continue,
    Steps,
}

/// The tail no longer belongs to this drive, or it stopped for a person.
struct Over;
type Go<T> = Result<T, Over>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn active(state: TailState) -> bool {
    matches!(
        state,
        TailState::Armed | TailState::Running | TailState::Paused | TailState::NeedsYou
    )
}

/// Agents that can be limited to reading.
fn reviews(harness: HarnessKind) -> bool {
    matches!(
        harness,
        HarnessKind::ClaudeCode | HarnessKind::Codex | HarnessKind::Pi | HarnessKind::Nano
    )
}

fn host_error(error: HostError) -> ErrorCode {
    match error {
        HostError::UnknownSession => ErrorCode::UnknownSession,
        HostError::NotAllowed => ErrorCode::NotAllowed,
        HostError::Busy => ErrorCode::Busy,
        _ => ErrorCode::Unavailable,
    }
}

impl Tails {
    pub(super) fn new(host: Arc<dyn TailHost>, store: Folder<Document>) -> Self {
        let entries = store
            .load_all()
            .into_iter()
            .map(|document| {
                (
                    document.tail.session_id.clone(),
                    Entry {
                        document,
                        epoch: 0,
                        task: None,
                    },
                )
            })
            .collect();
        Self {
            inner: Arc::new(Inner {
                host,
                store,
                entries: Mutex::new(entries),
                starting: Mutex::new(HashSet::new()),
                notifier: Mutex::new(None),
            }),
        }
    }

    pub(super) fn set_notifier(&self, notifier: Notifier) {
        *lock(&self.inner.notifier) = Some(notifier);
    }

    fn notify(&self, session_id: &str, tail: Option<Tail>) {
        let notifier = lock(&self.inner.notifier).clone();
        if let Some(notifier) = notifier {
            notifier(Changed {
                session_id: session_id.to_owned(),
                tail,
            });
        }
    }

    pub(super) fn get(&self, session_id: &str) -> Option<Tail> {
        lock(&self.inner.entries)
            .get(session_id)
            .map(|entry| entry.document.tail.clone())
    }

    pub(super) fn list(&self) -> Vec<Tail> {
        lock(&self.inner.entries)
            .values()
            .map(|entry| entry.document.tail.clone())
            .collect()
    }

    /// Changes the tail while `epoch` still owns it, saves and announces it.
    fn update(
        &self,
        session_id: &str,
        epoch: Option<u64>,
        change: impl FnOnce(&mut Document),
    ) -> Option<Document> {
        let document = {
            let mut entries = lock(&self.inner.entries);
            let entry = entries.get_mut(session_id)?;
            if epoch.is_some_and(|epoch| epoch != entry.epoch) {
                return None;
            }
            change(&mut entry.document);
            entry.document.tail.revision += 1;
            // A failed save only costs the state after a restart.
            let _ = self.inner.store.save(session_id, &entry.document);
            entry.document.clone()
        };
        self.notify(session_id, Some(document.tail.clone()));
        Some(document)
    }

    /// Ends the current drive and starts another one, or none.
    fn drive(&self, session_id: &str, begin: Option<Begin>) {
        let mut entries = lock(&self.inner.entries);
        let Some(entry) = entries.get_mut(session_id) else {
            return;
        };
        entry.epoch += 1;
        if let Some(task) = entry.task.take() {
            task.abort();
        }
        if let Some(begin) = begin {
            let drive = Drive {
                tails: self.clone(),
                session_id: session_id.to_owned(),
                epoch: entry.epoch,
            };
            entry.task = Some(tokio::spawn(async move {
                let _ = drive.run(begin).await;
            }));
        }
    }

    pub(super) async fn start(
        &self,
        session_id: &str,
        steps: Vec<Step>,
        when: When,
    ) -> Result<Tail, ErrorCode> {
        if !valid(&steps) {
            return Err(ErrorCode::Invalid);
        }
        if !lock(&self.inner.starting).insert(session_id.to_owned()) {
            return Err(ErrorCode::Busy);
        }
        let result = self.admit(session_id, steps, when).await;
        lock(&self.inner.starting).remove(session_id);
        result
    }

    async fn admit(
        &self,
        session_id: &str,
        steps: Vec<Step>,
        when: When,
    ) -> Result<Tail, ErrorCode> {
        let host = &self.inner.host;
        let info = host.session(session_id).map_err(host_error)?;
        if !info.allowed || self.reviewer_of(session_id).is_some() {
            return Err(ErrorCode::NotAllowed);
        }
        if self
            .get(session_id)
            .is_some_and(|tail| matches!(tail.state, TailState::Armed | TailState::Running))
        {
            return Err(ErrorCode::Busy);
        }
        let reviewers = steps
            .iter()
            .find_map(|step| match step {
                Step::Review { reviewers } => Some(reviewers.clone()),
                _ => None,
            })
            .unwrap_or_default();
        if reviewers.iter().any(|reviewer| !reviews(reviewer.harness)) {
            return Err(ErrorCode::ReviewerUnsupported);
        }
        if when == When::Now
            && !matches!(info.state, LinkedChatState::Idle | LinkedChatState::Closed)
        {
            return Err(ErrorCode::Busy);
        }
        let now = host.snapshot(session_id.to_owned()).await;
        // Outside git a command still runs; a review has nothing to read.
        if !reviewers.is_empty() && !matches!(now, Ok(Some(_))) {
            return Err(ErrorCode::NoGit);
        }
        host.ensure_live(session_id.to_owned())
            .await
            .map_err(host_error)?;
        let generation = self.generation(session_id)?;
        let document = Document {
            tail: Tail {
                session_id: session_id.to_owned(),
                revision: self.get(session_id).map_or(1, |tail| tail.revision + 1),
                state: match when {
                    When::AfterTurn => TailState::Armed,
                    When::Now => TailState::Running,
                },
                steps,
                step: 0,
                round: 1,
                activity: (when == When::AfterTurn).then_some(Activity::Author),
                reason: None,
                reviews: reviewers
                    .into_iter()
                    .map(|reviewer| Review {
                        reviewer,
                        session_id: None,
                        state: ReviewState::Waiting,
                        text: None,
                    })
                    .collect(),
                check: None,
                changed_files: None,
                url: None,
                resumes_at: None,
                started_at: Utc::now(),
                ended_at: None,
            },
            base: match (when, now) {
                (When::AfterTurn, Ok(base)) => base,
                (When::Now, Ok(Some(_))) => host.work_base(session_id.to_owned()).await,
                _ => None,
            },
            reviewed: None,
            author: None,
            check_fixes: 0,
            deploy_approved: false,
        };
        self.inner
            .store
            .save(session_id, &document)
            .map_err(|_| ErrorCode::Io)?;
        let tail = document.tail.clone();
        {
            let mut entries = lock(&self.inner.entries);
            let entry = entries.entry(session_id.to_owned()).or_insert(Entry {
                document: document.clone(),
                epoch: 0,
                task: None,
            });
            entry.document = document;
        }
        self.notify(session_id, Some(tail.clone()));
        self.drive(
            session_id,
            Some(match when {
                When::AfterTurn => Begin::Wait(generation),
                When::Now => Begin::Steps,
            }),
        );
        Ok(tail)
    }

    fn generation(&self, session_id: &str) -> Result<u64, ErrorCode> {
        let turns = self.inner.host.turns(session_id).map_err(host_error)?;
        let generation = turns.borrow().generation;
        Ok(generation)
    }

    /// The chat whose tail started this reviewer.
    fn reviewer_of(&self, session_id: &str) -> Option<String> {
        lock(&self.inner.entries)
            .values()
            .find(|entry| {
                entry
                    .document
                    .tail
                    .reviews
                    .iter()
                    .any(|review| review.session_id.as_deref() == Some(session_id))
            })
            .map(|entry| entry.document.tail.session_id.clone())
    }

    /// Reviewers that still read are stopped; they start over later.
    async fn stop_reviewers(&self, session_id: &str) {
        let Some(tail) = self.get(session_id) else {
            return;
        };
        for review in tail.reviews {
            if review.state == ReviewState::Running
                && let Some(reviewer) = review.session_id
            {
                self.inner.host.close(reviewer).await;
            }
        }
        self.update(session_id, None, |document| {
            for review in &mut document.tail.reviews {
                if review.state == ReviewState::Running {
                    review.state = ReviewState::Waiting;
                    review.session_id = None;
                }
            }
        });
    }

    async fn halt(&self, session_id: &str, change: impl FnOnce(&mut Tail)) -> Option<Tail> {
        self.drive(session_id, None);
        self.update(session_id, None, |document| {
            let tail = &mut document.tail;
            if tail.activity != Some(Activity::Limit) {
                document.author = tail.activity.filter(|activity| {
                    matches!(
                        activity,
                        Activity::Author | Activity::Fixing | Activity::Finishing
                    )
                });
            }
            tail.activity = None;
            tail.resumes_at = None;
            tail.reason = None;
            change(tail);
        })?;
        self.stop_reviewers(session_id).await;
        self.get(session_id)
    }

    pub(super) async fn pause(&self, session_id: &str) -> Result<Tail, ErrorCode> {
        let tail = self.get(session_id).ok_or(ErrorCode::UnknownSession)?;
        if !matches!(tail.state, TailState::Armed | TailState::Running) {
            return Ok(tail);
        }
        self.halt(session_id, |tail| tail.state = TailState::Paused)
            .await
            .ok_or(ErrorCode::UnknownSession)
    }

    pub(super) async fn stop(&self, session_id: &str) -> Result<Tail, ErrorCode> {
        let tail = self.get(session_id).ok_or(ErrorCode::UnknownSession)?;
        if !active(tail.state) {
            return Ok(tail);
        }
        self.halt(session_id, |tail| {
            tail.state = TailState::Stopped;
            tail.ended_at = Some(Utc::now());
        })
        .await
        .ok_or(ErrorCode::UnknownSession)
    }

    pub(super) fn dismiss(&self, session_id: &str) -> Result<(), ErrorCode> {
        {
            let mut entries = lock(&self.inner.entries);
            match entries.get(session_id) {
                Some(entry) if active(entry.document.tail.state) => return Err(ErrorCode::Busy),
                Some(_) => {}
                None => return Ok(()),
            }
            self.inner
                .store
                .forget(session_id)
                .map_err(|_| ErrorCode::Io)?;
            entries.remove(session_id);
        }
        self.notify(session_id, None);
        Ok(())
    }

    pub(super) async fn resume(&self, session_id: &str, approve: bool) -> Result<Tail, ErrorCode> {
        let (state, reason, author) = {
            let entries = lock(&self.inner.entries);
            let document = &entries
                .get(session_id)
                .ok_or(ErrorCode::UnknownSession)?
                .document;
            (document.tail.state, document.tail.reason, document.author)
        };
        if !matches!(state, TailState::Paused | TailState::NeedsYou) {
            return Err(ErrorCode::Invalid);
        }
        if approve != (reason == Some(Reason::Deploy)) {
            return Err(ErrorCode::Invalid);
        }
        let host = &self.inner.host;
        host.ensure_live(session_id.to_owned())
            .await
            .map_err(host_error)?;
        let info = host.session(session_id).map_err(host_error)?;
        let running = matches!(
            info.state,
            LinkedChatState::Running | LinkedChatState::Starting
        ) || host.queued(session_id);
        let cut = matches!(
            reason,
            Some(Reason::AuthorFailed | Reason::AuthorStopped | Reason::Restarted)
        );
        let begin = if running {
            // Whatever the author does now ends first.
            Begin::Wait(self.generation(session_id)?)
        } else if author.is_some() && cut {
            Begin::Continue
        } else {
            Begin::Steps
        };
        let tail = self
            .update(session_id, None, |document| {
                let tail = &mut document.tail;
                match reason {
                    Some(Reason::CheckFailed) => document.check_fixes = 0,
                    // The person takes the work as it is.
                    Some(Reason::RemarksLeft) => {
                        tail.step += 1;
                        tail.round = 1;
                    }
                    Some(Reason::ReviewFailed) => {
                        for review in &mut tail.reviews {
                            if review.state == ReviewState::Failed {
                                review.state = ReviewState::Waiting;
                                review.session_id = None;
                            }
                        }
                    }
                    Some(Reason::Deploy) => document.deploy_approved = true,
                    // The finishing step was answered; the person moves on.
                    Some(Reason::Question) if author == Some(Activity::Finishing) && !running => {
                        tail.step += 1;
                    }
                    _ => {}
                }
                tail.state = TailState::Running;
                tail.reason = None;
                tail.activity =
                    (!matches!(begin, Begin::Steps)).then_some(author.unwrap_or(Activity::Fixing));
            })
            .ok_or(ErrorCode::UnknownSession)?
            .tail;
        self.drive(session_id, Some(begin));
        Ok(tail)
    }

    /// The person wrote to the chat. Their words answer a waiting tail and
    /// hold one that is at work.
    pub(crate) async fn person_message(&self, session_id: &str) {
        let Some((tail, author)) = lock(&self.inner.entries)
            .get(session_id)
            .map(|entry| (entry.document.tail.clone(), entry.document.author))
        else {
            return;
        };
        match (tail.state, tail.reason) {
            (TailState::Running, _) => {
                self.halt(session_id, |tail| tail.state = TailState::Paused)
                    .await;
            }
            (
                TailState::NeedsYou | TailState::Paused,
                Some(
                    Reason::Question
                    | Reason::NothingChanged
                    | Reason::AuthorFailed
                    | Reason::AuthorStopped
                    | Reason::Restarted,
                ),
            ) => {
                let Ok(generation) = self.generation(session_id) else {
                    return;
                };
                self.update(session_id, None, |document| {
                    let activity = author.unwrap_or(Activity::Author);
                    document.tail.state = if activity == Activity::Author {
                        TailState::Armed
                    } else {
                        TailState::Running
                    };
                    document.tail.activity = Some(activity);
                    document.tail.reason = None;
                });
                self.drive(session_id, Some(Begin::Wait(generation)));
            }
            _ => {}
        }
    }

    pub(crate) async fn session_deleted(&self, session_id: &str) {
        self.drive(session_id, None);
        self.stop_reviewers(session_id).await;
        if lock(&self.inner.entries).remove(session_id).is_some() {
            let _ = self.inner.store.forget(session_id);
            self.notify(session_id, None);
        }
    }

    /// After a start of the application: a check or a review changed nothing
    /// and repeats; whether the author's turn was finished is unknown.
    pub(super) fn recover(&self) {
        let cut: Vec<(String, bool)> = lock(&self.inner.entries)
            .iter()
            .filter(|(_, entry)| {
                matches!(
                    entry.document.tail.state,
                    TailState::Armed | TailState::Running
                )
            })
            .map(|(id, entry)| {
                let reads = matches!(
                    entry.document.tail.activity,
                    None | Some(Activity::Checking | Activity::Reviewing)
                );
                (id.clone(), reads)
            })
            .collect();
        for (id, reads) in cut {
            self.update(&id, None, |document| {
                let tail = &mut document.tail;
                for review in &mut tail.reviews {
                    if review.state == ReviewState::Running {
                        review.state = ReviewState::Waiting;
                        review.session_id = None;
                    }
                }
                if !reads {
                    if tail.activity != Some(Activity::Limit) {
                        document.author = tail.activity;
                    }
                    tail.state = TailState::NeedsYou;
                    tail.reason = Some(Reason::Restarted);
                    tail.activity = None;
                    tail.resumes_at = None;
                }
            });
            if reads {
                self.drive(&id, Some(Begin::Steps));
            }
        }
    }
}

/// How a turn ended.
enum Turn {
    Answer(String),
    Interrupted,
    Failed,
    Unavailable,
}

/// One stretch of work between two decisions of the person.
#[derive(Clone)]
struct Drive {
    tails: Tails,
    session_id: String,
    epoch: u64,
}

impl Drive {
    fn host(&self) -> &Arc<dyn TailHost> {
        &self.tails.inner.host
    }

    fn update(&self, change: impl FnOnce(&mut Document)) -> Go<Document> {
        self.tails
            .update(&self.session_id, Some(self.epoch), change)
            .ok_or(Over)
    }

    fn document(&self) -> Go<Document> {
        lock(&self.tails.inner.entries)
            .get(&self.session_id)
            .filter(|entry| entry.epoch == self.epoch)
            .map(|entry| entry.document.clone())
            .ok_or(Over)
    }

    fn doing(&self, activity: Activity) -> Go<Document> {
        self.update(|document| {
            document.tail.state = TailState::Running;
            document.tail.activity = Some(activity);
        })
    }

    fn ask<T>(&self, reason: Reason) -> Go<T> {
        self.update(|document| {
            let tail = &mut document.tail;
            if tail.activity != Some(Activity::Limit) {
                document.author = tail.activity.filter(|activity| {
                    matches!(
                        activity,
                        Activity::Author | Activity::Fixing | Activity::Finishing
                    )
                });
            }
            tail.activity = None;
            tail.resumes_at = None;
            // Stop pressed in the chat is a decision, not a problem.
            tail.state = if reason == Reason::AuthorStopped {
                TailState::Paused
            } else {
                TailState::NeedsYou
            };
            tail.reason = Some(reason);
        })?;
        Err(Over)
    }

    async fn run(&self, begin: Begin) -> Go<()> {
        let mut waiting = match begin {
            Begin::Wait(generation) => Some(generation),
            Begin::Continue => Some(self.tell(words::CONTINUE.to_owned()).await?),
            Begin::Steps => None,
        };
        loop {
            if let Some(generation) = waiting.take() {
                self.author(generation).await?;
            }
            let document = self.document()?;
            let Some(step) = document.tail.steps.get(document.tail.step).cloned() else {
                self.close_reviewers(&document.tail).await;
                self.update(|document| {
                    document.tail.state = TailState::Done;
                    document.tail.activity = None;
                    document.tail.ended_at = Some(Utc::now());
                })?;
                return Ok(());
            };
            waiting = match step {
                Step::Check { command } => self.check(command).await?,
                Step::Review { .. } => self.review().await?,
                Step::Commit {} => {
                    self.doing(Activity::Finishing)?;
                    Some(self.tell(words::COMMIT.to_owned()).await?)
                }
                Step::Pr {} => {
                    self.doing(Activity::Finishing)?;
                    Some(self.tell(words::PR.to_owned()).await?)
                }
                Step::Deploy { .. } if !document.deploy_approved => {
                    return self.ask(Reason::Deploy);
                }
                Step::Deploy { text } => {
                    self.doing(Activity::Finishing)?;
                    Some(self.tell(words::deploy(&text)).await?)
                }
            };
        }
    }

    /// Sends the author a message; the turn to wait for follows the returned
    /// generation. The send itself outlives a pause: it is never cut halfway.
    async fn tell(&self, text: String) -> Go<u64> {
        match send(self.host(), &self.session_id, text).await {
            Ok(generation) => {
                self.document()?;
                Ok(generation)
            }
            Err(()) => self.ask(Reason::Unavailable),
        }
    }

    /// Waits for the author's turn and moves past what it was doing.
    async fn author(&self, generation: u64) -> Go<()> {
        let activity = self.document()?.tail.activity.unwrap_or(Activity::Fixing);
        let turn = finished(self.host(), &self.session_id, generation, |reset| {
            let _ = self.update(|document| {
                if reset.is_some() {
                    document.author = document.tail.activity;
                }
                document.tail.resumes_at = reset;
                document.tail.activity = Some(if reset.is_some() {
                    Activity::Limit
                } else {
                    activity
                });
            });
        })
        .await;
        let answer = match turn {
            Turn::Answer(answer) => answer,
            Turn::Interrupted => return self.ask(Reason::AuthorStopped),
            Turn::Failed => return self.ask(Reason::AuthorFailed),
            Turn::Unavailable => return self.ask(Reason::Unavailable),
        };
        if words::asks(&answer) {
            return self.ask(Reason::Question);
        }
        match activity {
            Activity::Author => {
                if self.changed().await? == Some(0) {
                    return self.ask(Reason::NothingChanged);
                }
                self.update(|document| {
                    document.tail.state = TailState::Running;
                    document.tail.activity = None;
                })?;
            }
            Activity::Finishing => {
                let document = self.document()?;
                let url = words::request_url(&answer);
                if matches!(
                    document.tail.steps.get(document.tail.step),
                    Some(Step::Pr {})
                ) && url.is_none()
                {
                    return self.ask(Reason::AuthorFailed);
                }
                self.update(|document| {
                    document.tail.activity = None;
                    document.tail.step += 1;
                    if url.is_some() {
                        document.tail.url = url;
                    }
                })?;
            }
            _ => {
                self.update(|document| document.tail.activity = None)?;
            }
        }
        Ok(())
    }

    /// Files changed since the base; `None` where git cannot tell.
    async fn changed(&self) -> Go<Option<u32>> {
        let Some(base) = self.document()?.base else {
            return Ok(None);
        };
        let id = self.session_id.clone();
        let Ok(Some(now)) = self.host().snapshot(id.clone()).await else {
            return Ok(None);
        };
        let Ok((files, _)) = self.host().changes(id, base, now).await else {
            return Ok(None);
        };
        self.update(|document| document.tail.changed_files = Some(files))?;
        Ok(Some(files))
    }

    async fn check(&self, command: String) -> Go<Option<u64>> {
        self.doing(Activity::Checking)?;
        let result = self
            .host()
            .check(self.session_id.clone(), command.clone())
            .await;
        let Ok(output) = result else {
            return self.ask(Reason::CheckUnavailable);
        };
        let Some(output) = output else {
            self.update(|document| {
                document.tail.check = Some(CheckResult {
                    ok: true,
                    output: None,
                });
                document.tail.step += 1;
                document.tail.activity = None;
                document.check_fixes = 0;
            })?;
            return Ok(None);
        };
        let document = self.update(|document| {
            document.tail.check = Some(CheckResult {
                ok: false,
                output: Some(output.clone()),
            });
        })?;
        if document.check_fixes >= MAX_ROUNDS {
            return self.ask(Reason::CheckFailed);
        }
        self.update(|document| document.check_fixes += 1)?;
        self.doing(Activity::Fixing)?;
        self.tell(words::check_failed(&command, &output))
            .await
            .map(Some)
    }

    async fn review(&self) -> Go<Option<u64>> {
        let document = self.document()?;
        let id = self.session_id.clone();
        let (Some(base), Ok(Some(now))) = (
            document.base.clone(),
            self.host().snapshot(id.clone()).await,
        ) else {
            return self.ask(Reason::ReviewFailed);
        };
        let Ok((files, diff)) = self
            .host()
            .changes(id.clone(), base.clone(), now.clone())
            .await
        else {
            return self.ask(Reason::ReviewFailed);
        };
        self.update(|document| document.tail.changed_files = Some(files))?;
        if files == 0 {
            return self.ask(Reason::NothingChanged);
        }
        // The author changed nothing after the remarks: it rejected them all,
        // and its reasons are in the chat.
        if document.tail.round > 1 && document.reviewed.as_deref() == Some(now.as_str()) {
            self.update(|document| {
                document.tail.step += 1;
                document.tail.round = 1;
                document.tail.activity = None;
            })?;
            return Ok(None);
        }
        let answer = self
            .host()
            .last_answer(id.clone())
            .await
            .ok()
            .flatten()
            .map(|(_, text)| text)
            .unwrap_or_default();
        let task = self.host().task(id.clone()).await.unwrap_or_default();
        let parent = match self.host().session(&id) {
            Ok(parent) => parent,
            Err(_) => return self.ask(Reason::Unavailable),
        };
        self.doing(Activity::Reviewing)?;
        self.update(|document| document.reviewed = Some(now.clone()))?;
        // Dropped with this drive, and the reviewers' waits with it.
        let mut work = tokio::task::JoinSet::new();
        for (index, review) in document.tail.reviews.into_iter().enumerate() {
            if matches!(review.state, ReviewState::Approved | ReviewState::Failed) {
                continue;
            }
            let prompt = if review.session_id.is_some() {
                words::review_again(&answer, &diff)
            } else {
                words::review(&task, &diff)
            };
            let (drive, parent) = (self.clone(), parent.clone());
            work.spawn(async move { drive.read(index, review, prompt, &parent).await });
        }
        while let Some(result) = work.join_next().await {
            result.unwrap_or(Err(Over))?;
        }
        let document = self.document()?;
        let states = |state: ReviewState| {
            document
                .tail
                .reviews
                .iter()
                .filter(move |review| review.state == state)
        };
        if states(ReviewState::Failed).next().is_some() {
            return self.ask(Reason::ReviewFailed);
        }
        let remarks: Vec<Review> = states(ReviewState::Remarks).cloned().collect();
        if remarks.is_empty() {
            self.update(|document| {
                document.tail.step += 1;
                document.tail.round = 1;
                document.tail.activity = None;
            })?;
            return Ok(None);
        }
        if document.tail.round >= MAX_ROUNDS {
            return self.ask(Reason::RemarksLeft);
        }
        self.update(|document| {
            document.tail.round += 1;
            // A fix can break the check, so it runs again first.
            document.tail.step = 0;
            document.check_fixes = 0;
        })?;
        self.doing(Activity::Fixing)?;
        self.tell(words::remarks(&remarks)).await.map(Some)
    }

    /// One reviewer reads the change to its verdict.
    async fn read(
        &self,
        index: usize,
        review: Review,
        prompt: String,
        parent: &SessionInfo,
    ) -> Go<()> {
        let set = |state: ReviewState, reviewer: Option<String>, text: Option<String>| {
            self.update(|document| {
                if let Some(review) = document.tail.reviews.get_mut(index) {
                    review.state = state;
                    if reviewer.is_some() {
                        review.session_id = reviewer;
                    }
                    if text.is_some() {
                        review.text = text;
                    }
                }
            })
            .map(|_| ())
        };
        let known = review.session_id.clone();
        let id = known
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        // Known before it starts, so a pause can close it.
        set(ReviewState::Running, Some(id.clone()), None)?;
        let live = if known.is_some() {
            self.host().ensure_live(id.clone()).await
        } else {
            let launch = ChildLaunch {
                session_id: id.clone(),
                parent_session_id: parent.id.clone(),
                workspace_id: parent.workspace_id.clone(),
                title: format!("Review {}: {}", index + 1, parent.title)
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(80)
                    .collect(),
                harness: review.reviewer.harness,
                model: review.reviewer.workspace_model(),
                thinking_level: review.reviewer.thinking_level.clone(),
                permission_mode: PermissionMode::ReadOnly,
                network_access: false,
            };
            // A start cut halfway would leave a process nobody owns.
            let host = Arc::clone(self.host());
            let tails = self.tails.clone();
            let (session_id, epoch) = (self.session_id.clone(), self.epoch);
            tokio::spawn(async move {
                let id = launch.session_id.clone();
                host.launch(launch).await?;
                let owned = lock(&tails.inner.entries)
                    .get(&session_id)
                    .is_some_and(|entry| entry.epoch == epoch);
                if owned {
                    host.adopt(session_id, id).await;
                    Ok(())
                } else {
                    host.close(id).await;
                    Err(HostError::Unavailable)
                }
            })
            .await
            .unwrap_or(Err(HostError::Unavailable))
        };
        if live.is_err() {
            return set(ReviewState::Failed, None, None);
        }
        let Ok(generation) = send(self.host(), &id, prompt).await else {
            return set(ReviewState::Failed, None, None);
        };
        let turn = finished(self.host(), &id, generation, |_| {}).await;
        let Turn::Answer(answer) = turn else {
            return set(ReviewState::Failed, None, None);
        };
        let text = words::without_verdict(&answer);
        let state = match words::verdict(&answer) {
            Some(true) => ReviewState::Approved,
            Some(false) => ReviewState::Remarks,
            // Without a verdict the author judges the words themselves.
            None if text.trim().is_empty() => ReviewState::Failed,
            None => ReviewState::Remarks,
        };
        set(state, None, Some(words::short(&text)))
    }

    async fn close_reviewers(&self, tail: &Tail) {
        for review in &tail.reviews {
            if let Some(id) = &review.session_id {
                self.host().close(id.clone()).await;
            }
        }
    }
}

/// Sends in a task of its own and returns the generation before the turn.
async fn send(host: &Arc<dyn TailHost>, session_id: &str, text: String) -> Result<u64, ()> {
    let generation = host.turns(session_id).map_err(|_| ())?.borrow().generation;
    let host = Arc::clone(host);
    let id = session_id.to_owned();
    tokio::spawn(async move { host.send(id, text, PromptMode::Prompt).await })
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
    Ok(generation)
}

/// Waits for the turn after `generation` and everything queued behind it. A
/// usage limit that resets soon is waited out in the same chat; `limited`
/// hears its time and then `None`.
async fn finished(
    host: &Arc<dyn TailHost>,
    session_id: &str,
    mut generation: u64,
    limited: impl Fn(Option<DateTime<Utc>>),
) -> Turn {
    let Ok(mut turns) = host.turns(session_id) else {
        return Turn::Unavailable;
    };
    let dead =
        |turn: &TurnState| matches!(turn.status, SessionStatus::Failed | SessionStatus::Closed);
    loop {
        let settled = settle(host, session_id, &mut turns, generation).await;
        let Some(turn) = settled else {
            return Turn::Failed;
        };
        match turn.outcome {
            Some(TurnOutcome::Succeeded) => {
                return match host.last_answer(session_id.to_owned()).await {
                    Ok(answer) => Turn::Answer(answer.map(|(_, text)| text).unwrap_or_default()),
                    Err(_) => Turn::Unavailable,
                };
            }
            Some(TurnOutcome::Interrupted) => return Turn::Interrupted,
            _ => {}
        }
        let Some(reset) = host.limit(session_id) else {
            return Turn::Failed;
        };
        limited(Some(reset));
        generation = turn.generation;
        while Utc::now() < reset + GRACE {
            tokio::time::sleep(LOOK).await;
            let now = *turns.borrow();
            if dead(&now) {
                return Turn::Failed;
            }
            // Someone went on already.
            if now.generation > generation || now.status == SessionStatus::Running {
                break;
            }
        }
        let now = *turns.borrow();
        if now.generation == generation && now.status != SessionStatus::Running {
            match send(host, session_id, words::CONTINUE.to_owned()).await {
                Ok(before) => generation = before,
                Err(()) => return Turn::Unavailable,
            }
        }
        limited(None);
    }
}

/// The last turn once the chat is quiet; `None`: its process ended.
async fn settle(
    host: &Arc<dyn TailHost>,
    session_id: &str,
    turns: &mut watch::Receiver<TurnState>,
    generation: u64,
) -> Option<TurnState> {
    let dead =
        |turn: &TurnState| matches!(turn.status, SessionStatus::Failed | SessionStatus::Closed);
    let mut seen = *turns
        .wait_for(|turn| turn.generation > generation || dead(turn))
        .await
        .ok()?;
    if seen.generation <= generation {
        return None;
    }
    loop {
        tokio::time::sleep(SETTLE).await;
        let now = *turns.borrow();
        if dead(&now) {
            return (now.generation > generation).then_some(now);
        }
        if now.generation == seen.generation
            && now.status == SessionStatus::Idle
            && !host.queued(session_id)
        {
            return Some(now);
        }
        seen = now;
    }
}
