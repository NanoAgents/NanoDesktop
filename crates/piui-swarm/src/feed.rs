//! The run as a chat: what was asked, planned, handed over and judged.
//!
//! The feed is folded from the journal like the rest of a run. A record names
//! the attempt whose words it shows, and the words are read when the entry is
//! asked for.

use crate::model::{
    AttemptOutcome, Entry, EntryKind, EntryStatus, Level, PauseReason, Role, Speaker, clip,
};
use crate::prompt::{self, Verdict};
use crate::state::{End, Event, RunState, Stage, Standing};
use std::borrow::Cow;
use std::sync::Arc;

const SHORT_BYTES: usize = 2000;
const LONG_BYTES: usize = 16 * 1024;
const PLAN_TITLES: usize = 5;

#[derive(Clone, Debug)]
enum Voice {
    Person,
    Host,
    Attempt(String),
}

#[derive(Clone, Debug)]
enum Body {
    Nothing,
    Goal,
    /// Words of the journal that belong to no attempt's report.
    Text(Arc<str>),
    Plan {
        first: usize,
        count: usize,
    },
    // The rest is read from the end of the speaker's attempt.
    Report,
    Note,
    Blocked,
    Verdict,
    Reason,
    Status(EntryStatus, Option<PauseReason>),
}

#[derive(Clone, Debug)]
pub(crate) struct Record {
    at: String,
    kind: EntryKind,
    from: Voice,
    /// The work attempt a verdict is about.
    about: Option<String>,
    task: Option<usize>,
    body: Body,
}

impl Record {
    fn new(at: &str, kind: EntryKind, from: Voice, body: Body) -> Self {
        Self {
            at: at.to_owned(),
            kind,
            from,
            about: None,
            task: None,
            body,
        }
    }

    pub(crate) fn goal(at: &str) -> Self {
        Self::new(at, EntryKind::Goal, Voice::Person, Body::Goal)
    }
}

impl RunState {
    /// Adds what `event` says to the feed. Called before the event is folded,
    /// so the run still shows what it was.
    pub(crate) fn tell(&mut self, at: &str, event: &Event) {
        match event {
            Event::Planned { tasks, person } if !tasks.is_empty() => {
                let person = *person || self.recipe.lead.is_none() || !self.lead_spoke;
                let from = if person {
                    Voice::Person
                } else {
                    self.lead_voice()
                };
                let body = Body::Plan {
                    first: self.tasks.len(),
                    count: tasks.len(),
                };
                self.feed.push(Record::new(at, EntryKind::Plan, from, body));
            }
            Event::Ended { attempt_id, end } => self.tell_end(at, attempt_id, end),
            Event::Task { task } => {
                let Some(slot) = self.position(&task.id) else {
                    return;
                };
                let old = &self.tasks[slot];
                let returned = matches!(old.stage, Stage::Collecting | Stage::Merging)
                    && matches!(task.stage, Stage::Queued | Stage::Failed | Stage::Uncertain);
                if let Some(note) = task.note.as_deref().filter(|_| returned) {
                    let body = Body::Text(note.into());
                    self.feed.push(Record {
                        about: old.attempt.clone(),
                        task: Some(slot),
                        ..Record::new(at, EntryKind::Returned, Voice::Host, body)
                    });
                }
            }
            Event::Standing { standing } => {
                let (status, from, reason) = match standing {
                    Standing::Paused { reason } => {
                        let from = if *reason == PauseReason::Person {
                            Voice::Person
                        } else {
                            Voice::Host
                        };
                        (EntryStatus::Paused, from, Some(*reason))
                    }
                    Standing::Active => {
                        let rested = matches!(
                            self.standing,
                            Standing::Paused { .. } | Standing::Stopped | Standing::Failed { .. }
                        );
                        // A message that woke the run already says it went on.
                        if !rested || self.woken {
                            return;
                        }
                        (EntryStatus::Resumed, Voice::Person, None)
                    }
                    Standing::Stopped => (EntryStatus::Stopped, Voice::Person, None),
                    Standing::Failed { .. } => (EntryStatus::Failed, Voice::Host, None),
                    // A lead's result says it by itself.
                    Standing::Done { error } => {
                        if self.recipe.lead.is_some() && error.is_none() {
                            return;
                        }
                        (EntryStatus::Done, Voice::Host, None)
                    }
                };
                let body = Body::Status(status, reason);
                self.feed
                    .push(Record::new(at, EntryKind::Status, from, body));
            }
            Event::Applied { .. } => {
                let body = Body::Status(EntryStatus::Applied, None);
                self.feed
                    .push(Record::new(at, EntryKind::Status, Voice::Person, body));
            }
            Event::Said { text } => {
                let body = Body::Text(text.as_str().into());
                self.feed
                    .push(Record::new(at, EntryKind::Message, Voice::Person, body));
            }
            Event::Replied { text } => {
                let body = Body::Text(text.as_str().into());
                let from = self.lead_voice();
                self.feed
                    .push(Record::new(at, EntryKind::Message, from, body));
            }
            Event::Answered { text } => {
                let body = Body::Text(text.as_str().into());
                let from = self.lead_voice();
                self.feed
                    .push(Record::new(at, EntryKind::Answer, from, body));
            }
            _ => {}
        }
    }

