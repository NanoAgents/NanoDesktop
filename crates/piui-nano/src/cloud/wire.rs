//! What the host passes to the WebView (`contracts/nano-cloud-v1.ts`): the
//! server's own records and turn journal events with their own field names,
//! known fields only, and the typed answers, frames and refusals.
//!
//! Server documents are read forward-compatibly: unknown fields are ignored
//! (a newer facade may add some) and dropped, so they never reach the WebView.
//! A known field of the wrong type, a number outside the WebView's safe
//! integers or an identifier outside its rule refuses the whole document
//! (`unsupported-server`). The WebView's decoder
//! (`apps/desktop/src/host-api/nanoCloudWire.ts`) is strict instead: it
//! refuses unknown fields, because the host emits only what this file names.
//!
//! The turn journal is the exception: a `message` event of an unknown `type`,
//! or of a known type whose payload does not have its known shape, becomes
//! the generic `unknown` message instead of failing the stream.

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::cursor::MAX_SAFE_INTEGER;
use crate::wire::NanoServerErrorCodeV1;

/// `NANO_CLOUD_PROTOCOL`: the literal `protocol: 1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct NanoCloudProtocolV1;

impl TryFrom<u8> for NanoCloudProtocolV1 {
    type Error = String;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        if value == 1 {
            Ok(Self)
        } else {
            Err(format!("unsupported Nano cloud protocol {value}"))
        }
    }
}

impl From<NanoCloudProtocolV1> for u8 {
    fn from(_: NanoCloudProtocolV1) -> Self {
        1
    }
}

/// [`MAX_SAFE_INTEGER`] as a signed bound: the server's numbers are `int`s and `long`s.
#[allow(clippy::cast_possible_wrap)]
const MAX: i64 = MAX_SAFE_INTEGER as i64;

/// A number the WebView represents exactly.
const fn safe(value: i64) -> bool {
    value >= -MAX && value <= MAX
}

/// A count or offset the WebView represents exactly.
const fn safe_count(value: i64) -> bool {
    value >= 0 && value <= MAX
}

/// A session id the server reports: absent, `null`, empty and blank all mean
/// "no session" (the server writes `string.Empty` for none, for instance in
/// a merged `final` event).
fn session(value: Option<String>) -> Option<String> {
    value.filter(|id| !id.trim().is_empty())
}

/// A server turn id: `Guid.ToString("N")` (`HermesChatTurn.Id`).
pub fn is_turn_id(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

// ---------------------------------------------------------------------------
// Server records
// ---------------------------------------------------------------------------

/// `HermesRuntimeSessionSummary` (`GET api/hermes/sessions`) without `model`
/// and `canDelete`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudConversationV1 {
    pub id: String,
    pub title: Option<String>,
    pub preview: Option<String>,
    pub source: Option<String>,
    pub message_count: i64,
    pub started_at_utc: Option<String>,
    pub last_active_at_utc: Option<String>,
    pub ended_at_utc: Option<String>,
    pub end_reason: Option<String>,
    pub pinned: bool,
    pub agent_id: i64,
    pub parent_session_id: Option<String>,
    pub group_chat_id: Option<i64>,
}

impl NanoCloudConversationV1 {
    fn checked(mut self) -> Option<Self> {
        self.parent_session_id = session(self.parent_session_id);
        (!self.id.trim().is_empty()
            && safe_count(self.message_count)
            && safe(self.agent_id)
            && self.group_chat_id.is_none_or(safe))
        .then_some(self)
    }
}

/// `HermesRuntimeMessageAttachment` without `url`, `fileId`, `source` and
/// `documentKey`: no resource address reaches the WebView.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudAttachmentV1 {
    /// Runtime-defined (open string).
    #[serde(rename = "type")]
    pub kind: String,
    pub name: Option<String>,
    pub mime_type: Option<String>,
    pub caption: Option<String>,
}

/// `HermesRuntimeToolStep`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudToolStepV1 {
    pub id: String,
    pub name: String,
    pub label: Option<String>,
    pub result: Option<String>,
    pub failed: bool,
}

