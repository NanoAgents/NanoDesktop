//! The turn cursor (`contracts/nano-cloud-v1.ts`, "The cursor rule").
//!
//! The server numbers each journal event with its position from 1
//! (`HermesChatTurn.Append`), replays the journal after a sequence without
//! holes (`HermesChatTurn.Read`) and streams a resumed send from the start
//! (`StreamChatThroughTurnAsync`). So for each numbered event: at or below
//! the cursor it is a duplicate and dropped, the next number is accepted,
//! anything else is a gap and never accepted silently.

use serde_json::Value;

use super::sse::SseFrame;
use super::wire::{CloudMessage, JournalEvent, ProtocolProblem, is_turn_id, map_message};

/// `Number.MAX_SAFE_INTEGER`: the largest sequence the WebView represents
/// exactly. The same bound as the account generation of a `HostFenceV1`
/// (`contracts/work-location-v1.ts`); the server's sequence is an `int`.
pub const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// The verdict of the cursor rule for one numbered event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CursorVerdict {
    Accept,
    Drop,
    Gap,
}

/// The cursor rule: `seq <= cursor` drops, `cursor + 1` accepts, else a gap.
pub const fn cursor_verdict(cursor: u64, seq: u64) -> CursorVerdict {
    if seq <= cursor {
        CursorVerdict::Drop
    } else if seq - cursor == 1 {
        CursorVerdict::Accept
    } else {
        CursorVerdict::Gap
    }
}

/// A decimal sequence from 1 without sign, leading zero or whitespace, at most
/// [`MAX_SAFE_INTEGER`].
fn parse_seq(id: &str) -> Option<u64> {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes[0] == b'0' || !bytes.iter().all(u8::is_ascii_digit) {
        return None;
    }
    id.parse::<u64>()
        .ok()
        .filter(|seq| *seq <= MAX_SAFE_INTEGER)
}

/// The unnumbered `turn` frame that opens every turn stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnStart {
    pub turn_id: String,
    pub session_id: Option<String>,
}

fn turn_start(id: Option<&str>, event: &str, data: &str) -> Option<TurnStart> {
    if id.is_some() || event != "message" {
        return None;
    }
    let Ok(Value::Object(object)) = serde_json::from_str::<Value>(data) else {
        return None;
    };
    if object.get("type").and_then(Value::as_str) != Some("turn") {
        return None;
    }
    let turn_id = object
        .get("turnId")
        .and_then(Value::as_str)
        .filter(|turn| is_turn_id(turn))?;
    // `HermesChatTurn.SessionId` is trimmed and `null` until the runtime named
    // the conversation; a blank value is read as none, as in journal events.
    let session_id = match object.get("sessionId") {
        None | Some(Value::Null) => None,
        Some(Value::String(session)) if session.trim().is_empty() => None,
        Some(Value::String(session)) => Some(session.clone()),
        Some(_) => return None,
    };
    Some(TurnStart {
        turn_id: turn_id.to_owned(),
        session_id,
    })
}

/// What one frame does to the cursor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CursorStep {
    /// A comment: nothing changes.
    Ignore,
    /// The opening `turn` frame was accepted.
    Start(TurnStart),
    /// A duplicate (`seq <= cursor`).
    Drop,
    /// The next event; the cursor is now its `seq`.
    Accept(JournalEvent),
    /// The stream broke the contract; the cursor did not move.
    Problem(ProtocolProblem),
}

/// The cursor of one turn stream.
#[derive(Debug, Clone)]
pub(crate) struct TurnCursor {
    expected: Option<String>,
    started: bool,
    last: u64,
    complete: bool,
    failed: bool,
}

impl TurnCursor {
    /// `expected`: the turn a reconnect asked for (`None` for a send);
    /// `after`: the last accepted `seq`, `0` for none.
    pub(crate) fn new(expected: Option<String>, after: u64) -> Self {
        Self {
            expected,
            started: false,
            last: after,
            complete: false,
            failed: false,
        }
    }

    /// The last accepted `seq`.
    pub(crate) const fn last(&self) -> u64 {
        self.last
    }

    /// The `complete` event was accepted.
    pub(crate) const fn complete(&self) -> bool {
        self.complete
    }

    /// An `error` message was accepted.
    pub(crate) const fn failed(&self) -> bool {
        self.failed
    }

    pub(crate) fn step(&mut self, frame: SseFrame) -> CursorStep {
        let SseFrame::Event { id, event, data } = frame else {
            return CursorStep::Ignore;
        };
        if !self.started {
            return match turn_start(id.as_deref(), &event, &data) {
                None => CursorStep::Problem(ProtocolProblem::MissingTurn),
                Some(start)
                    if self
                        .expected
                        .as_deref()
                        .is_some_and(|expected| expected != start.turn_id) =>
                {
                    CursorStep::Problem(ProtocolProblem::TurnMismatch)
                }
                Some(start) => {
                    self.started = true;
                    CursorStep::Start(start)
                }
            };
        }
        let Some(id) = id else {
            return CursorStep::Problem(ProtocolProblem::Unnumbered);
        };
        let Some(seq) = parse_seq(&id) else {
            return CursorStep::Problem(ProtocolProblem::BadSequence);
        };
        match cursor_verdict(self.last, seq) {
            CursorVerdict::Drop => return CursorStep::Drop,
            CursorVerdict::Gap => return CursorStep::Problem(ProtocolProblem::Gap),
            CursorVerdict::Accept => {}
        }
        let event = match event.as_str() {
            "message" => {
                let Ok(Value::Object(object)) = serde_json::from_str::<Value>(&data) else {
                    return CursorStep::Problem(ProtocolProblem::InvalidFrame);
                };
                let message = map_message(&Value::Object(object));
                if matches!(message, CloudMessage::Error { .. }) {
                    self.failed = true;
                }
                JournalEvent::Message { seq, message }
            }
            // The server writes `{}`; nothing of it is used.
            "complete" => {
                self.complete = true;
                JournalEvent::Complete { seq }
            }
            _ => JournalEvent::Unknown { seq },
        };
        self.last = seq;
        CursorStep::Accept(event)
    }
}