    fn lead_voice(&self) -> Voice {
        self.lead_attempt
            .clone()
            .map_or(Voice::Host, Voice::Attempt)
    }

    fn tell_end(&mut self, at: &str, attempt_id: &str, end: &End) {
        let Some(attempt) = self.attempts.get(attempt_id) else {
            return;
        };
        let level = attempt.level;
        let task = attempt.task_id.as_deref().and_then(|id| self.position(id));
        let record = |kind, body| Record {
            task,
            ..Record::new(at, kind, Voice::Attempt(attempt_id.to_owned()), body)
        };
        let text = end.text.as_deref();
        match end.outcome {
            AttemptOutcome::Answer => match level {
                Level::Lead => {}
                Level::Work | Level::Strong => {
                    let first = match text {
                        None => record(EntryKind::Failed, Body::Nothing),
                        Some(text) if prompt::blocked(text).is_some() => {
                            record(EntryKind::Failed, Body::Blocked)
                        }
                        Some(_) => record(EntryKind::Report, Body::Report),
                    };
                    self.feed.push(first);
                    if text.and_then(prompt::note).is_some() {
                        self.feed.push(record(EntryKind::Note, Body::Note));
                    }
                }
                Level::Check => {
                    let kind = match text.map(prompt::verdict) {
                        Some(Verdict::Pass) => EntryKind::Accepted,
                        Some(Verdict::Fail(_)) => EntryKind::Returned,
                        _ => return,
                    };
                    let about = task.and_then(|slot| self.tasks[slot].attempt.clone());
                    self.feed.push(Record {
                        about,
                        ..record(kind, Body::Verdict)
                    });
                }
            },
            AttemptOutcome::Failed => self.feed.push(record(EntryKind::Failed, Body::Reason)),
            AttemptOutcome::Limited => self.feed.push(record(EntryKind::Limited, Body::Reason)),
            AttemptOutcome::Stopped if text.is_some() => {
                self.feed.push(record(EntryKind::Failed, Body::Reason));
            }
            AttemptOutcome::Stopped | AttemptOutcome::Running => {}
        }
    }

    #[must_use]
    pub fn last_seq(&self) -> u64 {
        u64::try_from(self.feed.len()).unwrap_or(u64::MAX)
    }

