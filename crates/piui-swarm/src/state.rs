//! A run as the fold of its journal.

use crate::host::Base;
use crate::model::{
    Access, Agent, AttemptOutcome, AttemptView, Block, Changes, Level, PauseReason, Recipe,
    RunStatus, RunSummary, SwarmErrorCode, TaskDetail, TaskStatus, TaskView,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Planning,
    Working,
    Summing,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Standing {
    Active,
    Paused { reason: PauseReason },
    Done { error: Option<SwarmErrorCode> },
    Failed { error: SwarmErrorCode },
    Stopped,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Queued,
    Working,
    Collecting,
    Reviewing,
    Merging,
    Done,
    Failed,
    Uncertain,
}

impl Stage {
    #[must_use]
    pub const fn settled(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Uncertain)
    }

    const fn view(self) -> TaskStatus {
        match self {
            Self::Queued => TaskStatus::Queued,
            Self::Working | Self::Collecting => TaskStatus::Running,
            Self::Reviewing => TaskStatus::Checking,
            Self::Merging => TaskStatus::Merging,
            Self::Done => TaskStatus::Done,
            Self::Failed => TaskStatus::Failed,
            Self::Uncertain => TaskStatus::Uncertain,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub brief: String,
    pub stage: Stage,
    /// Work attempts that ended with an answer or a failure of their own.
    pub spent: u32,
    pub reviews: u32,
    pub conflicts: u32,
    pub verified: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<u32>,
    /// The collected change, waiting for its review and merge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    /// The last work attempt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempt: Option<String>,
}

impl Task {
    #[must_use]
    pub fn new(id: String, title: String, brief: String) -> Self {
        Self {
            id,
            title,
            brief,
            stage: Stage::Queued,
            spent: 0,
            reviews: 0,
            conflicts: 0,
            verified: false,
            note: None,
            files: None,
            commit: None,
            attempt: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    pub level: Level,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
    pub agent: Agent,
    pub session_id: String,
    pub started_at: String,
    /// The commit its copy started from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<End>,
}

impl Attempt {
    /// Whether it took part of its row's share: one that met a limit or never
    /// ran did not.
    #[must_use]
    pub fn counts(&self) -> bool {
        self.end.as_ref().is_none_or(|end| {
            !matches!(
                end.outcome,
                AttemptOutcome::Limited | AttemptOutcome::Stopped
            )
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct End {
    pub outcome: AttemptOutcome,
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "e", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Event {
    Created {
        workspace_id: String,
        title: String,
        goal: String,
        recipe: Recipe,
        phase: Phase,
    },
    Opened {
        base: Base,
    },
    Planned {
        tasks: Vec<Task>,
    },
    Started {
        attempt: Attempt,
    },
    Ended {
        attempt_id: String,
        end: End,
    },
    /// The task's whole new state.
    Task {
        task: Task,
    },
    /// Written before the branch moves; `Merged` follows once it has.
    Merging {
        task_id: String,
        old: String,
        new: String,
        files: u32,
    },
    Merged {
        task: Task,
        tip: String,
        files: u32,
    },
    /// The branch did not take the merge; `tip` is where somebody else moved it.
    MergeDropped {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tip: Option<String>,
    },
    Phase {
        phase: Phase,
    },
    Standing {
        standing: Standing,
    },
    Recipe {
        recipe: Recipe,
    },
    /// A row (an empty id is the lead) that cannot start until the person
    /// goes on or changes it.
    Blocked {
        level: Level,
        row_id: String,
        block: Block,
    },
    Answered {
        text: String,
    },
    /// Everything up to `tip` is in the project folder.
    Applied {
        tip: String,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Intent {
    pub task_id: String,
    pub old: String,
    pub new: String,
    pub files: u32,
}

#[derive(Clone, Debug)]
pub struct RunState {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub goal: String,
    pub recipe: Recipe,
    pub created_at: String,
    pub updated_at: String,
    /// Events folded so far; also the revision the interface compares.
    pub revision: u64,
    pub phase: Phase,
    pub standing: Standing,
    pub base: Option<Base>,
    pub tip: Option<String>,
    pub tasks: Vec<Task>,
    index: BTreeMap<String, usize>,
    pub attempts: BTreeMap<String, Attempt>,
    order: Vec<String>,
    /// Launches made before the person last let the run go on.
    settled_launches: usize,
    pub waves: u32,
    pub intent: Option<Intent>,
    pub changed_files: u32,
    pub answer: Option<String>,
    pub applied: Option<String>,
    /// Lead answers in a row the host could not use.
    pub lead_misses: u32,
    pub blocked: BTreeMap<(Level, String), Block>,
}

impl RunState {
    /// The first event of a run; `None` when it is not `Created`.
    #[must_use]
    pub fn create(id: &str, at: &str, event: &Event) -> Option<Self> {
        let Event::Created {
            workspace_id,
            title,
            goal,
            recipe,
            phase,
        } = event
        else {
            return None;
        };
        Some(Self {
            id: id.to_owned(),
            workspace_id: workspace_id.clone(),
            title: title.clone(),
            goal: goal.clone(),
            recipe: recipe.clone(),
            created_at: at.to_owned(),
            updated_at: at.to_owned(),
            revision: 1,
            phase: *phase,
            standing: Standing::Active,
            base: None,
            tip: None,
            tasks: Vec::new(),
            index: BTreeMap::new(),
            attempts: BTreeMap::new(),
            order: Vec::new(),
            settled_launches: 0,
            waves: 0,
            intent: None,
            changed_files: 0,
            answer: None,
            applied: None,
            lead_misses: 0,
            blocked: BTreeMap::new(),
        })
    }

    pub fn apply(&mut self, at: &str, event: &Event) {
        self.revision += 1;
        self.updated_at = at.to_owned();
        match event {
            Event::Created { .. } => {}
            Event::Opened { base } => {
                if let Base::Copies { commit, .. } = base {
                    self.tip = Some(commit.clone());
                }
                self.base = Some(base.clone());
            }
            Event::Planned { tasks } => {
                self.waves += 1;
                self.lead_misses = 0;
                for task in tasks {
                    self.index.insert(task.id.clone(), self.tasks.len());
                    self.tasks.push(task.clone());
                }
            }
            Event::Started { attempt } => {
                if matches!(attempt.level, Level::Work | Level::Strong)
                    && let Some(task) = self.task_mut(attempt.task_id.as_deref())
                {
                    task.stage = Stage::Working;
                    task.attempt = Some(attempt.id.clone());
                }
                self.order.push(attempt.id.clone());
                self.attempts.insert(attempt.id.clone(), attempt.clone());
            }
            Event::Ended { attempt_id, end } => {
                if let Some(attempt) = self.attempts.get_mut(attempt_id) {
                    attempt.end = Some(end.clone());
                    if attempt.level == Level::Lead
                        && matches!(end.outcome, AttemptOutcome::Answer | AttemptOutcome::Failed)
                    {
                        self.lead_misses += 1;
                    }
                }
            }
            Event::Task { task } => self.put(task),
            Event::Merging {
                task_id,
                old,
                new,
                files,
            } => {
                self.intent = Some(Intent {
                    task_id: task_id.clone(),
                    old: old.clone(),
                    new: new.clone(),
                    files: *files,
                });
            }
            Event::Merged { task, tip, files } => {
                self.put(task);
                self.tip = Some(tip.clone());
                self.changed_files = *files;
                self.intent = None;
            }
            Event::MergeDropped { tip } => {
                self.intent = None;
                if tip.is_some() {
                    self.tip.clone_from(tip);
                }
            }
            Event::Phase { phase } => {
                self.phase = *phase;
                self.lead_misses = 0;
            }
            Event::Standing { standing } => {
                self.standing = *standing;
                if *standing == Standing::Active {
                    self.settled_launches = self.order.len();
                    self.blocked.clear();
                }
                self.lead_misses = 0;
            }
            Event::Recipe { recipe } => {
                let old = std::mem::replace(&mut self.recipe, recipe.clone());
                self.blocked
                    .retain(|(level, _), _| old.rows(*level) == recipe.rows(*level));
            }
            Event::Blocked {
                level,
                row_id,
                block,
            } => {
                self.blocked.insert((*level, row_id.clone()), *block);
            }
            Event::Answered { text } => self.answer = Some(text.clone()),
            Event::Applied { tip } => self.applied = Some(tip.clone()),
        }
    }

    fn put(&mut self, task: &Task) {
        if let Some(slot) = self.index.get(&task.id).copied() {
            self.tasks[slot] = task.clone();
        }
    }

    fn task_mut(&mut self, id: Option<&str>) -> Option<&mut Task> {
        let slot = *self.index.get(id?)?;
        self.tasks.get_mut(slot)
    }

    #[must_use]
    pub fn task(&self, id: &str) -> Option<&Task> {
        self.tasks.get(*self.index.get(id)?)
    }

    #[must_use]
    pub fn launches(&self) -> usize {
        self.order.len()
    }

    /// Launches since the person last let the run go on.
    #[must_use]
    pub fn recent_launches(&self) -> usize {
        self.order.len() - self.settled_launches
    }

    pub fn attempts_in_order(&self) -> impl Iterator<Item = &Attempt> {
        self.order.iter().filter_map(|id| self.attempts.get(id))
    }

    /// The report of a task's last work attempt.
    #[must_use]
    pub fn report(&self, task: &Task) -> &str {
        task.attempt
            .as_ref()
            .and_then(|id| self.attempts.get(id))
            .and_then(|attempt| attempt.end.as_ref())
            .and_then(|end| end.text.as_deref())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn copies(&self) -> bool {
        matches!(self.base, Some(Base::Copies { .. }))
    }

    /// A repeated attempt could act twice on the same files.
    #[must_use]
    pub fn shares_folder(&self) -> bool {
        matches!(self.base, Some(Base::Folder)) && self.recipe.access != Access::Read
    }

    #[must_use]
    pub fn status(&self) -> RunStatus {
        match self.standing {
            Standing::Active => match self.phase {
                Phase::Planning => RunStatus::Planning,
                Phase::Working => RunStatus::Working,
                Phase::Summing => RunStatus::Summing,
            },
            Standing::Paused { .. } => RunStatus::Paused,
            Standing::Done { .. } => RunStatus::Done,
            Standing::Failed { .. } => RunStatus::Failed,
            Standing::Stopped => RunStatus::Stopped,
        }
    }

    #[must_use]
    pub fn summary(&self) -> RunSummary {
        let count = |stage| self.tasks.iter().filter(|task| task.stage == stage).count();
        RunSummary {
            id: self.id.clone(),
            workspace_id: self.workspace_id.clone(),
            title: self.title.clone(),
            status: self.status(),
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
            done: u32::try_from(count(Stage::Done)).unwrap_or(u32::MAX),
            total: u32::try_from(self.tasks.len()).unwrap_or(u32::MAX),
        }
    }

    #[must_use]
    pub fn changes(&self) -> Option<Changes> {
        let Some(Base::Copies { branch, commit }) = &self.base else {
            return None;
        };
        (self.tip.as_ref() != Some(commit)).then(|| Changes {
            branch: branch.clone(),
            files: self.changed_files,
            applied: self.applied == self.tip,
        })
    }

    #[must_use]
    pub fn task_view(&self, task: &Task) -> TaskView {
        // While a review runs, its session is the one at work.
        let attempt = self
            .attempts
            .get(task.attempt.as_deref().unwrap_or_default());
        TaskView {
            id: task.id.clone(),
            title: task.title.clone(),
            status: task.stage.view(),
            attempts: task.spent + u32::from(task.stage == Stage::Working),
            level: attempt.map(|attempt| attempt.level),
            row_id: attempt.and_then(|attempt| attempt.row_id.clone()),
            session_id: attempt.map(|attempt| attempt.session_id.clone()),
            verified: task.verified,
            note: task.note.clone().filter(|_| task.stage != Stage::Done),
            files: task.files,
        }
    }

    #[must_use]
    pub fn detail(&self, task_id: &str) -> Option<TaskDetail> {
        let task = self.task(task_id)?;
        Some(TaskDetail {
            task: self.task_view(task),
            brief: task.brief.clone(),
            attempts: self
                .attempts_in_order()
                .filter(|attempt| attempt.task_id.as_deref() == Some(task_id))
                .map(|attempt| AttemptView {
                    id: attempt.id.clone(),
                    level: attempt.level,
                    row_id: attempt.row_id.clone(),
                    harness: attempt.agent.harness.clone(),
                    model_name: attempt.agent.model_name(),
                    session_id: attempt.session_id.clone(),
                    outcome: attempt
                        .end
                        .as_ref()
                        .map_or(AttemptOutcome::Running, |end| end.outcome),
                    started_at: attempt.started_at.clone(),
                    ended_at: attempt.end.as_ref().map(|end| end.at.clone()),
                    text: attempt.end.as_ref().and_then(|end| end.text.clone()),
                })
                .collect(),
        })
    }

    /// What a restart must write before the run can go on: nothing of the old
    /// process survives, so every open attempt has ended.
    #[must_use]
    pub fn recovery(&self, at: &str) -> Vec<Event> {
        let mut events = Vec::new();
        for attempt in self
            .attempts_in_order()
            .filter(|attempt| attempt.end.is_none())
        {
            events.push(Event::Ended {
                attempt_id: attempt.id.clone(),
                end: End {
                    outcome: AttemptOutcome::Stopped,
                    at: at.to_owned(),
                    text: None,
                },
            });
        }
        for task in self
            .tasks
            .iter()
            .filter(|task| task.stage == Stage::Working)
        {
            let mut task = task.clone();
            task.stage = if self.shares_folder() {
                Stage::Uncertain
            } else {
                Stage::Queued
            };
            events.push(Event::Task { task });
        }
        if self.standing == Standing::Active {
            events.push(Event::Standing {
                standing: Standing::Paused {
                    reason: PauseReason::Restart,
                },
            });
        }
        events
    }
}
