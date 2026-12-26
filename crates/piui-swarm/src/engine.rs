//! One task per run that owns its state, and the service in front of them.

use crate::host::{
    Base, Collected, HostFuture, Launch, Merge, MergeJob, Outcome, RunRef, Signals, SwarmHost,
};
use crate::journal::Journal;
use crate::model::{
    Access, Activity, ActivityItem, Agent, AttemptOutcome, Block, Command, Level, MAX_CONCURRENT,
    MAX_FEED, MAX_TASKS, OnLimit, PauseReason, ProblemCode, Recipe, Reply, Row, RowFact, RunView,
    SwarmError, SwarmErrorCode, bounded, rows_problems,
};
use crate::prompt::{self, Checks, Finished, FollowUp, NewTask, Verdict};
use crate::shares::{self, Candidate};
use crate::sources::Sources;
use crate::state::{Attempt, End, Event, Phase, RunState, Stage, Standing, Task};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::{Instant, MissedTickBehavior};
use uuid::Uuid;

/// Called with the run, its project and its revision after a change.
pub type ChangeNotifier = Arc<dyn Fn(&str, &str, u64) + Send + Sync>;
/// Called with the run, its project and the agents that do something else now.
pub type ActivityNotifier = Arc<dyn Fn(&str, &str, Vec<ActivityItem>) + Send + Sync>;

const BEAT: Duration = Duration::from_millis(250);
/// Beats between two reports of what the agents do.
const ACTIVITY_BEATS: u32 = 2;
const FEED_PAGE: u32 = 50;
/// Waves a lead may plan: the first and two more.
const MAX_WAVES: u32 = 3;
const LEAD_TRIES: u32 = 3;
const REVIEW_TRIES: u32 = 2;
const CONFLICT_TRIES: u32 = 3;
const MERGE_TRIES: u32 = 3;
/// Starts in a row a row may fail before it is set aside.
const START_TRIES: u32 = 3;
/// Launches a run may spend beyond what its tasks can need.
const SPARE_LAUNCHES: usize = 60;
/// Memory left to everything else.
const RESERVE_MB: u64 = 1500;
/// An agent takes its memory over this time after its start.
const SETTLING: Duration = Duration::from_secs(20);

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

const fn refused(code: SwarmErrorCode) -> SwarmError {
    SwarmError::new(code)
}

enum Act {
    Pause,
    Resume,
    Stop,
    Retry(Option<Vec<String>>),
    Concurrent(u32),
    Rows(Level, Vec<Row>),
    Applied(String),
    Say(String),
}

/// What the current lead attempt was asked for.
#[derive(Clone, Copy)]
enum Ask {
    Plan,
    Sum,
    Follow,
}

enum Msg {
    View(oneshot::Sender<RunView>),
    State(oneshot::Sender<RunState>),
    Act(Act, oneshot::Sender<Result<(), SwarmError>>),
    Opened(Result<Base, SwarmError>),
    Answered(String),
    Doing(String, Activity),
    Ended(String, Outcome),
    Collected(String, Result<Collected, SwarmError>),
    Merged(String, String, Result<Merge, SwarmError>),
    Advanced(Result<(), SwarmError>),
    Tip(Result<String, SwarmError>),
}

struct Shared {
    host: Arc<dyn SwarmHost>,
    journal: Journal,
    sources: Mutex<Sources>,
    runs: Mutex<HashMap<String, mpsc::UnboundedSender<Msg>>>,
    notifier: Mutex<Option<ChangeNotifier>>,
    activity_notifier: Mutex<Option<ActivityNotifier>>,
}

#[derive(Clone)]
pub struct SwarmService {
    shared: Arc<Shared>,
}

impl SwarmService {
    /// Opens the service over `journal`. Runs an earlier process left at work
    /// become paused; the person continues them.
    ///
    /// # Errors
    ///
    /// The journal cannot be read.
    pub fn open(host: Arc<dyn SwarmHost>, journal: Journal) -> Result<Self, SwarmError> {
        let service = Self {
            shared: Arc::new(Shared {
                host,
                journal,
                sources: Mutex::default(),
                runs: Mutex::default(),
                notifier: Mutex::default(),
                activity_notifier: Mutex::default(),
            }),
        };
        for run in service.shared.journal.runs(None)? {
            use crate::model::RunStatus::{Planning, Summing, Working};
            if matches!(run.status, Planning | Working | Summing) {
                // A damaged run must not keep the others from opening.
                let _ = service.shared.load(&run.id);
            }
        }
        Ok(service)
    }

    pub fn set_notifier(&self, notifier: ChangeNotifier) {
        *lock(&self.shared.notifier) = Some(notifier);
    }

    pub fn set_activity_notifier(&self, notifier: ActivityNotifier) {
        *lock(&self.shared.activity_notifier) = Some(notifier);
    }

    /// Whether an agent of any run is at work.
    #[must_use]
    pub fn active(&self) -> bool {
        !lock(&self.shared.runs).is_empty()
    }

    /// Answers one command of the interface.
    ///
    /// # Errors
    ///
    /// The command was refused and changed nothing.
    pub async fn handle(&self, command: Command) -> Result<Reply, SwarmError> {
        let shared = &self.shared;
        match command {
            Command::Recipes => Ok(Reply::Recipes {
                recipes: shared.journal.recipes()?,
            }),
            Command::SaveRecipe { id, name, recipe } => {
                let name = name.trim();
                if name.is_empty() || name.chars().count() > 120 || !recipe.problems().is_empty() {
                    return Err(refused(SwarmErrorCode::InvalidArgument));
                }
                let id = id.unwrap_or_else(|| Uuid::new_v4().to_string());
                shared.journal.save_recipe(&id, name, &recipe, &now())?;
                Ok(Reply::Recipes {
                    recipes: shared.journal.recipes()?,
                })
            }
            Command::DeleteRecipe { id } => {
                shared.journal.delete_recipe(&id)?;
                Ok(Reply::Recipes {
                    recipes: shared.journal.recipes()?,
                })
            }
            Command::Check {
                workspace_id,
                recipe,
            } => {
                let mut problems = recipe.problems();
                problems.extend(shared.host.problems(workspace_id, recipe).await?);
                Ok(Reply::Check { problems })
            }
            Command::Start {
                workspace_id,
                recipe,
                goal,
                items,
                title,
            } => {
                let run_id = self
                    .start(workspace_id, recipe, &goal, items, title)
                    .await?;
                self.view(&run_id).await
            }
            Command::Runs { workspace_id } => Ok(Reply::Runs {
                runs: shared.journal.runs(workspace_id.as_deref())?,
            }),
            Command::Run { run_id } => self.view(&run_id).await,
            Command::Task { run_id, task_id } => {
                let state = self.state(&run_id).await?;
                let detail = state
                    .detail(&task_id)
                    .ok_or(refused(SwarmErrorCode::NotFound))?;
                Ok(Reply::Task {
                    detail: Box::new(detail),
                })
            }
            Command::Feed {
                run_id,
                before,
                after,
                limit,
            } => {
                let limit = limit.unwrap_or(FEED_PAGE);
                if !(1..=MAX_FEED).contains(&limit) || (before.is_some() && after.is_some()) {
                    return Err(refused(SwarmErrorCode::InvalidArgument));
                }
                let state = self.state(&run_id).await?;
                let (entries, more) = state.page(before, after, limit as usize);
                Ok(Reply::Feed { entries, more })
            }
            Command::Entry { run_id, seq } => {
                let state = self.state(&run_id).await?;
                let entry = state.entry(seq).ok_or(refused(SwarmErrorCode::NotFound))?;
                Ok(Reply::Entry {
                    entry: Box::new(entry),
                })
            }
            Command::Say { run_id, text } => {
                let text = bounded(&text).ok_or(refused(SwarmErrorCode::InvalidArgument))?;
                self.act(&run_id, || Act::Say(text.clone())).await
            }
            Command::Pause { run_id } => self.act(&run_id, || Act::Pause).await,
            Command::Resume { run_id } => self.act(&run_id, || Act::Resume).await,
            Command::Stop { run_id } => self.act(&run_id, || Act::Stop).await,
            Command::Retry { run_id, task_ids } => {
                self.act(&run_id, || Act::Retry(task_ids.clone())).await
            }
            Command::SetConcurrent { run_id, concurrent } => {
                self.act(&run_id, || Act::Concurrent(concurrent)).await
            }
            Command::SetRows {
                run_id,
                level,
                rows,
            } => {
                let state = self.state(&run_id).await?;
                let mut recipe = state.recipe;
                set_rows(&mut recipe, level, rows.clone())?;
                let problems = shared.host.problems(state.workspace_id, recipe).await?;
                if problems
                    .iter()
                    .any(|problem| problem.code != ProblemCode::HarnessUnavailable)
                {
                    return Err(refused(SwarmErrorCode::InvalidArgument));
                }
                self.act(&run_id, || Act::Rows(level, rows.clone())).await
            }
            Command::Apply { run_id } => self.apply(&run_id).await,
            Command::DeleteRun { run_id } => self.delete(&run_id).await,
        }
    }