/// `HermesRuntimeSessionMessage` without `sessionId` and `tokenCount`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudHistoryMessageV1 {
    pub id: Option<i64>,
    /// Runtime-defined (open string).
    pub role: String,
    pub content: String,
    pub reasoning: Option<String>,
    pub timestamp_utc: Option<String>,
    /// Runtime-defined (open string).
    pub finish_reason: Option<String>,
    pub tool_name: Option<String>,
    #[serde(default)]
    pub tool_steps: Vec<NanoCloudToolStepV1>,
    #[serde(default)]
    pub attachments: Vec<NanoCloudAttachmentV1>,
}

/// The answer of `GET api/hermes/sessions/{sessionId}/messages`. The runtime
/// resolves compacted history internally but echoes the requested session id;
/// the server's owner check refuses a different id before returning this page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudHistoryPageV1 {
    pub session_id: String,
    pub messages: Vec<NanoCloudHistoryMessageV1>,
    pub offset: i64,
    pub has_older: bool,
}

impl NanoCloudHistoryPageV1 {
    fn checked(self) -> Option<Self> {
        (!self.session_id.trim().is_empty()
            && safe_count(self.offset)
            && self
                .messages
                .iter()
                .all(|message| message.id.is_none_or(safe)))
        .then_some(self)
    }
}

/// `HermesChatTurnState.outcome`: a server enum, so a closed set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudTurnOutcomeV1 {
    Completed,
    Error,
    Stopped,
}

/// `HermesChatTurnState` without `costCredits` and `costShared`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudTurnStateV1 {
    pub turn_id: String,
    pub session_id: Option<String>,
    pub started_at_utc: String,
    pub completed_at_utc: Option<String>,
    pub outcome: Option<NanoCloudTurnOutcomeV1>,
}

impl NanoCloudTurnStateV1 {
    fn checked(mut self) -> Option<Self> {
        self.session_id = session(self.session_id);
        is_turn_id(&self.turn_id).then_some(self)
    }
}

/// Conversations of `GET .../cloud/sessions`, or `None` when the document
/// breaks a rule of this file.
pub(crate) fn conversations(value: Value) -> Option<Vec<NanoCloudConversationV1>> {
    serde_json::from_value::<Vec<NanoCloudConversationV1>>(value)
        .ok()?
        .into_iter()
        .map(NanoCloudConversationV1::checked)
        .collect()
}

pub(crate) fn history_page(value: Value) -> Option<NanoCloudHistoryPageV1> {
    serde_json::from_value::<NanoCloudHistoryPageV1>(value)
        .ok()?
        .checked()
}

pub(crate) fn turn_state(value: Value) -> Option<NanoCloudTurnStateV1> {
    serde_json::from_value::<NanoCloudTurnStateV1>(value)
        .ok()?
        .checked()
}

pub(crate) fn turn_states(value: Value) -> Option<Vec<NanoCloudTurnStateV1>> {
    serde_json::from_value::<Vec<NanoCloudTurnStateV1>>(value)
        .ok()?
        .into_iter()
        .map(NanoCloudTurnStateV1::checked)
        .collect()
}

// ---------------------------------------------------------------------------
// Turn journal
// ---------------------------------------------------------------------------

/// `CustomerChatStep.status`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudStepStatusV1 {
    Running,
    Completed,
}

/// `CustomerChatStep`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudStepV1 {
    pub id: Option<String>,
    pub tool: String,
    pub label: Option<String>,
    pub emoji: Option<String>,
    pub status: NanoCloudStepStatusV1,
}

/// `HermesApprovalInfo`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudApprovalV1 {
    pub request_id: String,
    /// Runtime-defined (open string).
    pub kind: String,
    pub command: Option<String>,
    pub description: Option<String>,
    pub timeout_seconds: Option<i64>,
    pub expires_at_utc: Option<String>,
    /// `null` while pending; runtime-defined result otherwise (open string).
    pub outcome: Option<String>,
}

/// `HermesDocumentEvent` without `url` and `changes`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudDocumentV1 {
    pub key: String,
    pub name: String,
    pub revision: Option<String>,
}