    /// At most `limit` entries, oldest first: those after `after`, else the
    /// latest ones before `before`. The flag says whether more lie that way.
    #[must_use]
    pub fn page(
        &self,
        before: Option<u64>,
        after: Option<u64>,
        limit: usize,
    ) -> (Vec<Entry>, bool) {
        let all = self.feed.len();
        let index = |seq: u64| usize::try_from(seq).map_or(all, |seq| seq.min(all));
        let (from, to, more) = match after {
            Some(after) => {
                let from = index(after);
                let to = from.saturating_add(limit).min(all);
                (from, to, to < all)
            }
            None => {
                let to = before.map_or(all, |before| index(before.saturating_sub(1)));
                let from = to.saturating_sub(limit);
                (from, to, from > 0)
            }
        };
        let entries = (from..to)
            .map(|at| self.build(at, &self.feed[at], false))
            .collect();
        (entries, more)
    }

    /// One entry with its whole text.
    #[must_use]
    pub fn entry(&self, seq: u64) -> Option<Entry> {
        let at = usize::try_from(seq.checked_sub(1)?).ok()?;
        Some(self.build(at, self.feed.get(at)?, true))
    }

    fn speaker(&self, attempt_id: &str) -> Speaker {
        let Some(attempt) = self.attempts.get(attempt_id) else {
            return nobody(Role::Host);
        };
        Speaker {
            role: Role::of(attempt.level),
            number: self.numbers.get(attempt_id).copied(),
            harness: Some(attempt.agent.harness.clone()),
            model_name: attempt.agent.model_name(),
        }
    }

    fn build(&self, at: usize, record: &Record, whole: bool) -> Entry {
        let (from, said) = match &record.from {
            Voice::Person => (nobody(Role::Person), None),
            Voice::Host => (nobody(Role::Host), None),
            Voice::Attempt(id) => (
                self.speaker(id),
                self.attempts
                    .get(id)
                    .and_then(|attempt| attempt.end.as_ref())
                    .and_then(|end| end.text.as_deref()),
            ),
        };
        let task = record.task.and_then(|slot| self.tasks.get(slot));
        let mut entry = Entry {
            seq: u64::try_from(at + 1).unwrap_or(u64::MAX),
            at: record.at.clone(),
            kind: record.kind,
            from,
            about: record.about.as_deref().map(|id| self.speaker(id)),
            task_id: task.map(|task| task.id.clone()),
            task_title: task.map(|task| task.title.clone()),
            text: None,
            cut: false,
            count: None,
            titles: None,
            status: None,
            pause_reason: None,
        };
        let text: Option<Cow<'_, str>> = match &record.body {
            Body::Nothing => None,
            Body::Goal => Some(self.goal.as_str().into()),
            Body::Text(text) => Some(text.as_ref().into()),
            Body::Plan { first, count } => {
                entry.count = u32::try_from(*count).ok();
                let tasks = self.tasks.iter().skip(*first);
                entry.titles = Some(
                    tasks
                        .take(PLAN_TITLES.min(*count))
                        .map(|task| task.title.clone())
                        .collect(),
                );
                None
            }
            Body::Report => said.map(|text| prompt::without_note(text).into()),
            Body::Note => said.and_then(prompt::note).map(Into::into),
            Body::Blocked => said.and_then(prompt::blocked).map(Into::into),
            Body::Verdict => match said.map(prompt::verdict) {
                Some(Verdict::Fail(reason)) => Some(reason.into()),
                _ => None,
            },
            Body::Reason => said.map(Into::into),
            Body::Status(status, reason) => {
                entry.status = Some(*status);
                entry.pause_reason = *reason;
                None
            }
        };
        if let Some(text) = text.filter(|text| !text.is_empty()) {
            let most = match record.kind {
                _ if whole => usize::MAX,
                EntryKind::Goal | EntryKind::Message | EntryKind::Answer => LONG_BYTES,
                _ => SHORT_BYTES,
            };
            let shown = clip(&text, most);
            entry.cut = shown.len() < text.len();
            entry.text = Some(shown.to_owned());
        }
        entry
    }
}

fn nobody(role: Role) -> Speaker {
    Speaker {
        role,
        number: None,
        harness: None,
        model_name: None,
    }
}