    async fn start(
        &self,
        workspace_id: String,
        recipe: Recipe,
        goal: &str,
        items: Option<Vec<String>>,
        title: Option<String>,
    ) -> Result<String, SwarmError> {
        let invalid = refused(SwarmErrorCode::InvalidArgument);
        let goal = bounded(goal).ok_or(invalid)?;
        // `max_tasks` bounds what the lead may plan; a person's own list is
        // taken whole or refused.
        let tasks = prompt::item_tasks(&items.unwrap_or_default());
        if tasks.len() > MAX_TASKS as usize
            || (tasks.is_empty() && recipe.lead.is_none())
            || !recipe.problems().is_empty()
        {
            return Err(invalid);
        }
        let shared = &self.shared;
        let problems = shared
            .host
            .problems(workspace_id.clone(), recipe.clone())
            .await?;
        if !problems.is_empty() {
            return Err(invalid);
        }
        let title: String = title
            .as_deref()
            .and_then(bounded)
            .unwrap_or_else(|| goal.clone())
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .filter(|c| !c.is_control())
            .take(120)
            .collect();
        let phase = if tasks.is_empty() {
            Phase::Planning
        } else {
            Phase::Working
        };
        let id = Uuid::new_v4().to_string();
        let at = now();
        let created = Event::Created {
            workspace_id,
            title,
            goal,
            recipe,
            phase,
        };
        let mut state =
            RunState::create(&id, &at, &created).ok_or(refused(SwarmErrorCode::InvalidArgument))?;
        let mut events = vec![created];
        if !tasks.is_empty() {
            let planned = Event::Planned {
                tasks: numbered(tasks, 0),
                person: false,
            };
            state.apply(&at, &planned);
            events.push(planned);
        }
        // Under the lock, so nobody loads the run before its actor owns it.
        let mut runs = lock(&shared.runs);
        shared.journal.append(1, &at, &events, &state.summary())?;
        Actor::spawn(shared, &mut runs, state);
        Ok(id)
    }

    async fn state(&self, run_id: &str) -> Result<RunState, SwarmError> {
        let answer = {
            let runs = lock(&self.shared.runs);
            match runs.get(run_id) {
                Some(actor) => {
                    let (reply, answer) = oneshot::channel();
                    let _ = actor.send(Msg::State(reply));
                    answer
                }
                None => return self.shared.load_locked(run_id),
            }
        };
        match answer.await {
            Ok(state) => Ok(state),
            Err(_) => self.shared.load(run_id),
        }
    }

    async fn view(&self, run_id: &str) -> Result<Reply, SwarmError> {
        let answer = {
            let runs = lock(&self.shared.runs);
            runs.get(run_id).map(|actor| {
                let (reply, answer) = oneshot::channel();
                let _ = actor.send(Msg::View(reply));
                answer
            })
        };
        if let Some(answer) = answer
            && let Ok(run) = answer.await
        {
            return Ok(Reply::Run { run: Box::new(run) });
        }
        let state = self.shared.load(run_id)?;
        Ok(Reply::Run {
            run: Box::new(view(&state, &self.shared)),
        })
    }

    async fn act(&self, run_id: &str, act: impl Fn() -> Act) -> Result<Reply, SwarmError> {
        // An actor that broke off on a journal error drops its mail; the
        // second try starts from the journal.
        for _ in 0..2 {
            let answer = {
                let mut runs = lock(&self.shared.runs);
                if !runs.contains_key(run_id) {
                    let state = self.shared.load_locked(run_id)?;
                    Actor::spawn(&self.shared, &mut runs, state);
                }
                let (reply, answer) = oneshot::channel();
                if let Some(actor) = runs.get(run_id) {
                    let _ = actor.send(Msg::Act(act(), reply));
                }
                answer
            };
            if let Ok(result) = answer.await {
                result?;
                return self.view(run_id).await;
            }
        }
        Err(refused(SwarmErrorCode::IoError))
    }

    async fn apply(&self, run_id: &str) -> Result<Reply, SwarmError> {
        let state = self.state(run_id).await?;
        let (Some(Base::Copies { commit, .. }), Some(tip)) = (&state.base, &state.tip) else {
            return Err(refused(SwarmErrorCode::Conflict));
        };
        let from = state.applied.as_ref().unwrap_or(commit);
        if from == tip {
            return Err(refused(SwarmErrorCode::Conflict));
        }
        self.shared
            .host
            .apply(run_ref(&state), from.clone(), tip.clone())
            .await?;
        self.act(run_id, || Act::Applied(tip.clone())).await
    }

    async fn delete(&self, run_id: &str) -> Result<Reply, SwarmError> {
        let state = {
            let runs = lock(&self.shared.runs);
            if runs.contains_key(run_id) {
                return Err(refused(SwarmErrorCode::Conflict));
            }
            let state = self.shared.load_locked(run_id)?;
            self.shared.journal.delete_run(run_id)?;
            state
        };
        let sessions = state
            .attempts_in_order()
            .map(|attempt| attempt.session_id.clone())
            .collect();
        // A branch the person never took keeps the only copy of that work.
        let discard = match (&state.base, &state.tip) {
            (Some(Base::Copies { commit, .. }), Some(tip))
                if tip == commit || state.applied.as_ref() == Some(tip) =>
            {
                Some(tip.clone())
            }
            _ => None,
        };
        self.shared
            .host
            .forget(run_ref(&state), sessions, discard)
            .await;
        Ok(Reply::Ok)
    }
}

impl Shared {
    fn load(&self, run_id: &str) -> Result<RunState, SwarmError> {
        let runs = lock(&self.runs);
        // A run that came alive since the caller looked is not one a restart
        // left behind.
        let state = if runs.contains_key(run_id) {
            self.journal.load(run_id)
        } else {
            self.load_locked(run_id)
        };
        drop(runs);
        state
    }

    /// Reads a run no actor owns; the caller holds `runs`.
    fn load_locked(&self, run_id: &str) -> Result<RunState, SwarmError> {
        let mut state = self.journal.load(run_id)?;
        let at = now();
        let events = state.recovery(&at);
        if !events.is_empty() {
            let first = state.revision + 1;
            for event in &events {
                state.apply(&at, event);
            }
            self.journal.append(first, &at, &events, &state.summary())?;
        }
        Ok(state)
    }