/// One `message` journal event (`NanoCloudMessageV1`). Text the server
/// writes itself (`error`, `progress`, `stopped`, the `step` caption) is not
/// passed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum CloudMessage {
    Text {
        session_id: Option<String>,
        text: Option<String>,
    },
    Final {
        session_id: Option<String>,
        text: Option<String>,
        answer_text: Option<String>,
        attachments: Vec<NanoCloudAttachmentV1>,
    },
    Error {
        session_id: Option<String>,
    },
    Step {
        session_id: Option<String>,
        step: NanoCloudStepV1,
    },
    Approval {
        session_id: Option<String>,
        approval: NanoCloudApprovalV1,
    },
    Break {
        session_id: Option<String>,
    },
    Document {
        session_id: Option<String>,
        document: NanoCloudDocumentV1,
    },
    Progress {
        session_id: Option<String>,
    },
    Steer {
        session_id: Option<String>,
        text: Option<String>,
    },
    Stopped {
        session_id: Option<String>,
    },
    Unknown {
        session_id: Option<String>,
    },
}

/// One numbered event of a turn journal (`NanoCloudJournalEventV1`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "name", rename_all = "kebab-case")]
pub enum JournalEvent {
    Message { seq: u64, message: CloudMessage },
    Complete { seq: u64 },
    Unknown { seq: u64 },
}

/// `NanoCloudProtocolProblemV1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProtocolProblem {
    MissingTurn,
    TurnMismatch,
    Unnumbered,
    BadSequence,
    Gap,
    InvalidFrame,
    FrameTooLarge,
    InvalidUtf8,
}

impl ProtocolProblem {
    /// Every problem, in contract order.
    pub const ALL: [Self; 8] = [
        Self::MissingTurn,
        Self::TurnMismatch,
        Self::Unnumbered,
        Self::BadSequence,
        Self::Gap,
        Self::InvalidFrame,
        Self::FrameTooLarge,
        Self::InvalidUtf8,
    ];
}

/// `NanoCloudStreamEndV1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "reason", rename_all = "kebab-case")]
pub enum StreamEnd {
    Complete,
    Failed,
    Ended,
    Interrupted,
    Revoked,
    Closed,
    ProtocolError { problem: ProtocolProblem },
}

/// `NanoCloudStreamFrameV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum StreamFrame {
    Event { event: JournalEvent },
    End { end: StreamEnd, cursor: u64 },
}

/// A nullable string field: `Err` when present with another type.
fn text_field(object: &Map<String, Value>, key: &str) -> Result<Option<String>, ()> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(()),
    }
}

/// A nested record of a known type: present, an object, of its known shape.
fn record<T: serde::de::DeserializeOwned>(object: &Map<String, Value>, key: &str) -> Result<T, ()> {
    match object.get(key) {
        Some(value @ Value::Object(_)) => serde_json::from_value(value.clone()).map_err(|_| ()),
        _ => Err(()),
    }
}

fn attachments(object: &Map<String, Value>) -> Result<Vec<NanoCloudAttachmentV1>, ()> {
    match object.get("attachments") {
        None => Ok(Vec::new()),
        Some(value @ Value::Array(_)) => serde_json::from_value(value.clone()).map_err(|_| ()),
        Some(_) => Err(()),
    }
}

/// Maps the payload of one `message` journal event (`CustomerChatStreamEvent`).
pub(crate) fn map_message(value: &Value) -> CloudMessage {
    let Some(object) = value.as_object() else {
        return CloudMessage::Unknown { session_id: None };
    };
    let Ok(session_id) = text_field(object, "sessionId").map(session) else {
        return CloudMessage::Unknown { session_id: None };
    };
    known_message(object, session_id.clone()).unwrap_or(CloudMessage::Unknown { session_id })
}

