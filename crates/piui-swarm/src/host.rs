//! What a swarm needs from the application around it.

use crate::model::{Access, Activity, Agent, Level, Problem, Recipe, SwarmError};
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;
use tokio::sync::watch;

pub type HostFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunRef {
    pub id: String,
    pub workspace_id: String,
}

/// Where the agents of a run change files.
#[derive(Clone, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Base {
    /// Nothing is changed.
    None,
    /// The project folder itself: one agent at a time.
    Folder,
    /// Every agent has its own copy of `commit`; `branch` collects the result.
    Copies { branch: String, commit: String },
}

#[derive(Clone, Debug)]
pub struct Launch {
    pub run: RunRef,
    pub attempt_id: String,
    pub session_id: String,
    pub title: String,
    pub level: Level,
    pub agent: Agent,
    /// What this agent needs; never more than `ceiling`.
    pub access: Access,
    /// The person's choice for the run.
    pub ceiling: Access,
    pub prompt: String,
    /// Run in an own copy of this commit instead of the project folder.
    pub copy: Option<String>,
    /// Put the diff from this commit to `copy` in front of the prompt.
    pub diff_from: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Outcome {
    Answer(String),
    /// The provider confirmed a usage limit.
    Limited(Option<Duration>),
    SignIn,
    /// The session never took the prompt.
    Unavailable(String),
    Failed(String),
    /// The prompt may have run and its end was not seen.
    Unknown,
    Stopped,
}

/// The attempt's side of a launch.
pub struct Signals {
    /// Turns true when the attempt must stop.
    pub stop: watch::Receiver<bool>,
    /// Call once the model produced anything.
    pub answered: Box<dyn FnOnce() + Send>,
    /// Call when what the agent is doing changes; never saved.
    pub activity: Box<dyn Fn(Activity) + Send + Sync>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Collected {
    /// `None`: the agent changed nothing.
    pub commit: Option<String>,
    pub files: u32,
}

/// Merge `commit` onto `tip` without moving the branch, then run the check
/// command there. Files are counted from `base`, where the run started.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MergeJob {
    pub base: String,
    pub tip: String,
    pub commit: String,
    pub title: String,
    pub check: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Merge {
    Ready {
        commit: String,
        files: u32,
    },
    Conflict(Vec<String>),
    /// The check command failed on the merged copy; the tail of its output.
    Rejected(String),
}

/// Every call may take long; none may be made while a lock is held.
pub trait SwarmHost: Send + Sync + 'static {
    /// Harness rules the recipe breaks on this computer.
    fn problems(
        &self,
        workspace_id: String,
        recipe: Recipe,
    ) -> HostFuture<Result<Vec<Problem>, SwarmError>>;
    fn open(&self, run: RunRef, access: Access) -> HostFuture<Result<Base, SwarmError>>;
    /// One native session from its start to its proven end.
    fn run(&self, launch: Launch, signals: Signals) -> HostFuture<Outcome>;
    /// Commits what the attempt changed in its copy. May be asked again after a restart.
    fn collect(
        &self,
        run: RunRef,
        attempt_id: String,
        base: String,
        title: String,
    ) -> HostFuture<Result<Collected, SwarmError>>;
    fn merge(&self, run: RunRef, job: MergeJob) -> HostFuture<Result<Merge, SwarmError>>;
    /// Moves the run's branch from `old` to `new` only if it still points at
    /// `old`; [`SwarmErrorCode::Conflict`] while a work tree stands on it.
    ///
    /// [`SwarmErrorCode::Conflict`]: crate::SwarmErrorCode::Conflict
    fn advance(&self, run: RunRef, old: String, new: String) -> HostFuture<Result<(), SwarmError>>;
    fn tip(&self, run: RunRef) -> HostFuture<Result<String, SwarmError>>;
    /// Drops the copy of a finished attempt.
    fn release(&self, run: RunRef, attempt_id: String) -> HostFuture<()>;
    /// Puts `base..tip` into the project folder, all or nothing.
    fn apply(&self, run: RunRef, base: String, tip: String) -> HostFuture<Result<(), SwarmError>>;
    /// Forgets the run's copies and sessions, and its branch while that is
    /// still at `discard`; without it the branch holds work and stays.
    fn forget(
        &self,
        run: RunRef,
        session_ids: Vec<String>,
        discard: Option<String>,
    ) -> HostFuture<()>;
    /// The start of a command line that runs one heavy command in the queue of
    /// all agents on this computer; `None` when there is no queue.
    fn queue(&self) -> Option<String> {
        None
    }
    /// Megabytes the computer can still give, when known.
    fn free_memory(&self) -> Option<u64>;
    /// Megabytes one more agent of this harness is expected to take.
    fn weight(&self, agent: &Agent) -> u64;
}