    fn notify_activity(&self, state: &RunState, items: Vec<ActivityItem>) {
        let notifier = lock(&self.activity_notifier).clone();
        if let Some(notifier) = notifier {
            notifier(&state.id, &state.workspace_id, items);
        }
    }

    fn notify(&self, state: &RunState) {
        let notifier = lock(&self.notifier).clone();
        if let Some(notifier) = notifier {
            notifier(&state.id, &state.workspace_id, state.revision);
        }
    }
}

fn run_ref(state: &RunState) -> RunRef {
    RunRef {
        id: state.id.clone(),
        workspace_id: state.workspace_id.clone(),
    }
}

fn numbered(tasks: Vec<NewTask>, from: usize) -> Vec<Task> {
    (from + 1..)
        .zip(tasks)
        .map(|(number, task)| Task::new(format!("t{number}"), task.title, task.brief))
        .collect()
}

/// One task per line of the person's messages.
fn line_tasks(messages: &[&str]) -> Vec<NewTask> {
    let lines: Vec<String> = messages
        .iter()
        .flat_map(|message| message.lines())
        .map(str::to_owned)
        .collect();
    prompt::item_tasks(&lines)
}

fn messages(state: &RunState) -> Vec<&str> {
    state.said.iter().map(AsRef::as_ref).collect()
}

fn set_rows(recipe: &mut Recipe, level: Level, rows: Vec<Row>) -> Result<(), SwarmError> {
    let slot = match level {
        Level::Lead => return Err(refused(SwarmErrorCode::InvalidArgument)),
        Level::Work => &mut recipe.work,
        Level::Strong => &mut recipe.strong,
        Level::Check => &mut recipe.check,
    };
    let sound = rows_problems(level, &rows).is_empty();
    *slot = rows;
    if sound && recipe.problems().is_empty() {
        Ok(())
    } else {
        Err(refused(SwarmErrorCode::InvalidArgument))
    }
}

type RowKey = (Level, String);

fn view(state: &RunState, shared: &Shared) -> RunView {
    let clock = Instant::now();
    let epoch = u64::try_from(chrono::Utc::now().timestamp_millis()).unwrap_or_default();
    let mut facts: Vec<RowFact> = Vec::new();
    let mut slots: HashMap<(Level, &str), usize> = HashMap::new();
    {
        let sources = lock(&shared.sources);
        for level in [Level::Work, Level::Strong, Level::Check] {
            for row in state.recipe.rows(level) {
                slots.insert((level, &row.id), facts.len());
                facts.push(RowFact {
                    level,
                    row_id: row.id.clone(),
                    started: 0,
                    running: 0,
                    done: 0,
                    failed: 0,
                    blocked: state.blocked.get(&(level, row.id.clone())).copied(),
                    limited_until: sources
                        .limited_until(&row.agent.source(), clock)
                        .map(|until| {
                            let left = until.saturating_duration_since(clock).as_millis();
                            epoch.saturating_add(u64::try_from(left).unwrap_or(u64::MAX))
                        }),
                });
            }
        }
    }
    let mut running = 0;
    for attempt in state.attempts_in_order() {
        running += u32::from(attempt.end.is_none());
        let Some(slot) = attempt
            .row_id
            .as_deref()
            .and_then(|row| slots.get(&(attempt.level, row)))
        else {
            continue;
        };
        let fact = &mut facts[*slot];
        fact.started += u32::from(attempt.counts());
        match attempt.end.as_ref().map(|end| end.outcome) {
            None | Some(AttemptOutcome::Running) => fact.running += 1,
            Some(AttemptOutcome::Answer) => fact.done += 1,
            Some(AttemptOutcome::Failed) => fact.failed += 1,
            Some(AttemptOutcome::Limited | AttemptOutcome::Stopped) => {}
        }
    }
    let (pause_reason, error) = match state.standing {
        Standing::Paused { reason } => (Some(reason), None),
        Standing::Failed { error } => (None, Some(error)),
        Standing::Done { error } => (None, error),
        Standing::Active | Standing::Stopped => (None, None),
    };
    RunView {
        summary: state.summary(),
        revision: state.revision,
        goal: state.goal.clone(),
        recipe: state.recipe.clone(),
        pause_reason,
        tasks: state
            .tasks
            .iter()
            .map(|task| state.task_view(task))
            .collect(),
        rows: facts,
        running,
        agents: state.agents(),
        last_seq: state.last_seq(),
        answer: state.answer.clone(),
        error,
        changes: state.changes(),
    }
}

struct Flight {
    task_id: Option<String>,
    level: Level,
    row_id: Option<String>,
    source: String,
    at: Instant,
    /// The model produced something, so it may have changed files too.
    answered: bool,
    stop: watch::Sender<bool>,
}

/// Tells the actor how an attempt ended even when the host's future panics.
struct Report {
    mail: mpsc::UnboundedSender<Msg>,
    attempt_id: String,
    outcome: Outcome,
}

impl Drop for Report {
    fn drop(&mut self) {
        let outcome = std::mem::replace(&mut self.outcome, Outcome::Unknown);
        let _ = self
            .mail
            .send(Msg::Ended(std::mem::take(&mut self.attempt_id), outcome));
    }
}

enum Choice {
    Row(Row),
    /// Nothing now; a slot, a limit or memory will free.
    Later,
    /// Only the person can bring a row back.
    Never,
}

struct Actor {
    shared: Arc<Shared>,
    state: RunState,
    mail: mpsc::UnboundedSender<Msg>,
    flights: HashMap<String, Flight>,
    /// Failed starts in a row, per row.
    misses: BTreeMap<RowKey, (u32, Instant)>,
    recent: VecDeque<(Instant, u64)>,
    opening: bool,
    collecting: HashSet<String>,
    merging: bool,
    merge_errors: u32,
    /// The journal refused a write: nothing more may start here.
    broken: bool,
    dirty: bool,
    asked: Ask,
    /// What each agent at work does now, and which of them changed.
    doing: HashMap<String, Activity>,
    changed: BTreeSet<String>,
    beats: u32,
}

impl Actor {
    fn spawn(
        shared: &Arc<Shared>,
        runs: &mut HashMap<String, mpsc::UnboundedSender<Msg>>,
        state: RunState,
    ) {
        let (mail, inbox) = mpsc::unbounded_channel();
        runs.insert(state.id.clone(), mail.clone());
        let actor = Self {
            shared: Arc::clone(shared),
            state,
            mail,
            flights: HashMap::new(),
            misses: BTreeMap::new(),
            recent: VecDeque::new(),
            opening: false,
            collecting: HashSet::new(),
            merging: false,
            merge_errors: 0,
            broken: false,
            dirty: true,
            asked: Ask::Plan,
            doing: HashMap::new(),
            changed: BTreeSet::new(),
            beats: 0,
        };
        tokio::spawn(actor.live(inbox));
    }