fn known_message(
    object: &Map<String, Value>,
    session_id: Option<String>,
) -> Result<CloudMessage, ()> {
    let kind = object.get("type").and_then(Value::as_str).ok_or(())?;
    Ok(match kind {
        "text" => CloudMessage::Text {
            session_id,
            text: text_field(object, "text")?,
        },
        "final" => CloudMessage::Final {
            session_id,
            text: text_field(object, "text")?,
            answer_text: text_field(object, "answerText")?,
            attachments: attachments(object)?,
        },
        "error" => CloudMessage::Error { session_id },
        "step" => CloudMessage::Step {
            session_id,
            step: record(object, "step")?,
        },
        "approval" => {
            let approval: NanoCloudApprovalV1 = record(object, "approval")?;
            if approval.request_id.trim().is_empty() || !approval.timeout_seconds.is_none_or(safe) {
                return Err(());
            }
            CloudMessage::Approval {
                session_id,
                approval,
            }
        }
        "break" => CloudMessage::Break { session_id },
        "document" => {
            let document: NanoCloudDocumentV1 = record(object, "document")?;
            if document.key.trim().is_empty() {
                return Err(());
            }
            CloudMessage::Document {
                session_id,
                document,
            }
        }
        "progress" => CloudMessage::Progress { session_id },
        "steer" => CloudMessage::Steer {
            session_id,
            text: text_field(object, "text")?,
        },
        "stopped" => CloudMessage::Stopped { session_id },
        _ => return Err(()),
    })
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/// `NanoCloudErrorCodeV1`: the `{ code }` of a refused command. The
/// `Display` text is English and holds no server text, token or URL.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, thiserror::Error)]
#[serde(rename_all = "kebab-case")]
pub enum NanoCloudErrorCodeV1 {
    #[error("the cloud request is not valid")]
    Invalid,
    #[error("safe mode is on")]
    SafeMode,
    #[error("the request is not for the current cloud location")]
    StaleFence,
    #[error("sign in to Nano first")]
    SignInRequired,
    #[error("this device was signed out of Nano")]
    DeviceRevoked,
    #[error("this Nano Desktop version is older than the server accepts")]
    ClientTooOld,
    #[error("the sign-in does not allow this request")]
    ScopeMissing,
    #[error("the cloud is not available")]
    FeatureUnavailable,
    #[error("this Nano mode is locked")]
    ModeLocked,
    #[error("the Nano workspace was not found")]
    WorkspaceNotFound,
    #[error("there is no active profile in this workspace")]
    ProfileUnavailable,
    #[error("the conversation was not found")]
    NotFound,
    #[error("the turn was not found")]
    TurnNotFound,
    #[error("the turn has finished")]
    TurnNotRunning,
    #[error("the approval request is closed")]
    ApprovalNotPending,
    #[error("Nano credits are used up")]
    CreditsExhausted,
    #[error("Nano rate limit reached")]
    RateLimited,
    #[error("the Nano server could not be reached")]
    Offline,
    #[error("the cloud agent is unavailable")]
    UpstreamUnavailable,
    #[error("the Nano server answered outside the cloud contract")]
    UnsupportedServer,
}

impl NanoCloudErrorCodeV1 {
    /// Every code, in contract order.
    pub const ALL: [Self; 20] = [
        Self::Invalid,
        Self::SafeMode,
        Self::StaleFence,
        Self::SignInRequired,
        Self::DeviceRevoked,
        Self::ClientTooOld,
        Self::ScopeMissing,
        Self::FeatureUnavailable,
        Self::ModeLocked,
        Self::WorkspaceNotFound,
        Self::ProfileUnavailable,
        Self::NotFound,
        Self::TurnNotFound,
        Self::TurnNotRunning,
        Self::ApprovalNotPending,
        Self::CreditsExhausted,
        Self::RateLimited,
        Self::Offline,
        Self::UpstreamUnavailable,
        Self::UnsupportedServer,
    ];

    /// The cloud code of an account failure of
    /// [`crate::account::NanoAccount::send_authorized`] or the meta read.
    pub(crate) const fn from_account(error: crate::NanoError) -> Self {
        use crate::NanoError as E;
        match error {
            E::Invalid => Self::Invalid,
            E::SafeMode => Self::SafeMode,
            E::SignInRequired | E::SignInCancelled | E::SignInTimeout | E::SignInFailed => {
                Self::SignInRequired
            }
            E::DeviceRevoked => Self::DeviceRevoked,
            E::ClientTooOld => Self::ClientTooOld,
            E::UnsupportedServer => Self::UnsupportedServer,
            E::WorkspaceNotFound => Self::WorkspaceNotFound,
            E::CreditsExhausted => Self::CreditsExhausted,
            E::ModeLocked => Self::ModeLocked,
            E::RateLimited => Self::RateLimited,
            E::FeatureUnavailable => Self::FeatureUnavailable,
            // No answer from the server; the remaining codes are host-local
            // and never come from a request.
            E::Offline | E::Busy | E::CredentialStoreFailed | E::BrowserFailed => Self::Offline,
        }
    }

    /// The code of a desktop API error body code (docs/NANO_DESKTOP_API.md section 6).
    const fn from_server(code: NanoServerErrorCodeV1) -> Self {
        use NanoServerErrorCodeV1 as S;
        match code {
            S::InvalidRequest | S::PayloadTooLarge => Self::Invalid,
            S::Unauthorized | S::TokenExpired => Self::SignInRequired,
            S::ScopeMissing => Self::ScopeMissing,
            S::DeviceRevoked => Self::DeviceRevoked,
            S::CreditsExhausted | S::SubscriptionExpired => Self::CreditsExhausted,
            S::ModeNotInPlan => Self::ModeLocked,
            S::FeatureNotInPlan | S::DesktopLocalDisabled => Self::FeatureUnavailable,
            S::WorkspaceNotFound => Self::WorkspaceNotFound,
            S::ClientTooOld => Self::ClientTooOld,
            S::RateLimited => Self::RateLimited,
            S::UpstreamUnavailable | S::Internal => Self::UpstreamUnavailable,
        }
    }

    /// The code of a refusal without a known error code, by HTTP status.
    const fn from_status(status: u16) -> Self {
        match status {
            401 => Self::SignInRequired,
            402 => Self::CreditsExhausted,
            403 => Self::FeatureUnavailable,
            413 => Self::Invalid,
            426 => Self::ClientTooOld,
            429 => Self::RateLimited,
            500..=599 => Self::UpstreamUnavailable,
            _ => Self::UnsupportedServer,
        }
    }
}

/// A refused command: `{ "code": ... }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, thiserror::Error)]
#[error("{code}")]
pub struct NanoCloudErrorV1 {
    pub code: NanoCloudErrorCodeV1,
}

impl From<NanoCloudErrorCodeV1> for NanoCloudErrorV1 {
    fn from(code: NanoCloudErrorCodeV1) -> Self {
        Self { code }
    }
}

/// The operation a refusal answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Operation {
    Context,
    Business,
    Catalog,
    Launch,
    Conversations,
    History,
    Send,
    TurnEvents,
    Turns,
    Stop,
    Approval,
}

