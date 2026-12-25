//! The tail's wire contract (`contracts/chat-tail-v1.ts`) and its stored state.

use chrono::{DateTime, Utc};
use piui_runtime::workspace_runtime::{HarnessKind, WorkspaceModel};
use serde::{Deserialize, Serialize};

pub(crate) const CHANGED_EVENT: &str = "piui://chat-tail-v1";
pub(crate) const MESSAGE_PREFIX: &str = "Next step from Nano Desktop:";
/// Ends the person's message, so that the author leaves the steps alone.
pub(crate) const NOTE_PREFIX: &str =
    "[Nano Desktop does these steps after your answer, do not do them yourself:";
pub(super) const MAX_REVIEWERS: usize = 4;
pub(super) const MAX_ROUNDS: u32 = 2;
/// The same steps used this often are offered as the project's own.
const OFFER_AFTER: u32 = 3;
const KNOWN_STEPS: usize = 20;
const COMMAND_CHARS: usize = 1000;
const DEPLOY_CHARS: usize = 4000;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReviewerModel {
    pub provider: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Reviewer {
    pub harness: HarnessKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<ReviewerModel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
}

impl Reviewer {
    pub(super) fn workspace_model(&self) -> Option<WorkspaceModel> {
        self.model.as_ref().map(|model| WorkspaceModel {
            id: model.id.clone(),
            name: model.name.clone().unwrap_or_else(|| model.id.clone()),
            provider: (!model.provider.is_empty()).then(|| model.provider.clone()),
            thinking_levels: None,
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub(crate) enum Step {
    Check { command: String },
    Review { reviewers: Vec<Reviewer> },
    Commit {},
    Pr {},
    Deploy { text: String },
}

impl Step {
    const fn rank(&self) -> u8 {
        match self {
            Self::Check { .. } => 0,
            Self::Review { .. } => 1,
            Self::Commit {} => 2,
            Self::Pr {} => 3,
            Self::Deploy { .. } => 4,
        }
    }
}

/// Non-empty, in the fixed order, each kind once, within its bounds.
pub(super) fn valid(steps: &[Step]) -> bool {
    let text = |value: &str, limit: usize| {
        !value.trim().is_empty() && value.chars().count() <= limit && !value.contains('\0')
    };
    !steps.is_empty()
        && steps.windows(2).all(|pair| pair[0].rank() < pair[1].rank())
        && steps.iter().all(|step| match step {
            // One line: what the person saw is all that runs.
            Step::Check { command } => {
                text(command, COMMAND_CHARS) && !command.contains(['\n', '\r'])
            }
            Step::Review { reviewers } => (1..=MAX_REVIEWERS).contains(&reviewers.len()),
            Step::Commit {} | Step::Pr {} => true,
            Step::Deploy { text: words } => text(words, DEPLOY_CHARS),
        })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum TailState {
    Armed,
    Running,
    Paused,
    NeedsYou,
    Done,
    Stopped,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Activity {
    Author,
    Checking,
    Reviewing,
    Fixing,
    Finishing,
    Limit,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Reason {
    Question,
    NothingChanged,
    AuthorFailed,
    AuthorStopped,
    NotDone,
    CheckFailed,
    CheckUnavailable,
    RemarksLeft,
    ReviewFailed,
    Deploy,
    Restarted,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ReviewState {
    Waiting,
    Running,
    Approved,
    Remarks,
    Failed,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Review {
    pub reviewer: Reviewer,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub state: ReviewState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CheckResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Tail {
    pub session_id: String,
    pub revision: u64,
    pub state: TailState,
    pub steps: Vec<Step>,
    pub step: usize,
    pub round: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<Activity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
    pub reviews: Vec<Review>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check: Option<CheckResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_files: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resumes_at: Option<DateTime<Utc>>,
    pub started_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<DateTime<Utc>>,
}

/// What the engine needs besides the visible state. Commits are the ids of
/// snapshots of the chat's folder.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Document {
    pub tail: Tail,
    /// The folder before the person's message.
    pub base: Option<String>,
    /// The folder the reviewers read last.
    pub reviewed: Option<String>,
    /// The last commit before the author was asked to commit.
    #[serde(default)]
    pub head: Option<String>,
    /// What the author was doing when it stopped or a limit hit.
    pub author: Option<Activity>,
    /// The author's turn still to be read follows this one. A restarted chat
    /// counts its turns anew.
    #[serde(skip)]
    pub turn: Option<u64>,
    /// The author's turn after the last remarks ended.
    #[serde(default)]
    pub answered: bool,
    pub check_fixes: u32,
    pub deploy_approved: bool,
    /// The project's own steps, not asked for in this message: an answer that
    /// changed nothing ends them without a word.
    #[serde(default)]
    pub habit: bool,
}

impl Document {
    /// The work stops: what the author was doing is kept aside.
    pub(super) fn keep_author(&mut self) {
        let tail = &mut self.tail;
        if tail.activity != Some(Activity::Limit) {
            self.author = tail.activity.filter(|activity| {
                matches!(
                    activity,
                    Activity::Author | Activity::Fixing | Activity::Finishing
                )
            });
        }
        tail.activity = None;
        tail.resumes_at = None;
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ProjectDocument {
    pub workspace_id: String,
    pub used: Vec<UsedSteps>,
    pub muted: Vec<Vec<Step>>,
    pub always: Option<Vec<Step>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct UsedSteps {
    pub steps: Vec<Step>,
    pub count: u32,
}

impl ProjectDocument {
    /// The last used steps come first.
    pub(super) fn use_steps(&mut self, steps: &[Step]) {
        let known = self.used.iter().position(|used| used.steps == steps);
        let mut used = known.map_or_else(
            || UsedSteps {
                steps: steps.to_vec(),
                count: 0,
            },
            |index| self.used.remove(index),
        );
        used.count = used.count.saturating_add(1);
        self.used.insert(0, used);
        self.used.truncate(KNOWN_STEPS);
    }

    pub(super) fn offer(&self) -> Option<Vec<Step>> {
        let last = self.used.first()?;
        (self.always.is_none() && last.count >= OFFER_AFTER && !self.muted.contains(&last.steps))
            .then(|| last.steps.clone())
    }

    fn commands(&self) -> impl Iterator<Item = &String> {
        self.used.iter().flat_map(|used| {
            used.steps.iter().filter_map(|step| match step {
                Step::Check { command } => Some(command),
                _ => None,
            })
        })
    }

    pub(super) fn view(&self, workspace_id: &str, found: Vec<String>) -> Project {
        let mut checks: Vec<String> = Vec::new();
        for command in self.commands().cloned().chain(found) {
            if checks.len() < 8 && !checks.contains(&command) {
                checks.push(command);
            }
        }
        Project {
            workspace_id: workspace_id.to_owned(),
            checks,
            always: self.always.clone(),
            offer: self.offer(),
            last: self.used.first().map(|used| used.steps.clone()),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Project {
    pub workspace_id: String,
    pub checks: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub always: Option<Vec<Step>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offer: Option<Vec<Step>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last: Option<Vec<Step>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum When {
    AfterTurn,
    Now,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Command {
    Get {
        session_id: String,
    },
    List {},
    Start {
        session_id: String,
        steps: Vec<Step>,
        when: When,
    },
    Pause {
        session_id: String,
    },
    Resume {
        session_id: String,
    },
    Approve {
        session_id: String,
    },
    Stop {
        session_id: String,
    },
    Dismiss {
        session_id: String,
    },
    Project {
        workspace_id: String,
    },
    Always {
        workspace_id: String,
        #[serde(default)]
        steps: Option<Vec<Step>>,
    },
    Mute {
        workspace_id: String,
        steps: Vec<Step>,
    },
}

#[derive(Clone, Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum CommandResult {
    Tail {
        session_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        tail: Option<Tail>,
    },
    Tails {
        tails: Vec<Tail>,
    },
    Project {
        project: Project,
    },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Changed {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail: Option<Tail>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ErrorCode {
    Invalid,
    UnknownSession,
    NotAllowed,
    NoGit,
    ReviewerUnsupported,
    CommandsRefused,
    Busy,
    ReadOnly,
    Io,
    Unavailable,
}

impl ErrorCode {
    const fn message(self) -> &'static str {
        match self {
            Self::Invalid => "These steps are not valid.",
            Self::UnknownSession => "This chat was not found.",
            Self::NotAllowed => "This chat cannot have next steps.",
            Self::NoGit => "A review needs a git repository with at least one commit.",
            Self::ReviewerUnsupported => "This agent cannot be limited to reading.",
            Self::CommandsRefused => {
                "The permissions of this chat refuse the commands these steps need."
            }
            Self::Busy => "This chat already has steps in progress.",
            Self::ReadOnly => "Next steps are unavailable in safe mode.",
            Self::Io => "The steps could not be saved. Nothing was changed.",
            Self::Unavailable => "The step could not be started.",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct TailError {
    pub code: ErrorCode,
    pub message: &'static str,
}

impl From<ErrorCode> for TailError {
    fn from(code: ErrorCode) -> Self {
        Self {
            code,
            message: code.message(),
        }
    }
}