    async fn live(mut self, mut inbox: mpsc::UnboundedReceiver<Msg>) {
        let mut beat = tokio::time::interval(BEAT);
        beat.set_missed_tick_behavior(MissedTickBehavior::Delay);
        self.sweep();
        // The act that spawned an idle run's actor is already in the mail.
        let mut opened = false;
        loop {
            tokio::select! {
                biased;
                message = inbox.recv() => {
                    match message {
                        // Changes nothing a dispatch looks at.
                        Some(Msg::Doing(attempt_id, activity)) => {
                            self.does(attempt_id, activity);
                            continue;
                        }
                        Some(message) => {
                            opened = true;
                            self.take(message);
                        }
                        None => {}
                    }
                }
                _ = beat.tick() => {
                    opened |= self.state.standing == Standing::Active;
                    if self.dirty {
                        self.dirty = false;
                        self.shared.notify(&self.state);
                    }
                    self.beats += 1;
                    if self.beats.is_multiple_of(ACTIVITY_BEATS) {
                        self.tell_activity();
                    }
                }
            }
            if !self.broken {
                self.keep_house();
                self.dispatch();
            }
            if opened && self.idle() {
                // Senders hold the same lock, so no mail can slip in between.
                let mut runs = lock(&self.shared.runs);
                if inbox.is_empty() || self.broken {
                    runs.remove(&self.state.id);
                    break;
                }
            }
        }
        for flight in self.flights.values() {
            let _ = flight.stop.send(true);
            lock(&self.shared.sources).released(&flight.source);
        }
        self.shared.notify(&self.state);
    }

    fn does(&mut self, attempt_id: String, activity: Activity) {
        if self.flights.contains_key(&attempt_id) && self.doing.get(&attempt_id) != Some(&activity)
        {
            self.changed.insert(attempt_id.clone());
            self.doing.insert(attempt_id, activity);
        }
    }

    fn tell_activity(&mut self) {
        let items: Vec<ActivityItem> = std::mem::take(&mut self.changed)
            .into_iter()
            .filter_map(|attempt_id| {
                let activity = self.doing.get(&attempt_id)?.clone();
                Some(ActivityItem {
                    attempt_id,
                    activity,
                })
            })
            .collect();
        if !items.is_empty() {
            self.shared.notify_activity(&self.state, items);
        }
    }

    fn idle(&self) -> bool {
        self.broken
            || (self.state.standing != Standing::Active
                && self.flights.is_empty()
                && self.collecting.is_empty()
                && !self.opening
                && !self.merging)
    }

    /// Folds and stores events. A failed write ends this actor: the journal,
    /// not memory, is what happened.
    fn record(&mut self, events: Vec<Event>) {
        if events.is_empty() || self.broken {
            return;
        }
        let at = now();
        let first = self.state.revision + 1;
        for event in &events {
            self.state.apply(&at, event);
        }
        self.broken = self
            .shared
            .journal
            .append(first, &at, &events, &self.state.summary())
            .is_err();
        self.dirty = true;
    }

    fn put(&mut self, task: Task) {
        self.record(vec![Event::Task { task }]);
    }

    fn stand(&mut self, standing: Standing) {
        self.record(vec![Event::Standing { standing }]);
    }