/// What a refused response means.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Refusal {
    /// `409 message_answered` of a send: the answer is in this conversation's history.
    Answered(Option<String>),
    /// `409 turn_busy` of a send.
    Busy,
    /// `404 turn_not_found` of a reconnect: the server no longer knows the turn.
    TurnLost,
    /// A refused send that does not establish that the server did not accept
    /// the message ([`send_refusal`]): its outcome is unknown.
    Ambiguous,
    Error(NanoCloudErrorCodeV1),
}

/// The proposed error body of the facade: the desktop envelope with an open
/// `code` (the family adds its own codes) and, for `message_answered`, a
/// top-level `sessionId`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ErrorBody {
    error: ErrorDetail,
    #[serde(default)]
    session_id: Option<String>,
}

#[derive(Deserialize)]
struct ErrorDetail {
    code: String,
}

/// Classifies a refused response of `operation` by status and error body.
/// Codes are case-sensitive; an unknown code is read as if there were none.
/// `profile_changed` (the profile the host named in `X-Nano-Cloud-Profile`
/// is not the account's profile any more) is `stale-fence`.
///
/// For a send this is only the classification: what the host answers is
/// [`send_refusal`].
pub(crate) fn refusal(operation: Operation, status: u16, body: &[u8]) -> Refusal {
    let parsed = serde_json::from_slice::<ErrorBody>(body).ok();
    let code = parsed.as_ref().map(|body| body.error.code.as_str());
    match (operation, status, code) {
        (
            Operation::Business | Operation::Launch,
            404,
            Some("case_not_found" | "context_not_found"),
        ) => {
            return Refusal::Error(NanoCloudErrorCodeV1::NotFound);
        }
        (Operation::Business | Operation::Launch, 409, Some("case_conflict")) => {
            return Refusal::Error(NanoCloudErrorCodeV1::Invalid);
        }
        (Operation::Send, 409, Some("message_answered")) => {
            return Refusal::Answered(session(parsed.and_then(|body| body.session_id)));
        }
        (Operation::Send, 409, Some("turn_busy")) => return Refusal::Busy,
        (Operation::TurnEvents, 404, Some("turn_not_found")) => return Refusal::TurnLost,
        _ => {}
    }
    Refusal::Error(match code {
        Some("turn_not_found") => NanoCloudErrorCodeV1::TurnNotFound,
        Some("turn_not_running") => NanoCloudErrorCodeV1::TurnNotRunning,
        Some("approval_not_pending") => NanoCloudErrorCodeV1::ApprovalNotPending,
        Some("session_not_found" | "agent_not_found") => NanoCloudErrorCodeV1::NotFound,
        Some("profile_unavailable") => NanoCloudErrorCodeV1::ProfileUnavailable,
        Some("profile_changed") => NanoCloudErrorCodeV1::StaleFence,
        Some(code) => NanoServerErrorCodeV1::ALL
            .into_iter()
            .find(|known| known.as_str() == code)
            .map_or(
                NanoCloudErrorCodeV1::from_status(status),
                NanoCloudErrorCodeV1::from_server,
            ),
        None => NanoCloudErrorCodeV1::from_status(status),
    })
}

