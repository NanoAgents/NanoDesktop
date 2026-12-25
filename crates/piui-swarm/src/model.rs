//! Wire types of `contracts/swarm-v2.ts` and recipe validation.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const SWARM_PROTOCOL: u8 = 2;
pub const SWARM_CHANGED_EVENT_V2: &str = "piui://swarm-changed-v2";
pub const SWARM_ACTIVITY_EVENT_V2: &str = "piui://swarm-activity-v2";
/// Entries of one `feed` answer.
pub const MAX_FEED: u32 = 100;
pub const MAX_CONCURRENT: u32 = 100;
pub const MAX_TASKS: u32 = 500;
pub const MAX_ATTEMPTS: u32 = 5;
pub const MAX_SHARE: u32 = 100;
const MAX_TEXT_BYTES: usize = 256 * 1024;
const MAX_LABEL_CHARS: usize = 400;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Lead,
    Work,
    Strong,
    Check,
}

/// The harness's own model identity, passed through unchanged.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelRef {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_levels: Option<Vec<String>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServiceTier {
    Fast,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Agent {
    pub harness: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<ModelRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service_tier: Option<ServiceTier>,
}

impl Agent {
    /// One sign-in: rows that share it share its limits.
    #[must_use]
    pub fn source(&self) -> String {
        match self
            .model
            .as_ref()
            .and_then(|model| model.provider.as_deref())
        {
            Some(provider) if !matches!(self.harness.as_str(), "claude-code" | "codex") => {
                format!("{}/{provider}", self.harness)
            }
            _ => self.harness.clone(),
        }
    }

    /// The model name a person reads, when the row names one.
    #[must_use]
    pub fn model_name(&self) -> Option<String> {
        self.model.as_ref().map(|model| model.name.clone())
    }

    fn same_model(&self, other: &Self) -> bool {
        self.harness == other.harness
            && self
                .model
                .as_ref()
                .map(|model| (&model.provider, &model.id))
                == other
                    .model
                    .as_ref()
                    .map(|model| (&model.provider, &model.id))
    }