    /// Mails the result of a host call; a call that panics counts as failed.
    fn after<T: Send + 'static>(
        &self,
        work: HostFuture<Result<T, SwarmError>>,
        message: impl FnOnce(Result<T, SwarmError>) -> Msg + Send + 'static,
    ) {
        let mail = self.mail.clone();
        tokio::spawn(async move {
            let result = tokio::spawn(work)
                .await
                .unwrap_or(Err(refused(SwarmErrorCode::IoError)));
            let _ = mail.send(message(result));
        });
    }

    fn take(&mut self, message: Msg) {
        match message {
            Msg::View(reply) => {
                let mut run = view(&self.state, &self.shared);
                for agent in run.agents.iter_mut().filter(|agent| agent.busy) {
                    agent.activity = self.doing.get(&agent.attempt_id).cloned();
                }
                let _ = reply.send(run);
            }
            Msg::State(reply) => {
                let _ = reply.send(self.state.clone());
            }
            Msg::Act(act, reply) => {
                let result = self.act(act);
                let _ = reply.send(if self.broken {
                    Err(refused(SwarmErrorCode::IoError))
                } else {
                    result
                });
            }
            Msg::Opened(result) => {
                self.opening = false;
                match result {
                    Ok(base) => self.record(vec![Event::Opened { base }]),
                    Err(error) => self.stand(Standing::Failed { error: error.code }),
                }
            }
            Msg::Answered(attempt_id) => {
                if let Some(flight) = self.flights.get_mut(&attempt_id) {
                    flight.answered = true;
                    lock(&self.shared.sources).answered(&flight.source);
                }
            }
            Msg::Doing(attempt_id, activity) => self.does(attempt_id, activity),
            Msg::Ended(attempt_id, outcome) => self.ended(&attempt_id, outcome),
            Msg::Collected(task_id, result) => self.collected(&task_id, result),
            Msg::Merged(task_id, old, result) => self.merged(&task_id, old, result),
            Msg::Advanced(result) => self.advanced(result),
            Msg::Tip(result) => self.settled(result),
        }
    }

    // -- the person -------------------------------------------------------

    fn act(&mut self, act: Act) -> Result<(), SwarmError> {
        let conflict = Err(refused(SwarmErrorCode::Conflict));
        match act {
            Act::Pause => {
                if self.state.standing != Standing::Active {
                    return conflict;
                }
                self.stand(Standing::Paused {
                    reason: PauseReason::Person,
                });
            }
            Act::Resume => {
                if matches!(
                    self.state.standing,
                    Standing::Active | Standing::Done { .. }
                ) {
                    return conflict;
                }
                self.wake();
                self.stand(Standing::Active);
            }
            Act::Stop => {
                if !matches!(
                    self.state.standing,
                    Standing::Active | Standing::Paused { .. }
                ) {
                    return conflict;
                }
                self.stand(Standing::Stopped);
                for flight in self.flights.values() {
                    let _ = flight.stop.send(true);
                }
            }
            Act::Retry(ids) => {
                let again: Vec<Event> = self
                    .state
                    .tasks
                    .iter()
                    .filter(|task| matches!(task.stage, Stage::Failed | Stage::Uncertain))
                    .filter(|task| ids.as_ref().is_none_or(|ids| ids.contains(&task.id)))
                    .map(|task| Event::Task {
                        task: Task {
                            stage: Stage::Queued,
                            spent: 0,
                            reviews: 0,
                            conflicts: 0,
                            commit: None,
                            ..task.clone()
                        },
                    })
                    .collect();
                if again.is_empty() {
                    return conflict;
                }
                self.wake();
                self.record(again);
                self.record(vec![
                    Event::Phase {
                        phase: Phase::Working,
                    },
                    Event::Standing {
                        standing: Standing::Active,
                    },
                ]);
            }
            Act::Concurrent(concurrent) => {
                if !(1..=MAX_CONCURRENT).contains(&concurrent) {
                    return Err(refused(SwarmErrorCode::InvalidArgument));
                }
                let recipe = Recipe {
                    concurrent,
                    ..self.state.recipe.clone()
                };
                self.record(vec![Event::Recipe { recipe }]);
            }
            Act::Rows(level, rows) => {
                let mut recipe = self.state.recipe.clone();
                set_rows(&mut recipe, level, rows)?;
                self.misses.retain(|key, _| key.0 != level);
                self.record(vec![Event::Recipe { recipe }]);
            }
            Act::Applied(tip) => self.record(vec![Event::Applied { tip }]),
            Act::Say(text) => return self.say(text),
        }
        Ok(())
    }

    /// A message of the person: the run goes on with it.
    fn say(&mut self, text: String) -> Result<(), SwarmError> {
        let lead = self.state.recipe.lead.is_some();
        let asleep = self.state.standing != Standing::Active;
        let planned = !self.state.tasks.is_empty() || self.state.waves > 0;
        // The result being written is finished first.
        let summing = self.state.phase == Phase::Summing && self.lead_flying();
        let mut events = vec![Event::Said { text: text.clone() }];
        if !lead {
            let tasks = line_tasks(&[&text]);
            if tasks.is_empty() || tasks.len() > self.places_left() {
                return Err(refused(SwarmErrorCode::InvalidArgument));
            }
            events.push(Event::Planned {
                tasks: numbered(tasks, self.state.tasks.len()),
                person: true,
            });
        }
        if planned && !summing && self.state.phase != Phase::Working {
            events.push(Event::Phase {
                phase: Phase::Working,
            });
        }
        if asleep {
            self.wake();
            events.push(Event::Standing {
                standing: Standing::Active,
            });
        }
        self.record(events);
        Ok(())
    }

    /// Tasks the run can still hold.
    fn places_left(&self) -> usize {
        (MAX_TASKS as usize).saturating_sub(self.state.tasks.len())
    }

    fn lead_flying(&self) -> bool {
        self.flights
            .values()
            .any(|flight| flight.level == Level::Lead)
    }

    /// The person asked to go on: every row gets another chance now.
    fn wake(&mut self) {
        self.misses.clear();
        let mut sources = lock(&self.shared.sources);
        let recipe = &self.state.recipe;
        for agent in recipe.lead.iter().chain(
            [&recipe.work, &recipe.strong, &recipe.check]
                .into_iter()
                .flatten()
                .map(|row| &row.agent),
        ) {
            sources.forget_limit(&agent.source());
        }
    }

    // -- what must finish even while paused --------------------------------

    fn keep_house(&mut self) {
        if !matches!(
            self.state.standing,
            Standing::Active | Standing::Paused { .. }
        ) {
            return;
        }
        let waiting: Vec<(String, Attempt, String)> = self
            .state
            .tasks
            .iter()
            .filter(|task| task.stage == Stage::Collecting && !self.collecting.contains(&task.id))
            .filter_map(|task| {
                let attempt = self.state.attempts.get(task.attempt.as_deref()?)?;
                Some((task.id.clone(), attempt.clone(), task.title.clone()))
            })
            .collect();
        for (task_id, attempt, title) in waiting {
            self.collecting.insert(task_id.clone());
            let work = self.shared.host.collect(
                run_ref(&self.state),
                attempt.id,
                attempt.base.unwrap_or_default(),
                title,
            );
            self.after(work, move |result| Msg::Collected(task_id, result));
        }
        let held = Standing::Paused {
            reason: PauseReason::Branch,
        };
        if self.merging || self.state.standing == held {
            return;
        }
        if self.state.intent.is_some() {
            self.settle();
            return;
        }
        let next = self
            .state
            .tasks
            .iter()
            .find(|task| task.stage == Stage::Merging)
            .cloned();
        if let (Some(task), Some(tip)) = (next, self.state.tip.clone())
            && let Some(commit) = task.commit
        {
            self.merging = true;
            let base = match &self.state.base {
                Some(Base::Copies { commit, .. }) => commit.clone(),
                _ => tip.clone(),
            };
            let job = MergeJob {
                base,
                tip: tip.clone(),
                commit,
                title: task.title,
                check: self.state.recipe.check_command.clone(),
            };
            let work = self.shared.host.merge(run_ref(&self.state), job);
            let task_id = task.id;
            self.after(work, move |result| Msg::Merged(task_id, tip, result));
        }
    }

    fn collected(&mut self, task_id: &str, result: Result<Collected, SwarmError>) {
        self.collecting.remove(task_id);
        let Some(mut task) = self.state.task(task_id).cloned() else {
            return;
        };
        match result {
            Ok(collected) => {
                let attempt_id = task.attempt.clone().unwrap_or_default();
                task.files = Some(collected.files);
                task.commit = collected.commit;
                task.stage = Stage::Reviewing;
                self.put(task);
                self.release(attempt_id);
            }
            // The copy is the only place that has the work, so it stays.
            Err(_) => {
                task.stage = Stage::Uncertain;
                task.note = Some(
                    "The changes could not be collected. They are in the agent's folder.".into(),
                );
                self.put(task);
            }
        }
    }

    fn merged(&mut self, task_id: &str, old: String, result: Result<Merge, SwarmError>) {
        self.merging = false;
        let Some(mut task) = self.state.task(task_id).cloned() else {
            return;
        };
        match result {
            Ok(Merge::Ready { commit, files }) => {
                self.record(vec![Event::Merging {
                    task_id: task.id,
                    old: old.clone(),
                    new: commit.clone(),
                    files,
                }]);
                if !self.broken {
                    self.merging = true;
                    let work = self.shared.host.advance(run_ref(&self.state), old, commit);
                    self.after(work, Msg::Advanced);
                }
            }
            Ok(Merge::Conflict(paths)) => {
                task.conflicts += 1;
                task.commit = None;
                let shown = paths
                    .iter()
                    .take(20)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ");
                task.note = Some(format!("Another task changed the same lines: {shown}"));
                task.stage = if task.conflicts >= CONFLICT_TRIES {
                    Stage::Failed
                } else {
                    Stage::Queued
                };
                self.put(task);
            }
            Ok(Merge::Rejected(output)) => self.repeat(task, output),
            Err(_) => {
                self.merge_errors += 1;
                if self.merge_errors >= MERGE_TRIES {
                    self.merge_errors = 0;
                    task.stage = Stage::Failed;
                    task.note = Some("The changes could not be merged.".into());
                    self.put(task);
                }
            }
        }
    }

    fn advanced(&mut self, result: Result<(), SwarmError>) {
        // Moving a branch somebody stands on would look like edits of theirs.
        if result.is_err_and(|error| error.code == SwarmErrorCode::Conflict) {
            self.merging = false;
            self.record(vec![Event::MergeDropped { tip: None }]);
            if matches!(
                self.state.standing,
                Standing::Active | Standing::Paused { .. }
            ) {
                self.stand(Standing::Paused {
                    reason: PauseReason::Branch,
                });
            }
            return;
        }
        self.settle();
    }

    /// Asks where the branch really is; the answer decides the open merge.
    fn settle(&mut self) {
        self.merging = true;
        let work = self.shared.host.tip(run_ref(&self.state));
        self.after(work, Msg::Tip);
    }

    fn settled(&mut self, tip: Result<String, SwarmError>) {
        self.merging = false;
        let Some(intent) = self.state.intent.clone() else {
            return;
        };
        let Some(mut task) = self.state.task(&intent.task_id).cloned() else {
            return;
        };
        match tip {
            Ok(tip) if tip == intent.new => {
                self.merge_errors = 0;
                task.stage = Stage::Done;
                task.verified |= self.state.recipe.check_command.is_some();
                self.record(vec![Event::Merged {
                    task,
                    tip,
                    files: intent.files,
                }]);
            }
            Ok(tip) if tip == intent.old => {
                self.merge_errors += 1;
                let mut events = vec![Event::MergeDropped { tip: None }];
                if self.merge_errors >= MERGE_TRIES {
                    self.merge_errors = 0;
                    task.stage = Stage::Failed;
                    task.note = Some("The changes could not be merged.".into());
                    events.push(Event::Task { task });
                }
                self.record(events);
            }
            // The person moved the branch: the merge starts again from there.
            Ok(tip) => self.record(vec![Event::MergeDropped { tip: Some(tip) }]),
            Err(error) => self.stand(Standing::Failed { error: error.code }),
        }
    }

    // -- attempts -----------------------------------------------------------

    fn release(&self, attempt_id: String) {
        if self.state.copies() && !attempt_id.is_empty() {
            tokio::spawn(self.shared.host.release(run_ref(&self.state), attempt_id));
        }
    }

    /// Drops the copies an earlier process left behind.
    fn sweep(&self) {
        for attempt in self.state.attempts_in_order() {
            let wanted = attempt
                .task_id
                .as_deref()
                .and_then(|id| self.state.task(id))
                .is_some_and(|task| {
                    matches!(task.stage, Stage::Collecting | Stage::Uncertain)
                        && task.attempt.as_deref() == Some(attempt.id.as_str())
                });
            if attempt.end.is_some() && attempt.base.is_some() && !wanted {
                self.release(attempt.id.clone());
            }
        }
    }

    /// Queues the task again with a reason, or fails it when its attempts are spent.
    fn repeat(&mut self, mut task: Task, note: String) {
        task.stage = if task.spent >= self.state.recipe.attempts {
            Stage::Failed
        } else {
            Stage::Queued
        };
        task.commit = None;
        task.reviews = 0;
        task.note = Some(note).filter(|note| !note.is_empty());
        self.put(task);
    }

    fn ended(&mut self, attempt_id: &str, outcome: Outcome) {
        let Some(flight) = self.flights.remove(attempt_id) else {
            return;
        };
        self.doing.remove(attempt_id);
        self.changed.remove(attempt_id);
        let key = (flight.level, flight.row_id.clone().unwrap_or_default());
        {
            let mut sources = lock(&self.shared.sources);
            match &outcome {
                Outcome::Answer(_) => sources.finished(&flight.source),
                Outcome::Limited(wait) => sources.limited(&flight.source, *wait, Instant::now()),
                _ => sources.released(&flight.source),
            }
        }
        let mut block = None;
        match &outcome {
            Outcome::Answer(_) => {
                self.misses.remove(&key);
            }
            Outcome::SignIn => block = Some(Block::SignIn),
            Outcome::Unavailable(_) => {
                // Agents that went down together are one miss.
                let clock = Instant::now();
                let (misses, last) = self.misses.entry(key.clone()).or_insert((0, flight.at));
                if flight.at >= *last {
                    *misses += 1;
                    *last = clock;
                }
                if *misses >= START_TRIES {
                    block = Some(Block::Unavailable);
                }
            }
            _ => {}
        }
        let (kind, text) = match &outcome {
            Outcome::Answer(text) => (AttemptOutcome::Answer, bounded(text)),
            Outcome::Limited(_) => (AttemptOutcome::Limited, None),
            Outcome::SignIn => (AttemptOutcome::Stopped, None),
            Outcome::Unavailable(reason) => (AttemptOutcome::Stopped, bounded(reason)),
            Outcome::Failed(reason) => (AttemptOutcome::Failed, bounded(reason)),
            Outcome::Unknown => (AttemptOutcome::Failed, None),
            Outcome::Stopped => (AttemptOutcome::Stopped, None),
        };
        if let Some(block) = block {
            let (level, row_id) = key;
            self.record(vec![Event::Blocked {
                level,
                row_id,
                block,
            }]);
        }
        self.record(vec![Event::Ended {
            attempt_id: attempt_id.to_owned(),
            end: End {
                outcome: kind,
                at: now(),
                text,
            },
        }]);
        let task = flight
            .task_id
            .as_deref()
            .and_then(|id| self.state.task(id))
            .cloned();
        match (flight.level, task) {
            (Level::Lead, _) => {
                self.lead_ended(&outcome);
                self.release(attempt_id.to_owned());
            }
            (Level::Check, Some(task)) => {
                self.reviewed(task, outcome);
                self.release(attempt_id.to_owned());
            }
            (_, Some(task)) => {
                let keep = matches!(outcome, Outcome::Answer(_));
                self.worked(task, outcome, flight.answered);
                if !keep {
                    self.release(attempt_id.to_owned());
                }
            }
            (_, None) => {}
        }
    }

    fn worked(&mut self, mut task: Task, outcome: Outcome, answered: bool) {
        let half = match &outcome {
            Outcome::Answer(_) | Outcome::Unavailable(_) => false,
            Outcome::Unknown | Outcome::Stopped => true,
            Outcome::Limited(_) | Outcome::SignIn | Outcome::Failed(_) => answered,
        };
        match outcome {
            // The agent may have left the shared folder half changed.
            outcome if half && self.state.shares_folder() => {
                task.stage = Stage::Uncertain;
                task.note = match outcome {
                    Outcome::Failed(reason) => Some(reason),
                    Outcome::Limited(_) => Some("A usage limit stopped the agent midway.".into()),
                    _ => None,
                };
                self.put(task);
            }
            Outcome::Answer(text) => {
                task.spent += 1;
                let empty = text.trim().is_empty();
                if let Some(reason) = prompt::blocked(&text) {
                    self.release(task.attempt.clone().unwrap_or_default());
                    self.repeat(task, reason);
                } else if empty {
                    self.release(task.attempt.clone().unwrap_or_default());
                    self.repeat(task, "The agent finished without a report.".into());
                } else {
                    task.stage = if self.state.copies() {
                        Stage::Collecting
                    } else {
                        Stage::Reviewing
                    };
                    self.put(task);
                }
            }
            Outcome::Failed(reason) => {
                task.spent += 1;
                self.repeat(task, reason);
            }
            Outcome::Unknown => {
                task.spent += 1;
                self.repeat(task, "The agent's end was not seen.".into());
            }
            Outcome::Limited(_) | Outcome::SignIn | Outcome::Unavailable(_) | Outcome::Stopped => {
                task.stage = Stage::Queued;
                self.put(task);
            }
        }
    }

    fn reviewed(&mut self, mut task: Task, outcome: Outcome) {
        let verdict = match outcome {
            Outcome::Answer(text) => prompt::verdict(&text),
            Outcome::Failed(_) | Outcome::Unknown => Verdict::Unreadable,
            _ => return,
        };
        match verdict {
            Verdict::Pass => {
                task.verified = true;
                self.accept(task);
            }
            Verdict::Fail(reason) => self.repeat(task, reason),
            Verdict::Unreadable => {
                task.reviews += 1;
                if task.reviews >= REVIEW_TRIES {
                    self.accept(task);
                } else {
                    self.put(task);
                }
            }
        }
    }

    fn accept(&mut self, mut task: Task) {
        task.stage = if task.commit.is_some() {
            Stage::Merging
        } else {
            Stage::Done
        };
        self.put(task);
    }

    fn lead_ended(&mut self, outcome: &Outcome) {
        let Outcome::Answer(answer) = outcome else {
            return;
        };
        let room = self.room() as usize;
        match self.asked {
            Ask::Plan => {
                let tasks = prompt::read_tasks(answer, room);
                if !tasks.is_empty() {
                    self.plan(tasks);
                }
            }
            Ask::Follow => {
                let (reply, tasks) = prompt::read_follow(answer, room);
                let mut events: Vec<Event> = reply
                    .map(|text| Event::Replied { text })
                    .into_iter()
                    .collect();
                if !tasks.is_empty() {
                    events.extend(self.planned(tasks));
                }
                self.record(events);
            }
            Ask::Sum => {
                let tasks = prompt::read_tasks(answer, room);
                if !tasks.is_empty() {
                    self.plan(tasks);
                } else if let Some(text) = bounded(answer) {
                    // A message that came meanwhile is answered first.
                    let next = if self.state.unheard_after_answer() {
                        Event::Phase {
                            phase: Phase::Working,
                        }
                    } else {
                        Event::Standing {
                            standing: Standing::Done { error: None },
                        }
                    };
                    self.record(vec![Event::Answered { text }, next]);
                }
            }
        }
    }

    /// The events that add the lead's tasks to the run.
    fn planned(&self, tasks: Vec<NewTask>) -> Vec<Event> {
        let mut events = vec![Event::Planned {
            tasks: numbered(tasks, self.state.tasks.len()),
            person: false,
        }];
        if self.state.phase != Phase::Working {
            events.push(Event::Phase {
                phase: Phase::Working,
            });
        }
        events
    }

    fn plan(&mut self, tasks: Vec<NewTask>) {
        let events = self.planned(tasks);
        self.record(events);
    }

    /// Tasks a lead may still add, counted from the person's last message.
    fn room(&self) -> u32 {
        if self.state.waves >= MAX_WAVES {
            return 0;
        }
        let since = self.state.tasks.len() - self.state.counted_from;
        let since = u32::try_from(since).unwrap_or(u32::MAX);
        let left = u32::try_from(self.places_left()).unwrap_or(u32::MAX);
        self.state.recipe.max_tasks.saturating_sub(since).min(left)
    }

    // -- new launches ---------------------------------------------------------

    fn dispatch(&mut self) {
        if self.state.standing != Standing::Active {
            return;
        }
        if self.state.base.is_none() {
            if !self.opening {
                self.opening = true;
                let work = self
                    .shared
                    .host
                    .open(run_ref(&self.state), self.state.recipe.access);
                self.after(work, Msg::Opened);
            }
            return;
        }
        match self.state.phase {
            Phase::Planning => self.lead(),
            Phase::Summing if self.state.unheard() && !self.lead_flying() => {
                self.record(vec![Event::Phase {
                    phase: Phase::Working,
                }]);
            }
            Phase::Summing => self.lead(),
            Phase::Working => self.work(),
        }
    }

    /// The lead's plan or result: nothing else runs beside it.
    fn lead(&mut self) {
        if !self.flights.is_empty() {
            return;
        }
        let summing = self.state.phase == Phase::Summing;
        if self.state.lead_misses >= LEAD_TRIES {
            let error = SwarmErrorCode::LeadFailed;
            self.stand(if summing {
                Standing::Done { error: Some(error) }
            } else {
                Standing::Failed { error }
            });
            return;
        }
        let Some(agent) = self.ready_lead() else {
            return;
        };
        let messages = messages(&self.state);
        let goal = prompt::whole_goal(&self.state.goal, &messages);
        let prompt = if summing {
            let results: Vec<Finished<'_>> = self
                .state
                .tasks
                .iter()
                .map(|task| Finished {
                    title: &task.title,
                    done: task.stage == Stage::Done,
                    text: match &task.note {
                        Some(note) if task.stage != Stage::Done => note,
                        _ => self.state.report(task),
                    },
                })
                .collect();
            prompt::sum(
                &goal,
                &results,
                self.room(),
                &self.state.notes(None),
                self.state.recipe.access,
                self.state.recipe.check_command.is_some(),
            )
        } else {
            prompt::plan(
                &goal,
                self.state.recipe.max_tasks,
                self.state.recipe.access,
                self.state.lead_misses > 0,
            )
        };
        self.asked = if summing { Ask::Sum } else { Ask::Plan };
        self.launch(None, Level::Lead, None, agent, prompt);
    }

    /// The lead when it can start now; a run without one rests, and a run
    /// whose lead is blocked waits for the person.
    fn ready_lead(&mut self) -> Option<Agent> {
        let Some(agent) = self.state.recipe.lead.clone() else {
            self.stand(Standing::Done { error: None });
            return None;
        };
        if self
            .state
            .blocked
            .contains_key(&(Level::Lead, String::new()))
        {
            self.stand(Standing::Paused {
                reason: PauseReason::NoRows,
            });
            return None;
        }
        (lock(&self.shared.sources).free(&agent.source(), Instant::now()) && self.fits(&agent))
            .then_some(agent)
    }

    /// Answers the person beside the agents at work.
    fn follow(&mut self) {
        if self.lead_flying() {
            return;
        }
        if self.state.lead_misses >= LEAD_TRIES {
            // The lead cannot answer, so the message is work as it is.
            let fresh = messages(&self.state).split_off(self.state.heard);
            let mut tasks = line_tasks(&fresh);
            tasks.truncate(self.places_left());
            let tasks = numbered(tasks, self.state.tasks.len());
            self.record(vec![Event::Planned {
                tasks,
                person: true,
            }]);
            return;
        }
        let Some(agent) = self.ready_lead() else {
            return;
        };
        let tasks: Vec<(&str, &str)> = self
            .state
            .tasks
            .iter()
            .map(|task| {
                let state = match task.stage {
                    Stage::Queued => "queued",
                    Stage::Working | Stage::Collecting => "running",
                    Stage::Reviewing => "in review",
                    Stage::Merging => "merging",
                    Stage::Done => "done",
                    Stage::Failed => "failed",
                    Stage::Uncertain => "uncertain",
                };
                (task.title.as_str(), state)
            })
            .collect();
        let prompt = prompt::follow_up(&FollowUp {
            goal: &self.state.goal,
            result: self.state.answer.as_deref(),
            tasks: &tasks,
            messages: &messages(&self.state),
            fresh: self.state.heard,
            room: self.room(),
        });
        self.asked = Ask::Follow;
        self.launch(None, Level::Lead, None, agent, prompt);
    }

    fn work(&mut self) {
        let lead = self.state.recipe.lead.is_some();
        if lead && self.state.unheard() {
            self.follow();
            if self.broken || self.state.standing != Standing::Active {
                return;
            }
        }
        let allowed = if self.state.shares_folder() {
            1
        } else {
            self.state.recipe.concurrent as usize
        };
        let budget =
            self.state.tasks.len() * (self.state.recipe.attempts as usize) * 2 + SPARE_LAUNCHES;
        let mut stuck;
        loop {
            stuck = true;
            let mut launched = false;
            let mut waiting = false;
            for level in [Level::Check, Level::Strong, Level::Work] {
                let Some(task) = self.next(level) else {
                    continue;
                };
                waiting = true;
                if level == Level::Check && self.state.recipe.check.is_empty() {
                    self.accept(task);
                    launched = true;
                    break;
                }
                // The lead's answer to the person takes no agent's place.
                if self.flights.len() - usize::from(self.lead_flying()) >= allowed {
                    stuck = false;
                    break;
                }
                if self.state.recent_launches() >= budget {
                    self.stand(Standing::Paused {
                        reason: PauseReason::Launches,
                    });
                    return;
                }
                let rows = if level == Level::Check {
                    Level::Check
                } else if level == Level::Strong {
                    self.state.recipe.repeat_level()
                } else {
                    Level::Work
                };
                match self.choose(rows, &task) {
                    Choice::Row(row) => {
                        stuck = false;
                        if self.fits(&row.agent) {
                            self.start(&task, rows, row);
                            launched = true;
                        }
                        break;
                    }
                    Choice::Later => stuck = false,
                    Choice::Never => {}
                }
            }
            if self.broken || !launched {
                stuck &= waiting;
                break;
            }
        }
        if !self.flights.is_empty() || !self.collecting.is_empty() || self.merging {
            return;
        }
        // A lead that waits for its limit still owes the person an answer.
        if lead && self.state.unheard() {
            return;
        }
        if stuck {
            self.stand(Standing::Paused {
                reason: PauseReason::NoRows,
            });
        } else if self.state.tasks.iter().all(|task| task.stage.settled()) {
            if lead && self.state.unsummed {
                self.record(vec![Event::Phase {
                    phase: Phase::Summing,
                }]);
                self.lead();
            } else {
                self.stand(Standing::Done { error: None });
            }
        }
    }

    /// The next task of a kind: a review, a repeat (`Strong`) or a first
    /// attempt (`Work`).
    fn next(&self, kind: Level) -> Option<Task> {
        self.state
            .tasks
            .iter()
            .find(|task| match kind {
                Level::Check => self.unreviewed(task),
                Level::Strong => task.stage == Stage::Queued && task.spent > 0,
                _ => task.stage == Stage::Queued && task.spent == 0,
            })
            .cloned()
    }

    fn unreviewed(&self, task: &Task) -> bool {
        task.stage == Stage::Reviewing
            && !self.flights.values().any(|flight| {
                flight.level == Level::Check && flight.task_id.as_deref() == Some(&task.id)
            })
    }

    /// Tasks that wait for a row of `level`.
    fn waiting(&self, level: Level) -> usize {
        let repeats = self.state.recipe.repeat_level();
        self.state
            .tasks
            .iter()
            .filter(|task| match level {
                Level::Check => self.unreviewed(task),
                _ => {
                    task.stage == Stage::Queued
                        && level == if task.spent > 0 { repeats } else { Level::Work }
                }
            })
            .count()
    }

    fn choose(&self, level: Level, task: &Task) -> Choice {
        let rows = self.state.recipe.rows(level);
        let mut started: HashMap<&str, u32> = HashMap::new();
        for attempt in self.state.attempts_in_order() {
            if attempt.level == level
                && attempt.counts()
                && let Some(row) = attempt.row_id.as_deref()
            {
                *started.entry(row).or_default() += 1;
            }
        }
        let clock = Instant::now();
        let wait = self.state.recipe.on_limit == OnLimit::Wait;
        let mut limited = false;
        let mut candidates: Vec<Candidate<'_>> = Vec::with_capacity(rows.len());
        {
            let sources = lock(&self.shared.sources);
            for row in rows {
                let source = row.agent.source();
                let blocked = self.state.blocked.contains_key(&(level, row.id.clone()));
                let limit = sources.limited_until(&source, clock).is_some();
                limited |= limit && !blocked;
                candidates.push(Candidate {
                    id: &row.id,
                    share: row.share,
                    started: started.get(row.id.as_str()).copied().unwrap_or(0),
                    able: !blocked && (wait || !limit),
                    free: !blocked && sources.free(&source, clock),
                });
            }
        }
        if candidates.iter().all(|candidate| !candidate.able) {
            return if limited {
                Choice::Later
            } else {
                Choice::Never
            };
        }
        let author = (level == Level::Check)
            .then(|| self.state.attempts.get(task.attempt.as_deref()?))
            .flatten();
        if let Some(author) = author {
            // The most independent reviewer that is able goes first.
            let distance = |row: &Row| row.agent.distance(&author.agent);
            let best = candidates
                .iter()
                .zip(rows)
                .filter(|(candidate, _)| candidate.able && candidate.share > 0)
                .map(|(_, row)| distance(row))
                .max()
                .unwrap_or_default();
            for (candidate, row) in candidates.iter_mut().zip(rows) {
                let near = distance(row) < best;
                candidate.able &= !near;
                candidate.free &= !near;
            }
        } else if wait {
            shares::hold_parts(&mut candidates, self.waiting(level));
        }
        shares::pick(&candidates)
            .and_then(|id| rows.iter().find(|row| row.id == id))
            .map_or(Choice::Later, |row| Choice::Row(row.clone()))
    }

    /// Whether the computer has memory for one more agent. The first one always starts.
    fn fits(&mut self, agent: &Agent) -> bool {
        let weight = self.shared.host.weight(agent);
        let clock = Instant::now();
        while self
            .recent
            .front()
            .is_some_and(|(at, _)| clock.duration_since(*at) > SETTLING)
        {
            self.recent.pop_front();
        }
        if self.flights.is_empty() {
            return true;
        }
        let promised: u64 = self.recent.iter().map(|(_, weight)| weight).sum();
        self.shared
            .host
            .free_memory()
            .is_none_or(|free| free >= promised + weight + RESERVE_MB)
    }

    fn start(&mut self, task: &Task, level: Level, row: Row) {
        let goal = prompt::whole_goal(&self.state.goal, &messages(&self.state));
        let access = self.state.recipe.access;
        let queue = (access != Access::Read)
            .then(|| self.shared.host.queue())
            .flatten();
        let prompt = if level == Level::Check {
            prompt::review(
                &goal,
                &task.title,
                &task.brief,
                self.state.report(task),
                task.commit.is_some(),
            )
        } else {
            prompt::work(
                &goal,
                &task.title,
                &task.brief,
                self.state.recipe.access,
                self.state.shares_folder(),
                task.note.as_deref(),
                &self.state.notes(Some(&task.id)),
                Checks {
                    command: self.state.recipe.check_command.as_deref(),
                    queue: queue.as_deref(),
                },
            )
        };
        self.launch(Some(task), level, Some(row.id), row.agent, prompt);
    }

    fn launch(
        &mut self,
        task: Option<&Task>,
        level: Level,
        row_id: Option<String>,
        agent: Agent,
        prompt: String,
    ) {
        let ceiling = self.state.recipe.access;
        let (access, copy, diff_from) = match level {
            Level::Work | Level::Strong => (
                ceiling,
                self.state.tip.clone().filter(|_| self.state.copies()),
                None,
            ),
            Level::Check => {
                let commit = task.and_then(|task| task.commit.clone());
                let base = commit.as_ref().and_then(|_| {
                    self.state
                        .attempts
                        .get(task?.attempt.as_deref()?)?
                        .base
                        .clone()
                });
                (Access::Read, commit, base)
            }
            Level::Lead => (
                Access::Read,
                self.state.tip.clone().filter(|tip| self.moved(tip)),
                None,
            ),
        };
        let attempt = Attempt {
            id: format!("a{}", self.state.launches() + 1),
            task_id: task.map(|task| task.id.clone()),
            level,
            row_id: row_id.clone(),
            agent: agent.clone(),
            session_id: Uuid::new_v4().to_string(),
            started_at: now(),
            base: copy.clone(),
            end: None,
        };
        let launch = Launch {
            run: run_ref(&self.state),
            attempt_id: attempt.id.clone(),
            session_id: attempt.session_id.clone(),
            title: task.map_or_else(|| self.state.title.clone(), |task| task.title.clone()),
            level,
            agent: agent.clone(),
            access,
            ceiling,
            prompt,
            copy,
            diff_from,
        };
        self.record(vec![Event::Started {
            attempt: attempt.clone(),
        }]);
        if self.broken {
            return;
        }
        let (stop, stopped) = watch::channel(false);
        let source = agent.source();
        lock(&self.shared.sources).started(&source);
        self.recent
            .push_back((Instant::now(), self.shared.host.weight(&agent)));
        self.flights.insert(
            attempt.id.clone(),
            Flight {
                task_id: attempt.task_id,
                level,
                row_id,
                source,
                at: Instant::now(),
                answered: false,
                stop,
            },
        );
        let host = Arc::clone(&self.shared.host);
        let report = Report {
            mail: self.mail.clone(),
            attempt_id: attempt.id.clone(),
            outcome: Outcome::Unknown,
        };
        let mail = self.mail.clone();
        let doing = self.mail.clone();
        tokio::spawn(async move {
            let id = attempt.id.clone();
            let signals = Signals {
                stop: stopped,
                answered: Box::new(move || {
                    let _ = mail.send(Msg::Answered(attempt.id));
                }),
                activity: Box::new(move |activity| {
                    let _ = doing.send(Msg::Doing(id.clone(), activity));
                }),
            };
            // Move the guard in whole, or it would report before the run ends.
            let mut report = report;
            report.outcome = host.run(launch, signals).await;
        });
    }

    /// Whether the merged result differs from the project the run started on.
    fn moved(&self, tip: &str) -> bool {
        matches!(&self.state.base, Some(Base::Copies { commit, .. }) if commit != tip)
    }
}