/// The refusals that establish that the facade did not accept a send: the
/// typed codes it answers before it hands the message to the turn hub, each
/// at its contract status (docs/NANO_DESKTOP_API.md sections 6 and 12).
/// `internal` and `upstream_unavailable` are not among them: they can be
/// written after the message was accepted. A `401` never gets here: the
/// account boundary answers it (one refresh and one retry).
const SEND_REFUSALS: [(u16, &str); 16] = [
    (400, "invalid_request"),
    (400, "profile_unavailable"),
    (402, "credits_exhausted"),
    (402, "subscription_expired"),
    (403, "scope_missing"),
    (403, "mode_not_in_plan"),
    (403, "feature_not_in_plan"),
    (403, "desktop_local_disabled"),
    (404, "workspace_not_found"),
    (404, "agent_not_found"),
    (409, "message_answered"),
    (409, "turn_busy"),
    (409, "profile_changed"),
    (413, "payload_too_large"),
    (426, "client_too_old"),
    (429, "rate_limited"),
];

/// What a refused send answers. Only a typed refusal of [`SEND_REFUSALS`] in
/// the desktop envelope establishes that the server did not accept the
/// message; every other answer — a body outside the envelope (a proxy's
/// page), no or an unknown code, a known code at another status, `internal`,
/// `upstream_unavailable`, any other status — leaves the acceptance unknown
/// ([`Refusal::Ambiguous`]), because a proxy or the server may have written
/// it after the message was accepted.
pub(crate) fn send_refusal(status: u16, body: &[u8]) -> Refusal {
    let code = serde_json::from_slice::<ErrorBody>(body)
        .ok()
        .map(|body| body.error.code);
    match code {
        Some(code) if SEND_REFUSALS.contains(&(status, code.as_str())) => {
            refusal(Operation::Send, status, body)
        }
        _ => Refusal::Ambiguous,
    }
}

// ---------------------------------------------------------------------------
// The cloud location context
// ---------------------------------------------------------------------------

/// `kind: "cloud"`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudKindV1 {
    Cloud,
}