    /// How independent `self` is as a reviewer of `author`'s work: another
    /// harness, then another model, then the same one.
    #[must_use]
    pub fn distance(&self, author: &Self) -> u8 {
        if self.harness != author.harness {
            2
        } else {
            u8::from(!self.same_model(author))
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub id: String,
    pub share: u32,
    #[serde(flatten)]
    pub agent: Agent,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Read,
    Write,
    Full,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OnLimit {
    Wait,
    Others,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Recipe {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lead: Option<Agent>,
    pub work: Vec<Row>,
    pub strong: Vec<Row>,
    pub check: Vec<Row>,
    pub access: Access,
    pub concurrent: u32,
    pub max_tasks: u32,
    pub attempts: u32,
    pub on_limit: OnLimit,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_command: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProblemCode {
    NoRows,
    NoShare,
    NoTasks,
    HarnessUnavailable,
    NeedsFullAccess,
    CodexSandboxUnverified,
    /// This git cannot put the agents' copies together.
    GitOutdated,
    CommandNeedsWrite,
    Invalid,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub code: ProblemCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<Level>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
}

impl Problem {
    #[must_use]
    pub fn at(code: ProblemCode, level: Level, row_id: Option<&str>) -> Self {
        Self {
            code,
            level: Some(level),
            row_id: row_id.map(str::to_owned),
        }
    }

    #[must_use]
    pub const fn whole(code: ProblemCode) -> Self {
        Self {
            code,
            level: None,
            row_id: None,
        }
    }
}

fn plain(value: &str, max_chars: usize) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= max_chars
        && !value.chars().any(char::is_control)
}

fn valid_agent(agent: &Agent) -> bool {
    plain(&agent.harness, 64)
        && agent.model.as_ref().is_none_or(|model| {
            plain(&model.id, MAX_LABEL_CHARS)
                && plain(&model.name, MAX_LABEL_CHARS)
                && model
                    .provider
                    .as_deref()
                    .is_none_or(|provider| plain(provider, MAX_LABEL_CHARS))
        })
        && agent
            .thinking_level
            .as_deref()
            .is_none_or(|level| plain(level, 64) && agent.model.is_some())
}

impl Recipe {
    #[must_use]
    pub fn rows(&self, level: Level) -> &[Row] {
        match level {
            Level::Lead => &[],
            Level::Work => &self.work,
            Level::Strong => &self.strong,
            Level::Check => &self.check,
        }
    }

    /// The rows a repeated task uses: `strong` when it has any, else `work`.
    #[must_use]
    pub fn repeat_level(&self) -> Level {
        if self.strong.is_empty() {
            Level::Work
        } else {
            Level::Strong
        }
    }

    #[must_use]
    pub fn agent(&self, level: Level, row_id: Option<&str>) -> Option<&Agent> {
        match level {
            Level::Lead => self.lead.as_ref(),
            _ => self
                .rows(level)
                .iter()
                .find(|row| Some(row.id.as_str()) == row_id)
                .map(|row| &row.agent),
        }
    }

    /// Shape problems; what a harness can do is the host's to judge.
    #[must_use]
    pub fn problems(&self) -> Vec<Problem> {
        let mut problems = Vec::new();
        if self.work.is_empty() {
            problems.push(Problem::at(ProblemCode::NoRows, Level::Work, None));
        }
        for level in [Level::Work, Level::Strong, Level::Check] {
            problems.extend(rows_problems(level, self.rows(level)));
        }
        let mut ids = BTreeSet::new();
        let unique = [&self.work, &self.strong, &self.check]
            .into_iter()
            .flatten()
            .all(|row| ids.insert(row.id.as_str()));
        if !unique
            || self.lead.as_ref().is_some_and(|lead| !valid_agent(lead))
            || !(1..=MAX_CONCURRENT).contains(&self.concurrent)
            || !(1..=MAX_TASKS).contains(&self.max_tasks)
            || !(1..=MAX_ATTEMPTS).contains(&self.attempts)
            || self
                .check_command
                .as_deref()
                .is_some_and(|command| !plain(command, 2000))
        {
            problems.push(Problem::whole(ProblemCode::Invalid));
        }
        if self.check_command.is_some() && self.access == Access::Read {
            problems.push(Problem::whole(ProblemCode::CommandNeedsWrite));
        }
        problems
    }
}

/// Problems of one level's rows.
#[must_use]
pub fn rows_problems(level: Level, rows: &[Row]) -> Vec<Problem> {
    let mut problems = Vec::new();
    if !rows.is_empty() && rows.iter().all(|row| row.share == 0) {
        problems.push(Problem::at(ProblemCode::NoShare, level, None));
    }
    for row in rows {
        if !plain(&row.id, 64) || row.share > MAX_SHARE || !valid_agent(&row.agent) {
            problems.push(Problem::at(ProblemCode::Invalid, level, Some(&row.id)));
        }
    }
    problems
}

/// Trimmed text a person or an agent wrote, bounded; `None` when empty.
#[must_use]
pub fn bounded(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| clip(text, MAX_TEXT_BYTES).to_owned())
}

/// `text` cut to at most `max` bytes on a character boundary.
#[must_use]
pub fn clip(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SwarmErrorCode {
    SafeMode,
    InvalidArgument,
    NotFound,
    Conflict,
    NotTrusted,
    IoError,
    GitFailed,
    ApplyConflict,
    LeadFailed,
    SignInRequired,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error, Serialize)]
#[error("swarm request refused: {code:?}")]
pub struct SwarmError {
    pub code: SwarmErrorCode,
}

impl SwarmError {
    #[must_use]
    pub const fn new(code: SwarmErrorCode) -> Self {
        Self { code }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    Planning,
    Working,
    Summing,
    Paused,
    Done,
    Failed,
    Stopped,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PauseReason {
    Person,
    Restart,
    NoRows,
    Launches,
    /// A work tree stands on the result branch.
    Branch,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskStatus {
    Queued,
    Running,
    Checking,
    Merging,
    Done,
    Failed,
    Uncertain,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    pub id: String,
    pub title: String,
    pub status: TaskStatus,
    pub attempts: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<Level>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<u32>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AttemptOutcome {
    Running,
    Answer,
    Limited,
    Failed,
    Stopped,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttemptView {
    pub id: String,
    pub level: Level,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
    pub harness: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    pub session_id: String,
    pub outcome: AttemptOutcome,
    pub started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetail {
    pub task: TaskView,
    pub brief: String,
    pub attempts: Vec<AttemptView>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Block {
    SignIn,
    Unavailable,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowFact {
    pub level: Level,
    pub row_id: String,
    pub started: u32,
    pub running: u32,
    pub done: u32,
    pub failed: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<Block>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limited_until: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub branch: String,
    pub files: u32,
    pub applied: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSummary {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub status: RunStatus,
    pub created_at: String,
    pub updated_at: String,
    pub done: u32,
    pub total: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunView {
    #[serde(flatten)]
    pub summary: RunSummary,
    pub revision: u64,
    pub goal: String,
    pub recipe: Recipe,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pause_reason: Option<PauseReason>,
    pub tasks: Vec<TaskView>,
    pub rows: Vec<RowFact>,
    pub running: u32,
    pub agents: Vec<AgentView>,
    pub last_seq: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<SwarmErrorCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changes: Option<Changes>,
}

/// Who an agent or a speaker of the feed is to the person. `strong` attempts
/// are made by `work` agents.
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Lead,
    Work,
    Check,
    Person,
    Host,
}

impl Role {
    #[must_use]
    pub const fn of(level: Level) -> Self {
        match level {
            Level::Lead => Self::Lead,
            Level::Work | Level::Strong => Self::Work,
            Level::Check => Self::Check,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActivityKind {
    Thinking,
    Writing,
    Tool,
}

/// What an agent does this second. Never saved; the words are untrusted.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub kind: ActivityKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityItem {
    pub attempt_id: String,
    pub activity: Activity,
}

/// A place in the run: its attempts follow one another under one number.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentView {
    pub role: Role,
    pub number: u32,
    pub busy: bool,
    pub done: u32,
    pub attempt_id: String,
    pub level: Level,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
    pub harness: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    pub outcome: AttemptOutcome,
    pub started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity: Option<Activity>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Speaker {
    pub role: Role,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    Goal,
    Message,
    Plan,
    Report,
    Note,
    Accepted,
    Returned,
    Failed,
    Limited,
    Answer,
    Status,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryStatus {
    Paused,
    Resumed,
    Stopped,
    Done,
    Failed,
    Applied,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub seq: u64,
    pub at: String,
    pub kind: EntryKind,
    pub from: Speaker,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub about: Option<Speaker>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub titles: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<EntryStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pause_reason: Option<PauseReason>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRecipe {
    pub id: String,
    pub name: String,
    pub recipe: Recipe,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Command {
    Recipes,
    SaveRecipe {
        #[serde(default)]
        id: Option<String>,
        name: String,
        recipe: Recipe,
    },
    DeleteRecipe {
        id: String,
    },
    Check {
        workspace_id: String,
        recipe: Recipe,
    },
    Start {
        workspace_id: String,
        recipe: Recipe,
        goal: String,
        #[serde(default)]
        items: Option<Vec<String>>,
        #[serde(default)]
        title: Option<String>,
    },
    Runs {
        #[serde(default)]
        workspace_id: Option<String>,
    },
    Run {
        run_id: String,
    },
    Task {
        run_id: String,
        task_id: String,
    },
    Feed {
        run_id: String,
        #[serde(default)]
        before: Option<u64>,
        #[serde(default)]
        after: Option<u64>,
        #[serde(default)]
        limit: Option<u32>,
    },
    Entry {
        run_id: String,
        seq: u64,
    },
    Say {
        run_id: String,
        text: String,
    },
    Pause {
        run_id: String,
    },
    Resume {
        run_id: String,
    },
    Stop {
        run_id: String,
    },
    Retry {
        run_id: String,
        #[serde(default)]
        task_ids: Option<Vec<String>>,
    },
    SetConcurrent {
        run_id: String,
        concurrent: u32,
    },
    SetRows {
        run_id: String,
        level: Level,
        rows: Vec<Row>,
    },
    Apply {
        run_id: String,
    },
    DeleteRun {
        run_id: String,
    },
}

impl Command {
    /// Whether safe mode still answers it.
    #[must_use]
    pub const fn reads_only(&self) -> bool {
        matches!(
            self,
            Self::Recipes
                | Self::Check { .. }
                | Self::Runs { .. }
                | Self::Run { .. }
                | Self::Task { .. }
                | Self::Feed { .. }
                | Self::Entry { .. }
        )
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Reply {
    Recipes { recipes: Vec<SavedRecipe> },
    Check { problems: Vec<Problem> },
    Runs { runs: Vec<RunSummary> },
    Run { run: Box<RunView> },
    Task { detail: Box<TaskDetail> },
    Feed { entries: Vec<Entry>, more: bool },
    Entry { entry: Box<Entry> },
    Ok,
}