/// `CloudWorkLocationV1` (contracts/work-location-v1.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudLocationV1 {
    pub kind: NanoCloudKindV1,
    pub account_id: String,
    pub workspace_id: String,
    pub profile_id: String,
}

impl NanoCloudLocationV1 {
    /// `workLocationKeyV1`: the JSON text of `["cloud", accountId,
    /// workspaceId, profileId]`, exactly as `JSON.stringify` writes it for
    /// strings without lone surrogates (which a Rust string cannot hold).
    pub fn key(&self) -> String {
        serde_json::Value::from(vec![
            "cloud",
            self.account_id.as_str(),
            self.workspace_id.as_str(),
            self.profile_id.as_str(),
        ])
        .to_string()
    }
}

/// `CloudFamilyIdV1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudFamilyIdV1 {
    Conversations,
}

/// `CloudFamilyV1`: the only family and version this host supports.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct NanoCloudFamilyV1 {
    pub id: NanoCloudFamilyIdV1,
    pub version: u8,
}

/// `CloudLocationContextV1`.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudLocationContextV1 {
    pub location: NanoCloudLocationV1,
    pub account_generation: u64,
    pub families: Vec<NanoCloudFamilyV1>,
    /// Opaque host-issued stamp of the adopted cloud ownership boundary.
    /// Always populated by `NanoCloud::context()` when `context` is `Some`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custody_stamp: Option<String>,
}

impl fmt::Debug for NanoCloudLocationContextV1 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NanoCloudLocationContextV1")
            .field("location", &self.location)
            .field("account_generation", &self.account_generation)
            .field("families", &self.families)
            .field(
                "custody_stamp",
                &self.custody_stamp.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

/// The proposed context answer of the facade (`NanoCloudContextWireV1`).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContextWire {
    account_id: String,
    workspace_id: String,
    profile_id: String,
    families: Vec<FamilyWire>,
}

#[derive(Deserialize)]
struct FamilyWire {
    id: String,
    version: u64,
}

/// The proposed profile id: `prf_` and the decimal server profile id
/// (`HermesProfileDb.Id`, a positive `int`) without sign or leading zero,
/// mirroring `NanoDesktopProtocol.FormatWorkspaceId`/`TryParseWorkspaceId`
/// for `ws_`. One profile has exactly one spelling, so equal location keys
/// mean equal owners.
pub fn is_profile_id(value: &str) -> bool {
    value.strip_prefix("prf_").is_some_and(|digits| {
        !digits.is_empty()
            && digits.len() <= 10
            && !digits.starts_with('0')
            && digits.bytes().all(|byte| byte.is_ascii_digit())
            && digits.parse::<u64>().is_ok_and(|id| id <= i32::MAX as u64)
    })
}

/// The context of a facade answer read under `generation` for the selected
/// `workspace`: `Ok(None)` when it names no family this host supports, `Err`
/// when it breaks a rule. Families this host does not know are ignored;
/// the same family and version twice is a malformed answer.
pub(crate) fn context(
    value: Value,
    workspace: &str,
    generation: u64,
) -> Result<Option<NanoCloudLocationContextV1>, ()> {
    let wire: ContextWire = serde_json::from_value(value).map_err(|_| ())?;
    if wire.account_id.trim().is_empty()
        || wire.workspace_id != workspace
        || !is_profile_id(&wire.profile_id)
    {
        return Err(());
    }
    let mut seen: Vec<(&str, u64)> = Vec::new();
    for family in &wire.families {
        let entry = (family.id.as_str(), family.version);
        if seen.contains(&entry) {
            return Err(());
        }
        seen.push(entry);
    }
    if !seen.contains(&("conversations", 1)) {
        return Ok(None);
    }
    Ok(Some(NanoCloudLocationContextV1 {
        location: NanoCloudLocationV1 {
            kind: NanoCloudKindV1::Cloud,
            account_id: wire.account_id,
            workspace_id: wire.workspace_id,
            profile_id: wire.profile_id,
        },
        account_generation: generation,
        families: vec![NanoCloudFamilyV1 {
            id: NanoCloudFamilyIdV1::Conversations,
            version: 1,
        }],
        custody_stamp: None,
    }))
}
