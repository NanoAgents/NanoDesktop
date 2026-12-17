//! Nano cloud rich v1 (ADR-084) extends the cloud location on
//! top of the conversations family — the live policy, steering a running
//! turn, search, deletion (the end of a temporary conversation), a branch
//! from a message, linked conversations that change only by the user's
//! explicit decision, files picked through the system dialog and uploaded
//! with the web chat's resumable protocol, a send with attachments, history
//! pages whose attachments carry owner-bound file handles, and saving a
//! server file to a dialog-granted path. Not group chats, team or task
//! automation.
//!
//! The Tauri host exposes this family only under the matching context.
//! Unit tests run against the in-process facade in tests/fake.rs.
//!
//! # Boundary
//!
//! - **One location owner.** This module reads no context and keeps no
//!   location: every command is admitted by the location state of
//!   [`NanoCloud`] with `admit_family(fence, "conversations", 2)` — safe mode
//!   `safe-mode`, a stale or signed-out fence `stale-fence`, a location
//!   that did not declare the pair `feature-unavailable`, each decided under
//!   one lock and without a request.
//! - Every request goes through `NanoAccount::send_authorized` with the
//!   admitted generation and names the location's profile in
//!   `X-Nano-Cloud-Profile`; `409 profile_changed` ends the location
//!   (`stale-fence`). No token, header, URL, path or server text reaches an
//!   answer; records carry known fields only.
//! - **Custody of a request.** A request is bound to its whole admission:
//!   the account custody and location epoch (`NanoCloud::binding`) and the
//!   scope of its handles, which includes the main-window document. It is
//!   sent only while all of them still hold when it is about to go — after
//!   whatever the command awaited before it (a hash, a chunk read) — and it
//!   is cut, its token refresh and retry included, once one of them ends; a
//!   cut is no answer. A streamed body asks the same custody before every
//!   piece and part it yields.
//! - **Handles.** Picked files, server files and delivered documents are
//!   opaque handles (`handles.rs`) of one scope: the custody and location
//!   epoch of their admission and the main-window document. Another scope
//!   drops every handle (`handle-unknown`); a save in progress is cut once
//!   its scope ended and removes its partial file. A save replaces its
//!   target only inside one decision that holds the family's, the account's
//!   and the location's state locks (`Held`), so no custody change completes
//!   between that decision and the rename.
//! - **Unknown outcomes.** An effect whose acceptance is not established —
//!   no answer, a refusal that does not prove non-acceptance, a 2xx whose
//!   body cannot be read, an answer after its custody ended — answers
//!   `unconfirmed` (an upload `paused: interrupted`, a send `interrupted`)
//!   and keeps its identity. Nothing here repeats a request by itself.
//! - **Transfers.** Files stream from disk on the blocking pool
//!   (`transfer.rs`): one chunk of the server's hinted size per upload step,
//!   the whole file in one streamed request when the runtime has no
//!   resumable uploads, and a hand-built multipart body for a send. No file
//!   goes through IPC and nothing holds a whole file in memory. Transfers
//!   have no total deadline of their own (the client's connect and read
//!   timeouts apply); JSON reads and small effects keep `API_TIMEOUT` like
//!   the v1 commands.

pub mod cases;
mod handles;
mod transfer;
mod upload;
mod wire;

#[cfg(test)]
mod tests;

use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use bytes::Bytes;
use reqwest::header::{ACCEPT, CONTENT_LENGTH, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::watch;
use url::Url;

use crate::net::{API_TIMEOUT, MAX_API_BODY, MAX_ERROR_BODY, read_capped};
use crate::wire::NanoModeIdV1;

use super::stream::Binding as _;
use super::wire as cloud_wire;
use super::{
    AccountBinding, Admitted, Answer, MAX_QUERY_INT, MAX_SAFE_INTEGER, NANO_CLOUD_HISTORY_PAGE_MAX,
    NanoCloud, NanoCloudErrorCodeV1, NanoCloudErrorV1, NanoCloudFencedRequestV1,
    NanoCloudHistoryPageV1, NanoCloudHostFenceV1, NanoCloudSendOutcomeV1, NanoCloudTurnStateV1,
    PROFILE_HEADER, Shared, is_client_message_id, is_session_id, is_turn_id,
};

use handles::{Registry, Scope, ServerFile, is_handle, new_upload_key};
use transfer::{BodyProblem, Custodian, FileProblem, Form, Gate, InlineFile, Partial};
use upload::{Answered, LocalFile, Step, Upload};
use wire::{RawFileRef, RichRefusal, SendRefusal, UploadSession};

// The policy's member types (attachment, search, steer, document format)
// are reachable through its public fields; nothing here names them.
pub use wire::{NanoCloudBranchV1, NanoCloudLinkedV1, NanoCloudRichPolicyV1, NanoCloudSearchHitV1};

/// `NANO_CLOUD_RICH_FAMILY.id`: the family whose version carries this contract.
pub const NANO_CLOUD_RICH_FAMILY_ID: &str = "conversations";

/// `NANO_CLOUD_RICH_FAMILY.version` (`NanoDesktopCloudRichProtocol.RichFamilyVersion`).
pub const NANO_CLOUD_RICH_FAMILY_VERSION: u64 = 2;

type RichAnswer<T> = Result<T, NanoCloudRichErrorV1>;

fn refuse_rich<T>(code: impl Into<NanoCloudRichErrorCodeV1>) -> RichAnswer<T> {
    Err(NanoCloudRichErrorV1 { code: code.into() })
}

fn unsupported() -> NanoCloudRichErrorV1 {
    NanoCloudErrorCodeV1::UnsupportedServer.into()
}

/// `string.Length` of the server: UTF-16 code units.
fn utf16_len(text: &str) -> u64 {
    text.encode_utf16().count() as u64
}

// ---------------------------------------------------------------------------
// Protocol and refusals
// ---------------------------------------------------------------------------

/// `NANO_CLOUD_RICH_PROTOCOL`: the literal `protocol: 1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct NanoCloudRichProtocolV1;

impl TryFrom<u8> for NanoCloudRichProtocolV1 {
    type Error = String;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        if value == 1 {
            Ok(Self)
        } else {
            Err(format!("unsupported Nano cloud rich protocol {value}"))
        }
    }
}

impl From<NanoCloudRichProtocolV1> for u8 {
    fn from(_: NanoCloudRichProtocolV1) -> Self {
        1
    }
}

/// The codes this contract adds to [`NanoCloudErrorCodeV1`]. The `Display`
/// text is English and holds no server text, path or token.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, thiserror::Error)]
#[serde(rename_all = "kebab-case")]
pub enum NanoCloudRichCodeV1 {
    #[error("a reply still runs in the conversation")]
    TurnBusy,
    #[error("the agent cannot take a correction now")]
    SteerNotAccepted,
    #[error("the operation is not possible for this conversation")]
    SessionRejected,
    #[error("the file type or content is not accepted")]
    AttachmentFormat,
    #[error("too many attachments")]
    AttachmentCount,
    #[error("the attachments are too large")]
    AttachmentTooLarge,
    #[error("the file is empty")]
    AttachmentEmpty,
    #[error("a file is not uploaded yet")]
    AttachmentPending,
    #[error("an attached file differs from what this message sent")]
    AttachmentChanged,
    #[error("the server does not know the upload")]
    UploadNotFound,
    #[error("the server dropped the upload")]
    UploadGone,
    #[error("the profile's storage is full")]
    StorageQuota,
    #[error("the picked file changed")]
    FileChanged,
    #[error("the file cannot be read or written")]
    FileUnavailable,
    #[error("the file was not found")]
    FileNotFound,
    #[error("the file is not known here any more")]
    HandleUnknown,
    #[error("another step of this file is outstanding")]
    StepPending,
    #[error("the proposal is closed")]
    ProposalClosed,
    #[error("no further linked conversation can start now")]
    LinkedLimit,
    #[error("linked conversations are off")]
    LinkedDisabled,
    #[error("the linked conversation was not found")]
    LinkedNotFound,
    #[error("the linked conversation did not take the decision")]
    LinkedRejected,
    #[error("the system dialog could not open")]
    DialogUnavailable,
}

impl NanoCloudRichCodeV1 {
    /// Every code, in contract order.
    pub const ALL: [Self; 23] = [
        Self::TurnBusy,
        Self::SteerNotAccepted,
        Self::SessionRejected,
        Self::AttachmentFormat,
        Self::AttachmentCount,
        Self::AttachmentTooLarge,
        Self::AttachmentEmpty,
        Self::AttachmentPending,
        Self::AttachmentChanged,
        Self::UploadNotFound,
        Self::UploadGone,
        Self::StorageQuota,
        Self::FileChanged,
        Self::FileUnavailable,
        Self::FileNotFound,
        Self::HandleUnknown,
        Self::StepPending,
        Self::ProposalClosed,
        Self::LinkedLimit,
        Self::LinkedDisabled,
        Self::LinkedNotFound,
        Self::LinkedRejected,
        Self::DialogUnavailable,
    ];
}

/// `NanoCloudRichErrorCodeV1`: a v1 code, reused wherever its meaning is the
/// v1 meaning, or a code of this contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(untagged)]
pub enum NanoCloudRichErrorCodeV1 {
    Cloud(NanoCloudErrorCodeV1),
    Rich(NanoCloudRichCodeV1),
}

impl fmt::Display for NanoCloudRichErrorCodeV1 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cloud(code) => code.fmt(f),
            Self::Rich(code) => code.fmt(f),
        }
    }
}

impl From<NanoCloudErrorCodeV1> for NanoCloudRichErrorCodeV1 {
    fn from(code: NanoCloudErrorCodeV1) -> Self {
        Self::Cloud(code)
    }
}

impl From<NanoCloudRichCodeV1> for NanoCloudRichErrorCodeV1 {
    fn from(code: NanoCloudRichCodeV1) -> Self {
        Self::Rich(code)
    }
}

/// A refused command: `{ "code": ... }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, thiserror::Error)]
#[error("{code}")]
pub struct NanoCloudRichErrorV1 {
    pub code: NanoCloudRichErrorCodeV1,
}

impl From<NanoCloudErrorV1> for NanoCloudRichErrorV1 {
    fn from(error: NanoCloudErrorV1) -> Self {
        Self {
            code: NanoCloudRichErrorCodeV1::Cloud(error.code),
        }
    }
}

impl From<NanoCloudErrorCodeV1> for NanoCloudRichErrorV1 {
    fn from(code: NanoCloudErrorCodeV1) -> Self {
        Self { code: code.into() }
    }
}

impl From<NanoCloudRichCodeV1> for NanoCloudRichErrorV1 {
    fn from(code: NanoCloudRichCodeV1) -> Self {
        Self { code: code.into() }
    }
}

impl From<NanoCloudRichErrorCodeV1> for NanoCloudRichErrorV1 {
    fn from(code: NanoCloudRichErrorCodeV1) -> Self {
        Self { code }
    }
}

fn file_error(problem: FileProblem) -> NanoCloudRichErrorV1 {
    match problem {
        FileProblem::Changed => NanoCloudRichCodeV1::FileChanged.into(),
        FileProblem::Unavailable => NanoCloudRichCodeV1::FileUnavailable.into(),
    }
}

// ---------------------------------------------------------------------------
// Requests (WebView -> host); unknown fields are refused
// ---------------------------------------------------------------------------

/// `NanoCloudSteerRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudSteerRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub turn_id: String,
    pub text: String,
}

/// `NanoCloudSearchRequestV1`. `sessionIds` is required and may be `null`
/// (every conversation of the profile).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudSearchRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub query: String,
    #[serde(deserialize_with = "super::required")]
    pub session_ids: Option<Vec<String>>,
}

/// `NanoCloudDeleteRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudDeleteRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub session_id: String,
}

/// `NanoCloudBranchRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudBranchRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub session_id: String,
    pub message_id: u64,
}

/// `NanoCloudLinkedDecisionV1`. There is no default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudLinkedDecisionV1 {
    Accept,
    Dismiss,
    Stop,
}

impl NanoCloudLinkedDecisionV1 {
    const fn route(self) -> &'static str {
        match self {
            Self::Accept => "accept",
            Self::Dismiss => "dismiss",
            Self::Stop => "stop",
        }
    }
}

/// `NanoCloudDecideLinkedRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudDecideLinkedRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub id: u64,
    pub decision: NanoCloudLinkedDecisionV1,
}

/// `NanoCloudRichHistoryRequestV1`: the rules of `NanoCloudHistoryRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudRichHistoryRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub session_id: String,
    #[serde(default)]
    pub offset: Option<u64>,
    #[serde(default)]
    pub limit: Option<u32>,
}

/// `NanoCloudReleaseFilesRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudReleaseFilesRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub files: Vec<String>,
}

/// A command on one handle: `NanoCloudUploadStepRequestV1`,
/// `NanoCloudCancelUploadRequestV1` and `NanoCloudSaveFileRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudFileRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub file: String,
}

pub type NanoCloudUploadStepRequestV1 = NanoCloudFileRequestV1;
pub type NanoCloudCancelUploadRequestV1 = NanoCloudFileRequestV1;
pub type NanoCloudSaveFileRequestV1 = NanoCloudFileRequestV1;

/// `NanoCloudSendRichRequestV1`. `sessionId` and `model` are required members
/// whose value may be `null`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudSendRichRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub client_message_id: String,
    #[serde(deserialize_with = "super::required")]
    pub session_id: Option<String>,
    pub message: String,
    #[serde(deserialize_with = "super::required")]
    pub model: Option<NanoModeIdV1>,
    pub files: Vec<String>,
}

// ---------------------------------------------------------------------------
// Answers (host -> WebView)
// ---------------------------------------------------------------------------

/// `NanoCloudRichPolicyAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudRichPolicyAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub policy: NanoCloudRichPolicyV1,
}

/// The outcome of `nano_cloud_steer_v1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudSteerOutcomeV1 {
    Steered { turn: NanoCloudTurnStateV1 },
    Unconfirmed,
}

/// `NanoCloudSteerAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudSteerAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudSteerOutcomeV1,
}

/// `NanoCloudSearchAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudSearchAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    /// The trimmed query the server searched.
    pub query: String,
    pub hits: Vec<NanoCloudSearchHitV1>,
    pub indexing: bool,
}

/// `NanoCloudDeleteAnswerV1['outcome']`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NanoCloudDeleteOutcomeV1 {
    Deleted,
    AlreadyGone,
    Unconfirmed,
}

/// `NanoCloudDeleteAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudDeleteAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub outcome: NanoCloudDeleteOutcomeV1,
}

/// The outcome of `nano_cloud_branch_v1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudBranchOutcomeV1 {
    Branched { branch: NanoCloudBranchV1 },
    Unconfirmed,
}

/// `NanoCloudBranchAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudBranchAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudBranchOutcomeV1,
}

/// `NanoCloudLinkedAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudLinkedAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub linked: Vec<NanoCloudLinkedV1>,
    pub active_session_ids: Vec<String>,
    pub wake_pending: bool,
}

/// The outcome of `nano_cloud_decide_linked_v1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudDecideLinkedOutcomeV1 {
    Decided { linked: NanoCloudLinkedV1 },
    Unconfirmed,
}

/// `NanoCloudDecideLinkedAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudDecideLinkedAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudDecideLinkedOutcomeV1,
}

/// `NanoCloudFileRefV1`: the server file of one history attachment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudFileRefV1 {
    pub message: usize,
    pub attachment: usize,
    pub file: Option<String>,
    pub document: Option<String>,
    pub source: Option<String>,
}

/// `NanoCloudRichHistoryAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudRichHistoryAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub page: NanoCloudHistoryPageV1,
    pub files: Vec<NanoCloudFileRefV1>,
}

/// `NanoCloudFileRouteV1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudFileRouteV1 {
    Inline,
    Upload,
}

/// `NanoCloudLocalFileV1`: a picked file, without its path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudLocalFileV1 {
    pub file: String,
    pub name: String,
    pub size: u64,
    pub route: NanoCloudFileRouteV1,
    pub mime_type: Option<String>,
}

/// The outcome of `nano_cloud_pick_files_v1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudPickOutcomeV1 {
    Picked { files: Vec<NanoCloudLocalFileV1> },
    Cancelled,
}

/// `NanoCloudPickFilesAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudPickFilesAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudPickOutcomeV1,
}

/// `NanoCloudReleaseFilesAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudReleaseFilesAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub released: usize,
}

/// Why an upload is `paused`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudPauseReasonV1 {
    Interrupted,
    Busy,
}

/// `NanoCloudUploadStateV1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudUploadStateV1 {
    Inline {
        size: u64,
    },
    Pending {
        size: u64,
    },
    Uploading {
        sent: u64,
        size: u64,
    },
    Uploaded {
        size: u64,
    },
    Paused {
        reason: NanoCloudPauseReasonV1,
        sent: Option<u64>,
        size: u64,
    },
}

/// `NanoCloudUploadStepAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudUploadStepAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub file: String,
    pub upload: NanoCloudUploadStateV1,
}

/// `NanoCloudCancelUploadAnswerV1['outcome']`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NanoCloudCancelOutcomeV1 {
    Cancelled,
    Unconfirmed,
}

/// `NanoCloudCancelUploadAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudCancelUploadAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub file: String,
    pub outcome: NanoCloudCancelOutcomeV1,
}

/// `NanoCloudSendRichAnswerV1`: the outcomes of a v1 send; a `streaming`
/// answer names a v2 reader.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudSendRichAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudSendOutcomeV1,
}

/// The outcome of `nano_cloud_save_file_v1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudSaveOutcomeV1 {
    Saved { bytes: u64 },
    Cancelled,
    Interrupted,
}

/// `NanoCloudSaveFileAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudSaveFileAnswerV1 {
    pub protocol: NanoCloudRichProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudSaveOutcomeV1,
}

// ---------------------------------------------------------------------------
// State and admission
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Inner {
    registry: Registry,
    /// The live policy last read in a scope.
    policy: Option<(Scope, NanoCloudRichPolicyV1)>,
    /// The main-window document; bumped when it is replaced.
    document: u64,
}

/// What this family keeps in the cloud client (the `rich` field of
/// [`NanoCloud`]): the handles of the current scope, the policy last read in
/// it and the main-window document counter. No context and no custody of
/// its own. Cheap to clone; every clone is the same state.
#[derive(Clone, Default)]
pub(crate) struct RichState(Arc<RichShared>);

struct RichShared {
    inner: Mutex<Inner>,
    /// Bumped after every change that may take the registry out of a scope
    /// (cleared, retained, another scope entered), so a request bound to its
    /// scope wakes and asks it again (`RichBinding`).
    scope: watch::Sender<u64>,
}

impl Default for RichShared {
    fn default() -> Self {
        Self {
            inner: Mutex::default(),
            scope: watch::channel(0).0,
        }
    }
}

impl RichState {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Wakes every request bound to a scope; called once the registry
    /// changed and its lock is released.
    fn scope_changed(&self) {
        self.0
            .scope
            .send_modify(|count| *count = count.wrapping_add(1));
    }
}

/// A command admitted for this family, and the scope of its handles.
struct RichAdmitted {
    admitted: Admitted,
    scope: Scope,
}

/// The custody of one admitted scope, owned: what a streamed body asks
/// before every piece (`Held::gate`) and what a save's rename is decided
/// under (the [`Custodian`]).
#[derive(Clone)]
struct Held {
    shared: Arc<Shared>,
    rich: RichState,
    scope: Scope,
}

impl Held {
    /// Whether the admission still holds: the account custody and location
    /// epoch (`Shared::holds`) and the scope of the handles.
    fn holds(&self) -> bool {
        self.shared.holds(&self.scope.custody, self.scope.epoch)
            && self.rich.lock().registry.in_scope(&self.scope)
    }

    /// [`Self::holds`] as the gate of a streamed body.
    fn gate(&self) -> Gate {
        let held = self.clone();
        Arc::new(move || held.holds())
    }
}

impl Custodian for Held {
    /// Decides under the family's lock, then the account's state lock, then
    /// the location's — the order of `retain_rich_custody`; no code takes
    /// any of them while holding a later one — and keeps all three until
    /// `replace` returned. A scope or document drop takes the first, every
    /// account custody change (a sign-out, an expiry, another sign-in, a
    /// workspace or entitlement change) the second, a replaced or cleared
    /// location the third: none completes between the decision and the
    /// rename.
    fn while_held<T>(self, replace: impl FnOnce() -> T) -> Option<T> {
        let rich = self.rich.lock();
        if !rich.registry.in_scope(&self.scope) {
            return None;
        }
        let replaced = self.shared.account.with_cloud_custody(|account| {
            let location = self.shared.lock();
            let holds = self.scope.custody.holds(account) && location.epoch == self.scope.epoch;
            let replaced = holds.then(replace);
            drop(location);
            replaced
        });
        drop(rich);
        replaced
    }
}

/// The binding of one request of this family: the account binding of its
/// admission (account custody and location epoch, `NanoCloud::binding`) and
/// the scope of its handles. Subscribed before it is first asked, so every
/// change after that question wakes it.
struct RichBinding {
    account: AccountBinding,
    scope: watch::Receiver<u64>,
    held: Held,
    closed: bool,
}

impl RichBinding {
    /// Whether the request may still go on.
    fn current(&self) -> bool {
        !self.closed
            && self.account.current()
            && self.held.rich.lock().registry.in_scope(&self.held.scope)
    }

    /// Completes when [`Self::current`] may have changed; wakeups may
    /// coalesce, [`Self::current`] decides.
    async fn changed(&mut self) {
        if self.closed {
            return std::future::pending().await;
        }
        let closed = tokio::select! {
            () = self.account.changed() => false,
            changed = self.scope.changed() => changed.is_err(),
        };
        if closed {
            self.closed = true;
        }
    }

    /// Completes once the request's custody ended.
    async fn ended(&mut self) {
        while self.current() {
            self.changed().await;
        }
    }
}

/// A pick the fence admitted: the host opens the system file dialog only for
/// one, and [`NanoCloud::complete_pick`] registers what the user picked.
pub struct NanoCloudPickTicket {
    admitted: RichAdmitted,
    policy: NanoCloudRichPolicyV1,
}

impl fmt::Debug for NanoCloudPickTicket {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NanoCloudPickTicket")
            .finish_non_exhaustive()
    }
}

/// A save the fence admitted for one server file: the host opens the system
/// save dialog only for one, and [`NanoCloud::save_file`] streams the file
/// to the granted path.
pub struct NanoCloudSaveTicket {
    admitted: RichAdmitted,
    file: ServerFile,
}

impl NanoCloudSaveTicket {
    /// The attachment's file name for the save dialog, without any directory.
    pub fn suggested_name(&self) -> Option<&str> {
        self.file
            .name
            .as_deref()
            .and_then(|name| name.rsplit(['/', '\\']).next())
            .map(str::trim)
            .filter(|name| !name.is_empty() && *name != "." && *name != "..")
    }
}

impl fmt::Debug for NanoCloudSaveTicket {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NanoCloudSaveTicket")
            .finish_non_exhaustive()
    }
}

/// Marks picked files outstanding while one step or send uses them, and
/// leaves them as the request left them, also when the command's future is
/// dropped mid-request.
struct Outstanding<'a> {
    state: &'a RichState,
    scope: Scope,
    handles: Vec<String>,
    /// The upload of `handles[0]` to leave: set before a request to what a
    /// lost answer leaves, then to what the answer left.
    upload: Option<Upload>,
    /// The digests of the inline files of a send that may have reached the
    /// server.
    sent: Option<Vec<[u8; 32]>>,
    sending: Option<String>,
}

impl<'a> Outstanding<'a> {
    fn new(state: &'a RichState, scope: &Scope, handles: Vec<String>) -> Self {
        Self {
            state,
            scope: scope.clone(),
            handles,
            upload: None,
            sent: None,
            sending: None,
        }
    }
}

impl Drop for Outstanding<'_> {
    fn drop(&mut self) {
        let mut inner = self.state.lock();
        if !inner.registry.in_scope(&self.scope) {
            return;
        }
        for (index, handle) in self.handles.iter().enumerate() {
            let Some(file) = inner.registry.local_mut(handle) else {
                continue;
            };
            file.outstanding = false;
            if index == 0
                && let Some(upload) = self.upload.take()
            {
                file.upload = upload;
            }
        }
        if let Some(client_message_id) = self.sending.take() {
            inner.registry.sending.remove(&client_message_id);
            if let Some(digests) = self.sent.take() {
                inner
                    .registry
                    .sent
                    .entry(client_message_id)
                    .or_insert(digests);
            }
        }
    }
}

/// What a request answered before its body was read; a refusal keeps its
/// status and body for this family's classification.
enum RichReply {
    Ok(reqwest::Response),
    Refused { status: u16, body: Vec<u8> },
}

/// What an effect left.
enum Effect {
    /// The server answered 2xx; the body is not read yet.
    Done(reqwest::Response),
    /// Whether the server acted is not established.
    Unconfirmed,
}

/// A picked `upload` file as one step takes it.
struct Taken {
    path: PathBuf,
    name: String,
    stamp: transfer::Stamp,
    upload: Upload,
}

/// The files of one send.
struct SendFiles {
    /// `uploadIds` and `uploadSizes`, in attachment order.
    uploads: Vec<(String, u64)>,
    inline: Vec<SendInline>,
}

struct SendInline {
    name: String,
    path: PathBuf,
    stamp: transfer::Stamp,
}

/// The JSON document of an accepted answer within `MAX_API_BODY`.
async fn read_json(response: &mut reqwest::Response) -> Answer<Value> {
    let body = read_capped(response, MAX_API_BODY)
        .await
        .map_err(|error| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::from_account(error)))?;
    serde_json::from_slice(&body)
        .map_err(|_| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::UnsupportedServer))
}

fn json_get(http: &reqwest::Client, url: &Url, token: &str) -> reqwest::RequestBuilder {
    http.get(url.clone())
        .bearer_auth(token)
        .header(ACCEPT, "application/json")
        .timeout(API_TIMEOUT)
}

fn json_post(
    http: &reqwest::Client,
    url: &Url,
    token: &str,
    body: &Bytes,
) -> reqwest::RequestBuilder {
    http.post(url.clone())
        .bearer_auth(token)
        .header(ACCEPT, "application/json")
        .header(CONTENT_TYPE, "application/json")
        .timeout(API_TIMEOUT)
        .body(body.clone())
}

fn json_bytes<T: Serialize>(value: &T) -> RichAnswer<Bytes> {
    serde_json::to_vec(value)
        .map(Bytes::from)
        .map_err(|_| NanoCloudErrorCodeV1::Invalid.into())
}

/// The body of `steer` (`HermesChatSteerRequest`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SteerWire<'a> {
    text: &'a str,
}

/// The body of `search` (`HermesSessionSearchRequest`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchWire<'a> {
    query: &'a str,
    session_ids: Option<&'a [String]>,
}

/// The body of `branch` (`HermesSessionBranchRequest`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BranchWire {
    message_id: u64,
}

fn session_of(answer: &UploadSession) -> &str {
    match answer {
        UploadSession::Open { session, .. } | UploadSession::Done { session, .. } => session,
    }
}

fn step_answer(
    admitted: &RichAdmitted,
    file: String,
    upload: NanoCloudUploadStateV1,
) -> NanoCloudUploadStepAnswerV1 {
    NanoCloudUploadStepAnswerV1 {
        protocol: NanoCloudRichProtocolV1,
        fence: admitted.admitted.fence.clone(),
        file,
        upload,
    }
}

impl NanoCloud {
    /// Admits `fence` for this family through the one location state
    /// (`admit_family`: safe mode, a stale fence, then a location that did
    /// not declare `conversations` version 2, each without a request) and
    /// makes the admission's scope the scope of the handles, only while it
    /// still holds under the family's lock: an admission overtaken by a
    /// newer one never replaces the newer scope.
    fn admit_rich(&self, fence: &NanoCloudHostFenceV1) -> Answer<RichAdmitted> {
        self.admit_document(
            fence,
            NANO_CLOUD_RICH_FAMILY_ID,
            NANO_CLOUD_RICH_FAMILY_VERSION,
        )
    }

    /// Family-specific permission with the same profile and document lifetime.
    fn admit_document(
        &self,
        fence: &NanoCloudHostFenceV1,
        family: &str,
        version: u64,
    ) -> Answer<RichAdmitted> {
        let admitted = self.admit_family(fence, family, version)?;
        #[cfg(test)]
        tests::after_admission();
        let mut inner = self.rich.lock();
        // `admit_family` released its locks. A custody or a location epoch
        // that ended never holds again, and a scope entered since was
        // admitted under a later location epoch: asked here, under the
        // family's lock (then the account's, then the location's), this
        // admission cannot replace it.
        if !self.holds(&admitted) {
            return Err(NanoCloudErrorCodeV1::StaleFence.into());
        }
        let scope = Scope {
            custody: admitted.custody.clone(),
            epoch: admitted.epoch,
            document: inner.document,
        };
        let entered = !inner.registry.in_scope(&scope);
        inner.registry.enter(&scope);
        if inner
            .policy
            .as_ref()
            .is_some_and(|(policy_scope, _)| *policy_scope != scope)
        {
            inner.policy = None;
        }
        drop(inner);
        if entered {
            // The requests of the scope it replaced end.
            self.rich.scope_changed();
        }
        Ok(RichAdmitted { admitted, scope })
    }

    /// Whether `admitted` is still in custody and its handles in scope.
    fn rich_holds(&self, admitted: &RichAdmitted) -> bool {
        self.holds(&admitted.admitted) && self.rich.lock().registry.in_scope(&admitted.scope)
    }

    /// The custody of `admitted`, owned.
    fn held(&self, admitted: &RichAdmitted) -> Held {
        Held {
            shared: self.shared.clone(),
            rich: self.rich.clone(),
            scope: admitted.scope.clone(),
        }
    }

    /// The binding of a request of `admitted` (see [`RichBinding`]).
    fn rich_binding(&self, admitted: &RichAdmitted) -> RichBinding {
        RichBinding {
            account: self.binding(&admitted.admitted),
            scope: self.rich.0.scope.subscribe(),
            held: self.held(admitted),
            closed: false,
        }
    }

    /// Sends one admitted request that names the location's profile, bound
    /// to the whole admission ([`RichBinding`]): when it no longer holds as
    /// the request is about to go, `stale-fence` without a request; once it
    /// ends while the request (its token refresh and retry included) is
    /// pending, the request is cut and answers `offline` (no answer). `409
    /// profile_changed` ends the location (`stale-fence`); any other refusal
    /// keeps its status and body (within the error cap).
    async fn rich_request<F>(&self, admitted: &RichAdmitted, build: F) -> Answer<RichReply>
    where
        F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    {
        let mut binding = self.rich_binding(admitted);
        if !binding.current() {
            return Err(NanoCloudErrorCodeV1::StaleFence.into());
        }
        let profile = admitted.admitted.profile.as_str();
        let send = self
            .account()
            .send_authorized(admitted.admitted.custody.generation, |http, token| {
                build(http, token).header(PROFILE_HEADER, profile)
            });
        // Biased: once the custody ended, the request is not polled again.
        let sent = tokio::select! {
            biased;
            () = binding.ended() => return Err(NanoCloudErrorCodeV1::Offline.into()),
            sent = send => sent,
        };
        let mut response = sent
            .map_err(|error| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::from_account(error)))?;
        if response.status().is_success() {
            return Ok(RichReply::Ok(response));
        }
        let status = response.status().as_u16();
        let body = read_capped(&mut response, MAX_ERROR_BODY)
            .await
            .unwrap_or_default();
        if wire::is_profile_changed(status, &body) {
            self.shared.end_location(admitted.admitted.epoch);
            return Err(NanoCloudErrorCodeV1::StaleFence.into());
        }
        Ok(RichReply::Refused { status, body })
    }

    /// The JSON answer of an admitted read, delivered only in custody: a
    /// read cut or answered after its custody ended is `stale-fence`.
    async fn rich_read<F>(&self, admitted: &RichAdmitted, build: F) -> RichAnswer<Value>
    where
        F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    {
        let answer = match self.rich_request(admitted, build).await {
            Ok(RichReply::Ok(mut response)) => read_json(&mut response).await.map_err(Into::into),
            Ok(RichReply::Refused { status, body }) => match wire::read_refusal(status, &body) {
                RichRefusal::Code(code) => Err(code.into()),
                RichRefusal::Offset { .. }
                | RichRefusal::RuntimeOutdated
                | RichRefusal::Ambiguous => Err(unsupported()),
            },
            // No answer: the network, or a cut once the custody ended.
            Err(NanoCloudErrorV1 {
                code: NanoCloudErrorCodeV1::Offline,
            }) => refuse_rich(NanoCloudErrorCodeV1::Offline),
            Err(error) => return Err(error.into()),
        };
        if self.rich_holds(admitted) {
            answer
        } else {
            refuse_rich(NanoCloudErrorCodeV1::StaleFence)
        }
    }

    /// An admitted effect. A typed refusal that establishes that nothing was
    /// done is the error; no answer (a cut included), any other refusal and
    /// an answer after the custody ended are [`Effect::Unconfirmed`].
    async fn rich_effect<F>(&self, admitted: &RichAdmitted, build: F) -> RichAnswer<Effect>
    where
        F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    {
        let reply = match self.rich_request(admitted, build).await {
            Ok(reply) => reply,
            // No answer arrived: the request may have reached the server.
            Err(NanoCloudErrorV1 {
                code: NanoCloudErrorCodeV1::Offline,
            }) => return Ok(Effect::Unconfirmed),
            Err(error) => return Err(error.into()),
        };
        if !self.rich_holds(admitted) {
            return Ok(Effect::Unconfirmed);
        }
        match reply {
            RichReply::Ok(response) => Ok(Effect::Done(response)),
            RichReply::Refused { status, body } => match wire::effect_refusal(status, &body) {
                RichRefusal::Code(code) => Err(code.into()),
                RichRefusal::Ambiguous => Ok(Effect::Unconfirmed),
                // Upload answers on another route.
                RichRefusal::Offset { .. } | RichRefusal::RuntimeOutdated => Err(unsupported()),
            },
        }
    }

    /// [`Self::rich_effect`] with its JSON answer: `None` when the outcome is
    /// unknown, including a 2xx whose body cannot be read.
    async fn effect_json<F>(&self, admitted: &RichAdmitted, build: F) -> RichAnswer<Option<Value>>
    where
        F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    {
        match self.rich_effect(admitted, build).await? {
            Effect::Unconfirmed => Ok(None),
            Effect::Done(mut response) => {
                let value = read_json(&mut response).await.ok();
                Ok(value.filter(|_| self.rich_holds(admitted)))
            }
        }
    }

    /// The live policy of the admitted scope: the one read last in it, or a
    /// new read (`cached: false` always reads).
    async fn rich_policy(
        &self,
        admitted: &RichAdmitted,
        cached: bool,
    ) -> RichAnswer<NanoCloudRichPolicyV1> {
        if cached {
            let inner = self.rich.lock();
            if let Some((scope, policy)) = &inner.policy
                && *scope == admitted.scope
            {
                return Ok(policy.clone());
            }
        }
        let url = self.url(&admitted.admitted.custody.workspace, &["chat", "policy"]);
        let value = self
            .rich_read(admitted, |http, token| json_get(http, &url, token))
            .await?;
        let policy = wire::policy(value).ok_or_else(unsupported)?;
        let mut inner = self.rich.lock();
        if inner.registry.in_scope(&admitted.scope) {
            inner.policy = Some((admitted.scope.clone(), policy.clone()));
        }
        Ok(policy)
    }

    // -----------------------------------------------------------------------
    // Policy, steering, search, deletion, branches, linked conversations
    // -----------------------------------------------------------------------

    /// `nano_cloud_rich_policy_v1` (`GET .../cloud/chat/policy`): read once
    /// per call.
    ///
    /// # Errors
    /// The admission refusal (no request), `stale-fence` for a changed
    /// profile or an answer after the custody ended, or the server's refusal.
    pub async fn rich_policy_v1(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> RichAnswer<NanoCloudRichPolicyAnswerV1> {
        let admitted = self.admit_rich(&request.fence)?;
        let policy = self.rich_policy(&admitted, false).await?;
        Ok(NanoCloudRichPolicyAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            policy,
        })
    }

    /// `nano_cloud_steer_v1` (`POST .../cloud/chat/turns/{turnId}/steer`): the
    /// correction joins the running turn's shared journal. `unconfirmed`: the
    /// outcome is unknown; nothing is resent.
    ///
    /// # Errors
    /// `invalid` for a turn id or a text outside the policy, the admission
    /// refusal (no request), or a refusal that establishes that the turn did
    /// not take it (`steer-not-accepted`, `turn-not-running`,
    /// `turn-not-found`, `not-found`, ...).
    pub async fn steer(
        &self,
        request: NanoCloudSteerRequestV1,
    ) -> RichAnswer<NanoCloudSteerAnswerV1> {
        let text = request.text.trim();
        if !is_turn_id(&request.turn_id) || text.is_empty() {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let policy = self.rich_policy(&admitted, true).await?;
        if utf16_len(text) > policy.steer.max_text_length {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let body = json_bytes(&SteerWire { text })?;
        let url = self.url(
            &admitted.admitted.custody.workspace,
            &["chat", "turns", &request.turn_id, "steer"],
        );
        let value = self
            .effect_json(&admitted, |http, token| json_post(http, &url, token, &body))
            .await?;
        let outcome = value
            .and_then(cloud_wire::turn_state)
            .map_or(NanoCloudSteerOutcomeV1::Unconfirmed, |turn| {
                NanoCloudSteerOutcomeV1::Steered { turn }
            });
        Ok(NanoCloudSteerAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            outcome,
        })
    }

    /// `nano_cloud_search_v1` (`POST .../cloud/sessions/search`): the
    /// profile's own conversations only. The answer repeats the trimmed
    /// query, so the WebView drops a late answer of another query.
    ///
    /// # Errors
    /// `invalid` for a query outside the policy or a session id outside its
    /// rule, the admission refusal (no request), `stale-fence`, or the
    /// server's refusal.
    pub async fn search(
        &self,
        request: NanoCloudSearchRequestV1,
    ) -> RichAnswer<NanoCloudSearchAnswerV1> {
        let query = request.query.trim();
        if query.is_empty()
            || request
                .session_ids
                .as_ref()
                .is_some_and(|ids| !ids.iter().all(|id| is_session_id(id)))
        {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let policy = self.rich_policy(&admitted, true).await?;
        let length = utf16_len(query);
        if length < policy.search.min_query_length || length > policy.search.max_query_length {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let body = json_bytes(&SearchWire {
            query,
            session_ids: request.session_ids.as_deref(),
        })?;
        let url = self.url(
            &admitted.admitted.custody.workspace,
            &["sessions", "search"],
        );
        let value = self
            .rich_read(&admitted, |http, token| json_post(http, &url, token, &body))
            .await?;
        let (hits, indexing) = wire::search(value).ok_or_else(unsupported)?;
        Ok(NanoCloudSearchAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            query: query.to_owned(),
            hits,
            indexing,
        })
    }

    /// `nano_cloud_delete_v1` (`DELETE .../cloud/sessions/{sessionId}`): the
    /// web chat's deletion (a temporary conversation ends with it).
    /// `already-gone`: the server did not know the conversation (a repeated
    /// cleanup); `unconfirmed`: the outcome is unknown.
    ///
    /// # Errors
    /// `invalid`, the admission refusal (no request), `turn-busy` while a
    /// reply runs in it (nothing deleted), `session-rejected`, or another
    /// typed refusal that establishes that nothing was deleted.
    pub async fn delete_conversation(
        &self,
        request: NanoCloudDeleteRequestV1,
    ) -> RichAnswer<NanoCloudDeleteAnswerV1> {
        if !is_session_id(&request.session_id) {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let url = self.url(
            &admitted.admitted.custody.workspace,
            &["sessions", &request.session_id],
        );
        let outcome = match self
            .rich_effect(&admitted, |http, token| {
                http.delete(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .timeout(API_TIMEOUT)
            })
            .await
        {
            Ok(Effect::Done(_)) => NanoCloudDeleteOutcomeV1::Deleted,
            Ok(Effect::Unconfirmed) => NanoCloudDeleteOutcomeV1::Unconfirmed,
            Err(NanoCloudRichErrorV1 {
                code: NanoCloudRichErrorCodeV1::Cloud(NanoCloudErrorCodeV1::NotFound),
            }) => NanoCloudDeleteOutcomeV1::AlreadyGone,
            Err(error) => return Err(error),
        };
        Ok(NanoCloudDeleteAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            outcome,
        })
    }

    /// `nano_cloud_branch_v1` (`POST .../cloud/sessions/{sessionId}/branch`):
    /// a new conversation with the talk up to the message; the source stays
    /// as it was. A repeat would make another branch, so an `unconfirmed`
    /// branch is found by re-reading the conversations, never by repeating.
    ///
    /// # Errors
    /// `invalid`, the admission refusal (no request), `session-rejected`,
    /// `not-found`, or another typed refusal that establishes that nothing
    /// was created.
    pub async fn branch(
        &self,
        request: NanoCloudBranchRequestV1,
    ) -> RichAnswer<NanoCloudBranchAnswerV1> {
        if !is_session_id(&request.session_id)
            || request.message_id == 0
            || request.message_id > MAX_SAFE_INTEGER
        {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let body = json_bytes(&BranchWire {
            message_id: request.message_id,
        })?;
        let url = self.url(
            &admitted.admitted.custody.workspace,
            &["sessions", &request.session_id, "branch"],
        );
        let value = self
            .effect_json(&admitted, |http, token| json_post(http, &url, token, &body))
            .await?;
        let outcome = value
            .and_then(wire::branch)
            .map_or(NanoCloudBranchOutcomeV1::Unconfirmed, |branch| {
                NanoCloudBranchOutcomeV1::Branched { branch }
            });
        Ok(NanoCloudBranchAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            outcome,
        })
    }

    /// `nano_cloud_linked_v1` (`GET .../cloud/sub-sessions`).
    ///
    /// # Errors
    /// The admission refusal (no request), `stale-fence`, or the server's
    /// refusal.
    pub async fn linked(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> RichAnswer<NanoCloudLinkedAnswerV1> {
        let admitted = self.admit_rich(&request.fence)?;
        let url = self.url(&admitted.admitted.custody.workspace, &["sub-sessions"]);
        let value = self
            .rich_read(&admitted, |http, token| json_get(http, &url, token))
            .await?;
        let (linked, active_session_ids, wake_pending) =
            wire::linked_list(value).ok_or_else(unsupported)?;
        Ok(NanoCloudLinkedAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            linked,
            active_session_ids,
            wake_pending,
        })
    }

    /// `nano_cloud_decide_linked_v1`
    /// (`POST .../cloud/sub-sessions/{id}/{accept|dismiss|stop}`): the
    /// user's explicit decision; there is no default and nothing decides by
    /// itself.
    ///
    /// # Errors
    /// `invalid`, the admission refusal (no request), or a refusal that
    /// establishes that nothing changed (`proposal-closed`, `linked-limit`,
    /// `linked-disabled`, `linked-not-found`, `linked-rejected`, ...).
    pub async fn decide_linked(
        &self,
        request: NanoCloudDecideLinkedRequestV1,
    ) -> RichAnswer<NanoCloudDecideLinkedAnswerV1> {
        if !(1..=i32::MAX as u64).contains(&request.id) {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let id = request.id.to_string();
        let url = self.url(
            &admitted.admitted.custody.workspace,
            &["sub-sessions", &id, request.decision.route()],
        );
        let value = self
            .effect_json(&admitted, |http, token| {
                http.post(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .timeout(API_TIMEOUT)
            })
            .await?;
        let outcome = value
            .and_then(wire::linked)
            .map_or(NanoCloudDecideLinkedOutcomeV1::Unconfirmed, |linked| {
                NanoCloudDecideLinkedOutcomeV1::Decided { linked }
            });
        Ok(NanoCloudDecideLinkedAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            outcome,
        })
    }

    // -----------------------------------------------------------------------
    // History with file handles
    // -----------------------------------------------------------------------

    /// `nano_cloud_rich_history_v1`: the v1 history page
    /// (`GET .../cloud/sessions/{sessionId}/messages`) and, for each
    /// attachment, the handles of its server file and delivered document.
    ///
    /// # Errors
    /// As `NanoCloud::history`; `file-unavailable` when no handle could be
    /// drawn.
    pub async fn rich_history(
        &self,
        request: NanoCloudRichHistoryRequestV1,
    ) -> RichAnswer<NanoCloudRichHistoryAnswerV1> {
        if !is_session_id(&request.session_id)
            || request.offset.is_some_and(|offset| offset > MAX_QUERY_INT)
            || request
                .limit
                .is_some_and(|limit| !(1..=NANO_CLOUD_HISTORY_PAGE_MAX).contains(&limit))
        {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let mut url = self.url(
            &admitted.admitted.custody.workspace,
            &["sessions", &request.session_id, "messages"],
        );
        {
            let mut query = url.query_pairs_mut();
            if let Some(offset) = request.offset {
                query.append_pair("offset", &offset.to_string());
            }
            if let Some(limit) = request.limit {
                query.append_pair("limit", &limit.to_string());
            }
        }
        if url.query() == Some("") {
            url.set_query(None);
        }
        let value = self
            .rich_read(&admitted, |http, token| json_get(http, &url, token))
            .await?;
        let refs = wire::file_refs(&value);
        let page = cloud_wire::history_page(value).ok_or_else(unsupported)?;
        let files = self.register_refs(&admitted, refs)?;
        Ok(NanoCloudRichHistoryAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            page,
            files,
        })
    }

    fn register_refs(
        &self,
        admitted: &RichAdmitted,
        refs: Vec<RawFileRef>,
    ) -> RichAnswer<Vec<NanoCloudFileRefV1>> {
        let mut inner = self.rich.lock();
        if !inner.registry.in_scope(&admitted.scope) {
            return refuse_rich(NanoCloudErrorCodeV1::StaleFence);
        }
        let mut files = Vec::with_capacity(refs.len());
        for raw in refs {
            let file = match raw.token {
                Some(token) => Some(
                    inner
                        .registry
                        .server(ServerFile {
                            token,
                            name: raw.name.clone(),
                        })
                        .ok_or(NanoCloudRichCodeV1::FileUnavailable)?,
                ),
                None => None,
            };
            let document = match raw.document_key.as_deref() {
                Some(key) => Some(
                    inner
                        .registry
                        .document(key)
                        .ok_or(NanoCloudRichCodeV1::FileUnavailable)?,
                ),
                None => None,
            };
            files.push(NanoCloudFileRefV1 {
                message: raw.message,
                attachment: raw.attachment,
                file,
                document,
                source: raw.source,
            });
        }
        Ok(files)
    }

    // -----------------------------------------------------------------------
    // Picked files and uploads
    // -----------------------------------------------------------------------

    /// The admission of `nano_cloud_pick_files_v1`, before the host opens the
    /// system file dialog: no dialog opens for a refused fence.
    ///
    /// # Errors
    /// The admission refusal (no request, no dialog), or the refusal of the
    /// policy read.
    pub async fn prepare_pick(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> RichAnswer<NanoCloudPickTicket> {
        let admitted = self.admit_rich(&request.fence)?;
        let policy = self.rich_policy(&admitted, true).await?;
        if !self.rich_holds(&admitted) {
            return refuse_rich(NanoCloudErrorCodeV1::StaleFence);
        }
        Ok(NanoCloudPickTicket { admitted, policy })
    }

    /// Registers what the user picked in the dialog of `ticket` (`None` or
    /// nothing: `cancelled`). Each file is routed by the policy and keeps
    /// the stamp it was picked with.
    ///
    /// # Errors
    /// `stale-fence` when the ticket's scope ended while the dialog was open
    /// (nothing is registered), or `file-unavailable` for a file that is not
    /// a readable regular file with a Unicode name.
    pub async fn complete_pick(
        &self,
        ticket: NanoCloudPickTicket,
        paths: Option<Vec<PathBuf>>,
    ) -> RichAnswer<NanoCloudPickFilesAnswerV1> {
        let NanoCloudPickTicket { admitted, policy } = ticket;
        let paths = paths.unwrap_or_default();
        if paths.is_empty() {
            if !self.rich_holds(&admitted) {
                return refuse_rich(NanoCloudErrorCodeV1::StaleFence);
            }
            return Ok(NanoCloudPickFilesAnswerV1 {
                protocol: NanoCloudRichProtocolV1,
                fence: admitted.admitted.fence,
                outcome: NanoCloudPickOutcomeV1::Cancelled,
            });
        }
        let mut picked = Vec::with_capacity(paths.len());
        for path in paths {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .ok_or(NanoCloudRichCodeV1::FileUnavailable)?;
            let stamp = transfer::probe(path.clone())
                .await
                .ok_or(NanoCloudRichCodeV1::FileUnavailable)?;
            let (route, mime_type) = policy.route(&name);
            let upload = match route {
                NanoCloudFileRouteV1::Inline => Upload::Inline,
                NanoCloudFileRouteV1::Upload => Upload::Pending {
                    key: new_upload_key().ok_or(NanoCloudRichCodeV1::FileUnavailable)?,
                    whole: false,
                },
            };
            picked.push(LocalFile {
                path,
                name,
                stamp,
                route,
                mime_type,
                upload,
                outstanding: false,
            });
        }
        if !self.holds(&admitted.admitted) {
            return refuse_rich(NanoCloudErrorCodeV1::StaleFence);
        }
        let mut inner = self.rich.lock();
        if !inner.registry.in_scope(&admitted.scope) {
            return refuse_rich(NanoCloudErrorCodeV1::StaleFence);
        }
        let mut files = Vec::with_capacity(picked.len());
        for file in picked {
            let name = file.name.clone();
            let size = file.stamp.size;
            let route = file.route;
            let mime_type = file.mime_type.clone();
            let handle = inner
                .registry
                .add_local(file)
                .ok_or(NanoCloudRichCodeV1::FileUnavailable)?;
            files.push(NanoCloudLocalFileV1 {
                file: handle,
                name,
                size,
                route,
                mime_type,
            });
        }
        drop(inner);
        Ok(NanoCloudPickFilesAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            outcome: NanoCloudPickOutcomeV1::Picked { files },
        })
    }

    /// `nano_cloud_release_files_v1`: forgets picked files of the current
    /// scope without a request (a removed attachment, a discarded draft). A
    /// handle that is not one is skipped. How many were released.
    ///
    /// # Errors
    /// `invalid` for a value that is not a handle, or the admission refusal.
    pub fn release_files(
        &self,
        request: NanoCloudReleaseFilesRequestV1,
    ) -> RichAnswer<NanoCloudReleaseFilesAnswerV1> {
        if !request.files.iter().all(|file| is_handle(file)) {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let mut inner = self.rich.lock();
        let released = if inner.registry.in_scope(&admitted.scope) {
            request
                .files
                .iter()
                .filter(|file| inner.registry.remove_local(file))
                .count()
        } else {
            0
        };
        drop(inner);
        Ok(NanoCloudReleaseFilesAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence,
            released,
        })
    }

    /// `nano_cloud_upload_step_v1`: exactly one request of the web chat's
    /// resumable upload of one picked `upload` file (and, when the runtime
    /// has no resumable uploads, the whole file in one streamed request
    /// instead of the refused start), or none for an `inline` or uploaded
    /// file. A lost answer pauses the upload with its identity.
    ///
    /// # Errors
    /// `invalid`, the admission refusal (no request), `handle-unknown`,
    /// `step-pending`, `attachment-empty`, `file-changed` or
    /// `file-unavailable` (no request), `stale-fence` for an answer after
    /// the scope ended, or the server's refusal (`upload-gone` and
    /// `attachment-format` also restart the upload).
    pub async fn upload_step(
        &self,
        request: NanoCloudUploadStepRequestV1,
    ) -> RichAnswer<NanoCloudUploadStepAnswerV1> {
        if !is_handle(&request.file) {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let policy = self.rich_policy(&admitted, true).await?;
        let fresh = new_upload_key().ok_or(NanoCloudRichCodeV1::FileUnavailable)?;
        let (taken, step) = {
            let mut inner = self.rich.lock();
            if !inner.registry.in_scope(&admitted.scope) {
                return refuse_rich(NanoCloudRichCodeV1::HandleUnknown);
            }
            let Some(file) = inner.registry.local_mut(&request.file) else {
                return refuse_rich(NanoCloudRichCodeV1::HandleUnknown);
            };
            if file.outstanding {
                return refuse_rich(NanoCloudRichCodeV1::StepPending);
            }
            let step = file
                .upload
                .step(file.stamp.size, policy.attachments.max_upload_chunk_bytes);
            if step == Step::None {
                return Ok(step_answer(&admitted, request.file.clone(), file.state()));
            }
            if file.stamp.size == 0 {
                return refuse_rich(NanoCloudRichCodeV1::AttachmentEmpty);
            }
            file.outstanding = true;
            (
                Taken {
                    path: file.path.clone(),
                    name: file.name.clone(),
                    stamp: file.stamp,
                    upload: file.upload.clone(),
                },
                step,
            )
        };
        let mut guard = Outstanding::new(&self.rich, &admitted.scope, vec![request.file.clone()]);
        let (answered, error) = self
            .upload_request(&admitted, &taken, &step, &taken.upload, &mut guard, &fresh)
            .await;
        let outdated = matches!(step, Step::Start { .. }) && answered == Answered::Outdated;
        let (step, base, answered, error) = if outdated {
            let base = taken.upload.after(&step, &Answered::Outdated, &fresh);
            let whole = Step::Whole;
            let (answered, error) = self
                .upload_request(&admitted, &taken, &whole, &base, &mut guard, &fresh)
                .await;
            (whole, base, answered, error)
        } else {
            (step, taken.upload.clone(), answered, error)
        };
        if matches!(answered, Answered::Offset { offset, .. } if offset > taken.stamp.size) {
            guard.upload = Some(base);
            return Err(unsupported());
        }
        let upload = base.after(&step, &answered, &fresh);
        let state = upload.state(taken.stamp.size);
        guard.upload = Some(upload);
        drop(guard);
        if !self.rich_holds(&admitted) {
            return refuse_rich(NanoCloudErrorCodeV1::StaleFence);
        }
        if let Some(error) = error {
            return Err(error);
        }
        Ok(step_answer(&admitted, request.file, state))
    }

    /// The one request of `step` for `taken`, whose upload is `base`: what
    /// the server answered, and the refusal the WebView gets (the upload
    /// moves by the answer either way).
    async fn upload_request(
        &self,
        admitted: &RichAdmitted,
        taken: &Taken,
        step: &Step,
        base: &Upload,
        guard: &mut Outstanding<'_>,
        fresh: &str,
    ) -> (Answered, Option<NanoCloudRichErrorV1>) {
        let workspace = admitted.admitted.custody.workspace.as_str();
        let size = taken.stamp.size;
        let lost = base.after(step, &Answered::Lost, fresh);
        match step {
            Step::None => (Answered::Refused, None),
            Step::Start { key } => {
                let mut url = self.url(workspace, &["chat", "uploads", "sessions"]);
                url.query_pairs_mut()
                    .append_pair("name", &taken.name)
                    .append_pair("size", &size.to_string())
                    .append_pair("key", key);
                guard.upload = Some(lost);
                let reply = self
                    .rich_request(admitted, |http, token| {
                        http.post(url.clone())
                            .bearer_auth(token)
                            .header(ACCEPT, "application/json")
                            .timeout(API_TIMEOUT)
                    })
                    .await;
                self.upload_effect(reply, size, None, None).await
            }
            Step::Whole => {
                let mut url = self.url(workspace, &["chat", "uploads"]);
                url.query_pairs_mut().append_pair("name", &taken.name);
                let problem = BodyProblem::default();
                let gate = self.held(admitted).gate();
                let length = size.to_string();
                guard.upload = Some(lost);
                let reply = self
                    .rich_request(admitted, |http, token| {
                        http.post(url.clone())
                            .bearer_auth(token)
                            .header(ACCEPT, "application/json")
                            .header(CONTENT_TYPE, "application/octet-stream")
                            .header(CONTENT_LENGTH, length.as_str())
                            .body(transfer::file_body_while(
                                taken.path.clone(),
                                taken.stamp,
                                &problem,
                                &gate,
                            ))
                    })
                    .await;
                self.upload_effect(reply, size, None, Some(&problem)).await
            }
            Step::Chunk {
                session,
                offset,
                length,
                ..
            } => {
                let bytes =
                    match transfer::read_range(taken.path.clone(), taken.stamp, *offset, *length)
                        .await
                    {
                        Ok(bytes) => bytes,
                        // Nothing was sent.
                        Err(problem) => return (Answered::Refused, Some(file_error(problem))),
                    };
                let mut url = self.url(workspace, &["chat", "uploads", "sessions", session]);
                url.query_pairs_mut()
                    .append_pair("offset", &offset.to_string());
                guard.upload = Some(lost);
                let reply = self
                    .rich_request(admitted, |http, token| {
                        http.put(url.clone())
                            .bearer_auth(token)
                            .header(ACCEPT, "application/json")
                            .header(CONTENT_TYPE, "application/octet-stream")
                            .body(bytes.clone())
                    })
                    .await;
                self.upload_effect(reply, size, Some(session.as_str()), None)
                    .await
            }
            Step::State { session, .. } => {
                let url = self.url(workspace, &["chat", "uploads", "sessions", session]);
                let reply = self
                    .rich_request(admitted, |http, token| json_get(http, &url, token))
                    .await;
                match reply {
                    Err(NanoCloudErrorV1 {
                        code: NanoCloudErrorCodeV1::Offline,
                    }) => (Answered::Lost, None),
                    Err(error) => (Answered::Refused, Some(error.into())),
                    Ok(RichReply::Ok(mut response)) => match read_json(&mut response).await {
                        Ok(value) => match wire::upload_session(value, size) {
                            Some(answer) if session_of(&answer) == session.as_str() => {
                                (Answered::Session(answer), None)
                            }
                            _ => (Answered::Refused, Some(unsupported())),
                        },
                        Err(NanoCloudErrorV1 {
                            code: NanoCloudErrorCodeV1::Offline,
                        }) => (Answered::Lost, None),
                        Err(error) => (Answered::Refused, Some(error.into())),
                    },
                    Ok(RichReply::Refused { status, body }) => {
                        match wire::read_refusal(status, &body) {
                            RichRefusal::Code(NanoCloudRichErrorCodeV1::Rich(
                                NanoCloudRichCodeV1::UploadGone,
                            )) => (Answered::Gone, Some(NanoCloudRichCodeV1::UploadGone.into())),
                            RichRefusal::Code(code) => (Answered::Refused, Some(code.into())),
                            RichRefusal::Offset { busy, offset } => {
                                (Answered::Offset { busy, offset }, None)
                            }
                            RichRefusal::RuntimeOutdated => (Answered::Outdated, None),
                            RichRefusal::Ambiguous => (Answered::Lost, None),
                        }
                    }
                }
            }
        }
    }

    /// What an upload effect (start, chunk, whole file) answered. `session`:
    /// the session a chunk answer must name; `problem`: why a streamed body
    /// broke off, if the host broke it off.
    async fn upload_effect(
        &self,
        reply: Answer<RichReply>,
        size: u64,
        session: Option<&str>,
        problem: Option<&BodyProblem>,
    ) -> (Answered, Option<NanoCloudRichErrorV1>) {
        let whole = problem.is_some();
        let reply = match reply {
            Ok(reply) => reply,
            Err(NanoCloudErrorV1 {
                code: NanoCloudErrorCodeV1::Offline,
            }) => {
                // The host broke the body off itself: the server never had
                // the whole request.
                if let Some(found) = problem.and_then(BodyProblem::get) {
                    return (Answered::Refused, Some(file_error(found)));
                }
                return (Answered::Lost, None);
            }
            Err(error) => return (Answered::Refused, Some(error.into())),
        };
        match reply {
            RichReply::Ok(mut response) => {
                let Ok(value) = read_json(&mut response).await else {
                    return (Answered::Lost, None);
                };
                if whole {
                    return wire::upload_result(value, size)
                        .map_or((Answered::Lost, None), |upload_id| {
                            (Answered::Whole(upload_id), None)
                        });
                }
                match wire::upload_session(value, size) {
                    Some(answer)
                        if session.is_none_or(|session| session_of(&answer) == session) =>
                    {
                        (Answered::Session(answer), None)
                    }
                    _ => (Answered::Lost, None),
                }
            }
            RichReply::Refused { status, body } => match wire::effect_refusal(status, &body) {
                RichRefusal::Offset { busy, offset } if session.is_some() => {
                    (Answered::Offset { busy, offset }, None)
                }
                RichRefusal::Offset { .. } => (Answered::Refused, Some(unsupported())),
                RichRefusal::RuntimeOutdated => (Answered::Outdated, None),
                RichRefusal::Ambiguous => (Answered::Lost, None),
                RichRefusal::Code(code) => match code {
                    NanoCloudRichErrorCodeV1::Rich(NanoCloudRichCodeV1::UploadGone) => {
                        (Answered::Gone, Some(code.into()))
                    }
                    NanoCloudRichErrorCodeV1::Rich(NanoCloudRichCodeV1::AttachmentFormat)
                        if session.is_some() || whole =>
                    {
                        (Answered::Format, Some(code.into()))
                    }
                    _ => (Answered::Refused, Some(code.into())),
                },
            },
        }
    }

    /// `nano_cloud_cancel_upload_v1`: drops the server's partial upload of
    /// one picked file (`DELETE .../cloud/chat/uploads/sessions/{id}`); the
    /// file stays picked and uploads again only by an explicit step. Without
    /// a server session the host knows (nothing sent yet, a start or a
    /// whole-file upload whose answer was lost) no request is made: the
    /// server keeps no partial bytes then, and what a lost whole-file upload
    /// may have stored expires on the server.
    ///
    /// # Errors
    /// `invalid`, the admission refusal (no request), `handle-unknown`,
    /// `step-pending`, or a refusal that establishes that nothing was
    /// dropped.
    pub async fn cancel_upload(
        &self,
        request: NanoCloudCancelUploadRequestV1,
    ) -> RichAnswer<NanoCloudCancelUploadAnswerV1> {
        if !is_handle(&request.file) {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let fresh = new_upload_key().ok_or(NanoCloudRichCodeV1::FileUnavailable)?;
        let answer = |outcome| NanoCloudCancelUploadAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence.clone(),
            file: request.file.clone(),
            outcome,
        };
        let (session, upload) = {
            let mut inner = self.rich.lock();
            if !inner.registry.in_scope(&admitted.scope) {
                return refuse_rich(NanoCloudRichCodeV1::HandleUnknown);
            }
            let Some(file) = inner.registry.local_mut(&request.file) else {
                return refuse_rich(NanoCloudRichCodeV1::HandleUnknown);
            };
            if file.outstanding {
                return refuse_rich(NanoCloudRichCodeV1::StepPending);
            }
            let Some(session) = file.upload.session().map(str::to_owned) else {
                file.upload = file.upload.cancelled(&fresh);
                return Ok(answer(NanoCloudCancelOutcomeV1::Cancelled));
            };
            file.outstanding = true;
            (session, file.upload.clone())
        };
        let mut guard = Outstanding::new(&self.rich, &admitted.scope, vec![request.file.clone()]);
        let url = self.url(
            &admitted.admitted.custody.workspace,
            &["chat", "uploads", "sessions", &session],
        );
        let outcome = match self
            .rich_effect(&admitted, |http, token| {
                http.delete(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .timeout(API_TIMEOUT)
            })
            .await
        {
            Ok(Effect::Done(_)) => {
                guard.upload = Some(upload.cancelled(&fresh));
                NanoCloudCancelOutcomeV1::Cancelled
            }
            Ok(Effect::Unconfirmed) => NanoCloudCancelOutcomeV1::Unconfirmed,
            // The server dropped it already.
            Err(NanoCloudRichErrorV1 {
                code: NanoCloudRichErrorCodeV1::Rich(NanoCloudRichCodeV1::UploadGone),
            }) => {
                guard.upload = Some(upload.cancelled(&fresh));
                NanoCloudCancelOutcomeV1::Cancelled
            }
            Err(error) => return Err(error),
        };
        drop(guard);
        if !self.rich_holds(&admitted) {
            return refuse_rich(NanoCloudErrorCodeV1::StaleFence);
        }
        Ok(answer(outcome))
    }

    // -----------------------------------------------------------------------
    // A send with attachments
    // -----------------------------------------------------------------------

    /// `nano_cloud_send_rich_v1` (`POST .../cloud/chat/with-attachments`):
    /// `nano_cloud_send_v2` with attachments. The form names the uploaded
    /// files (`uploadIds`, `uploadSizes`) and then streams the `inline` files
    /// from disk, in attachment order. The message is sent once; an explicit
    /// retry reuses the `clientMessageId` with the same attachments, and an
    /// inline file whose bytes differ from what this message sent before is
    /// refused (`attachment-changed`) instead of becoming another message.
    ///
    /// # Errors
    /// `invalid`, the admission refusal (no request), `handle-unknown`,
    /// `step-pending`, `attachment-empty`, `attachment-pending`,
    /// `attachment-count` or `attachment-too-large` by the policy,
    /// `attachment-changed`, `file-changed` or `file-unavailable` (no
    /// request, or a body the host broke off before it was complete), or a
    /// typed refusal that establishes that the server did not accept the
    /// message.
    pub async fn send_rich(
        &self,
        request: NanoCloudSendRichRequestV1,
    ) -> RichAnswer<NanoCloudSendRichAnswerV1> {
        self.send_rich_to(request, None).await
    }

    pub(super) async fn send_rich_to(
        &self,
        request: NanoCloudSendRichRequestV1,
        agent_id: Option<i32>,
    ) -> RichAnswer<NanoCloudSendRichAnswerV1> {
        let mut seen: Vec<&str> = Vec::with_capacity(request.files.len());
        for file in &request.files {
            if !is_handle(file) || seen.contains(&file.as_str()) {
                return refuse_rich(NanoCloudErrorCodeV1::Invalid);
            }
            seen.push(file);
        }
        if !is_client_message_id(&request.client_message_id)
            || request
                .session_id
                .as_deref()
                .is_some_and(|session| !is_session_id(session))
            || (request.message.trim().is_empty() && request.files.is_empty())
        {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let url = self.chat_url(
            &admitted.admitted,
            agent_id,
            request.session_id.as_deref(),
            "with-attachments",
        )?;
        let policy = self.rich_policy(&admitted, true).await?;
        let document = self.readers.document();
        let files = self.take_send_files(&admitted, &request, &policy)?;
        let mut guard = Outstanding::new(&self.rich, &admitted.scope, request.files.clone());
        let mut inline = Vec::with_capacity(files.inline.len());
        let mut digests = Vec::with_capacity(files.inline.len());
        for part in &files.inline {
            let sha256 = transfer::sha256(part.path.clone(), part.stamp)
                .await
                .map_err(file_error)?;
            digests.push(sha256);
            inline.push(InlineFile {
                name: part.name.clone(),
                path: part.path.clone(),
                stamp: part.stamp,
                sha256,
            });
        }
        let sizes: Vec<String> = files
            .uploads
            .iter()
            .map(|(_, size)| size.to_string())
            .collect();
        let mut fields: Vec<(&str, &str)> = vec![("message", request.message.as_str())];
        if let Some(model) = request.model {
            fields.push(("model", model.as_str()));
        }
        if let Some(session) = request.session_id.as_deref() {
            fields.push(("sessionId", session));
        }
        fields.push(("clientMessageId", request.client_message_id.as_str()));
        for ((upload_id, _), size) in files.uploads.iter().zip(&sizes) {
            fields.push(("uploadIds", upload_id.as_str()));
            fields.push(("uploadSizes", size.as_str()));
        }
        let form = Form::new(&fields, "files", inline).ok_or(NanoCloudErrorCodeV1::Invalid)?;
        let content_type = form.content_type();
        let length = form.length().to_string();
        let problem = BodyProblem::default();
        let answer = |outcome| NanoCloudSendRichAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence.clone(),
            outcome,
        };
        let gate = self.held(&admitted).gate();
        // Recorded before the request: a command dropped while it is pending
        // still leaves what may have reached the server (`Outstanding`).
        // Cleared only where non-acceptance is established.
        {
            let mut inner = self.rich.lock();
            if !inner.registry.in_scope(&admitted.scope) {
                return refuse_rich(NanoCloudErrorCodeV1::StaleFence);
            }
            if inner
                .registry
                .sent
                .get(&request.client_message_id)
                .is_some_and(|sent| sent != &digests)
            {
                return refuse_rich(NanoCloudRichCodeV1::AttachmentChanged);
            }
            if !inner
                .registry
                .sending
                .insert(request.client_message_id.clone())
            {
                return refuse_rich(NanoCloudRichCodeV1::StepPending);
            }
            guard.sending = Some(request.client_message_id.clone());
            guard.sent = Some(digests);
        }
        let reply = match self
            .rich_request(&admitted, |http, token| {
                http.post(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "text/event-stream")
                    .header(CONTENT_TYPE, content_type.as_str())
                    .header(CONTENT_LENGTH, length.as_str())
                    .body(form.body(&problem, &gate))
            })
            .await
        {
            Ok(reply) => reply,
            Err(NanoCloudErrorV1 {
                code: NanoCloudErrorCodeV1::Offline,
            }) => {
                // The host broke the body off itself before its last byte: no
                // form reached the server.
                if let Some(found) = problem.get() {
                    guard.sent = None;
                    return Err(file_error(found));
                }
                // No answer arrived, or the custody ended first: the server
                // may have the message.
                return Ok(answer(NanoCloudSendOutcomeV1::Interrupted));
            }
            // Refused before the request or by the account: not sent.
            Err(error) => {
                guard.sent = None;
                return Err(error.into());
            }
        };
        if !self.rich_holds(&admitted) {
            return Ok(answer(NanoCloudSendOutcomeV1::Interrupted));
        }
        let outcome = match reply {
            RichReply::Ok(response) => {
                match self.open(&admitted.admitted, response, None, 0).await {
                    Ok(stream) => {
                        let streaming = NanoCloudSendOutcomeV1::Streaming {
                            stream_id: stream.id.clone(),
                            turn_id: stream.turn_id.clone(),
                            session_id: stream.session_id.clone(),
                        };
                        if self.readers.open(stream.into(), document) {
                            streaming
                        } else {
                            NanoCloudSendOutcomeV1::Interrupted
                        }
                    }
                    Err(_) => NanoCloudSendOutcomeV1::Interrupted,
                }
            }
            RichReply::Refused { status, body } => match wire::send_refusal(status, &body) {
                SendRefusal::Answered(session_id) => {
                    NanoCloudSendOutcomeV1::Answered { session_id }
                }
                SendRefusal::Busy => {
                    guard.sent = None;
                    NanoCloudSendOutcomeV1::Busy
                }
                SendRefusal::Ambiguous => NanoCloudSendOutcomeV1::Interrupted,
                SendRefusal::Code(code) => {
                    guard.sent = None;
                    return Err(code.into());
                }
            },
        };
        Ok(answer(outcome))
    }

    /// Takes the picked files of a send under one lock: each a handle of the
    /// scope, none outstanding or empty, every `upload` file uploaded, and
    /// the count and sizes within the policy (as the web chat checks them).
    /// Marks them outstanding.
    fn take_send_files(
        &self,
        admitted: &RichAdmitted,
        request: &NanoCloudSendRichRequestV1,
        policy: &NanoCloudRichPolicyV1,
    ) -> RichAnswer<SendFiles> {
        let mut inner = self.rich.lock();
        if !request.files.is_empty() && !inner.registry.in_scope(&admitted.scope) {
            return refuse_rich(NanoCloudRichCodeV1::HandleUnknown);
        }
        let mut uploads = Vec::new();
        let mut inline = Vec::new();
        let mut inline_bytes = 0_u64;
        let mut total_bytes = 0_u64;
        for handle in &request.files {
            let Some(file) = inner.registry.local(handle) else {
                return refuse_rich(NanoCloudRichCodeV1::HandleUnknown);
            };
            if file.outstanding {
                return refuse_rich(NanoCloudRichCodeV1::StepPending);
            }
            if file.stamp.size == 0 {
                return refuse_rich(NanoCloudRichCodeV1::AttachmentEmpty);
            }
            total_bytes = total_bytes.saturating_add(file.stamp.size);
            match (&file.route, &file.upload) {
                (NanoCloudFileRouteV1::Upload, Upload::Uploaded { upload_id, .. }) => {
                    uploads.push((upload_id.clone(), file.stamp.size));
                }
                (NanoCloudFileRouteV1::Upload, _) => {
                    return refuse_rich(NanoCloudRichCodeV1::AttachmentPending);
                }
                (NanoCloudFileRouteV1::Inline, _) => {
                    inline_bytes = inline_bytes.saturating_add(file.stamp.size);
                    inline.push(SendInline {
                        name: file.name.clone(),
                        path: file.path.clone(),
                        stamp: file.stamp,
                    });
                }
            }
        }
        let attachments = &policy.attachments;
        if (uploads.len() + inline.len()) as u64 > attachments.max_count {
            return refuse_rich(NanoCloudRichCodeV1::AttachmentCount);
        }
        if inline_bytes > attachments.max_inline_bytes || total_bytes > attachments.max_total_bytes
        {
            return refuse_rich(NanoCloudRichCodeV1::AttachmentTooLarge);
        }
        for handle in &request.files {
            if let Some(file) = inner.registry.local_mut(handle) {
                file.outstanding = true;
            }
        }
        Ok(SendFiles { uploads, inline })
    }

    // -----------------------------------------------------------------------
    // Saving a server file
    // -----------------------------------------------------------------------

    /// The admission of `nano_cloud_save_file_v1`, before the host opens the
    /// system save dialog: no dialog opens for a refused fence or a handle
    /// that is not a server file of the scope.
    ///
    /// # Errors
    /// `invalid`, the admission refusal, or `handle-unknown`.
    pub fn prepare_save(
        &self,
        request: NanoCloudSaveFileRequestV1,
    ) -> RichAnswer<NanoCloudSaveTicket> {
        if !is_handle(&request.file) {
            return refuse_rich(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit_rich(&request.fence)?;
        let file = {
            let inner = self.rich.lock();
            if !inner.registry.in_scope(&admitted.scope) {
                return refuse_rich(NanoCloudRichCodeV1::HandleUnknown);
            }
            inner
                .registry
                .server_file(&request.file)
                .cloned()
                .ok_or(NanoCloudRichCodeV1::HandleUnknown)?
        };
        Ok(NanoCloudSaveTicket { admitted, file })
    }

    /// Streams the server file of `ticket` (`GET .../cloud/files/{token}`,
    /// an opaque octet stream) to `target`, the path the save dialog
    /// granted (`None`: `cancelled`, no request). The bytes go to a new
    /// partial file next to the target, which replaces the target only once
    /// complete; a broken transfer is `interrupted` and an ended scope
    /// `stale-fence`, and both remove the partial file and leave the target
    /// as it was. Nothing is opened, rendered or executed.
    ///
    /// # Errors
    /// `stale-fence`, the server's refusal (`file-not-found` for a file that
    /// is gone or not this profile's), or `file-unavailable` when the target
    /// cannot be written.
    pub async fn save_file(
        &self,
        ticket: NanoCloudSaveTicket,
        target: Option<PathBuf>,
    ) -> RichAnswer<NanoCloudSaveFileAnswerV1> {
        let NanoCloudSaveTicket { admitted, file } = ticket;
        let answer = |outcome| NanoCloudSaveFileAnswerV1 {
            protocol: NanoCloudRichProtocolV1,
            fence: admitted.admitted.fence.clone(),
            outcome,
        };
        let stale = || refuse_rich(NanoCloudErrorCodeV1::StaleFence);
        if !self.rich_holds(&admitted) {
            return stale();
        }
        let Some(target) = target else {
            return Ok(answer(NanoCloudSaveOutcomeV1::Cancelled));
        };
        let url = self.url(
            &admitted.admitted.custody.workspace,
            &["files", &file.token],
        );
        let reply = match self
            .rich_request(&admitted, |http, token| {
                http.get(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/octet-stream")
            })
            .await
        {
            Ok(reply) => reply,
            // No answer arrived: nothing was written.
            Err(NanoCloudErrorV1 {
                code: NanoCloudErrorCodeV1::Offline,
            }) => {
                return if self.rich_holds(&admitted) {
                    Ok(answer(NanoCloudSaveOutcomeV1::Interrupted))
                } else {
                    stale()
                };
            }
            Err(error) => return Err(error.into()),
        };
        if !self.rich_holds(&admitted) {
            return stale();
        }
        let mut response = match reply {
            RichReply::Ok(response) => response,
            RichReply::Refused { status, body } => {
                return Err(match wire::read_refusal(status, &body) {
                    RichRefusal::Code(code) => code.into(),
                    RichRefusal::Offset { .. }
                    | RichRefusal::RuntimeOutdated
                    | RichRefusal::Ambiguous => unsupported(),
                });
            }
        };
        let expected = response.content_length();
        let mut binding = self.rich_binding(&admitted);
        let mut partial = Partial::create(target).await.map_err(file_error)?;
        loop {
            // Biased: a body whose custody ended is cut before another chunk.
            let next = tokio::select! {
                biased;
                () = binding.ended() => None,
                chunk = response.chunk() => Some(chunk),
            };
            let Some(next) = next else {
                partial.discard().await;
                return stale();
            };
            let chunk = match next {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(_) => {
                    partial.discard().await;
                    return if self.rich_holds(&admitted) {
                        Ok(answer(NanoCloudSaveOutcomeV1::Interrupted))
                    } else {
                        stale()
                    };
                }
            };
            if !binding.current() {
                partial.discard().await;
                return stale();
            }
            if let Err(problem) = partial.write(chunk).await {
                partial.discard().await;
                return Err(file_error(problem));
            }
        }
        if expected.is_some_and(|length| length != partial.written()) {
            partial.discard().await;
            return Ok(answer(NanoCloudSaveOutcomeV1::Interrupted));
        }
        if !binding.current() {
            partial.discard().await;
            return stale();
        }
        // The decision and the rename are one step under the custody's
        // locks (`Held`); the check above only spares the sync of a save
        // whose custody already ended.
        match partial
            .commit_while(self.held(&admitted))
            .await
            .map_err(file_error)?
        {
            Some(bytes) => Ok(answer(NanoCloudSaveOutcomeV1::Saved { bytes })),
            None => stale(),
        }
    }

    // -----------------------------------------------------------------------
    // Releases
    // -----------------------------------------------------------------------

    /// Drops every handle of this family without a request: the main
    /// window's document was replaced (call it where
    /// [`NanoCloud::release_readers`] is called). A pick, step, send or
    /// save that started before registers nothing and writes no target; its
    /// requests are cut. How many handles it dropped.
    pub fn release_rich_document(&self) -> usize {
        let dropped = {
            let mut inner = self.rich.lock();
            inner.document += 1;
            inner.policy = None;
            inner.registry.clear()
        };
        self.rich.scope_changed();
        dropped
    }

    /// Drops the policy and the handles of this family whose custody is not
    /// current any more, synchronously and without a request: another
    /// account generation (sign-out, expiry, another sign-in), another cloud
    /// epoch (the selected workspace or its `cloud` entitlement changed, even
    /// back) or another location epoch (the location was replaced or
    /// cleared, also for another profile or other families). A status change
    /// that keeps all of them keeps every handle: credits, usage, a refresh,
    /// and a transient `offline`, after which the same fence is admitted
    /// again. Called with each status change before the WebView hears of it.
    /// How many handles it dropped.
    pub fn retain_rich_custody(&self) -> usize {
        // The family's lock first: an admission enters the registry only
        // under it, so no scope admitted meanwhile is compared with an older
        // custody. Nothing takes this lock while holding another.
        let dropped = {
            let mut inner = self.rich.lock();
            let account = self.account().cloud_custody();
            let epoch = self.shared.lock().epoch;
            let document = inner.document;
            let current = |scope: &Scope| {
                scope.custody.generation == account.generation
                    && scope.custody.epoch == account.epoch
                    && account.workspace.as_deref() == Some(scope.custody.workspace.as_str())
                    && scope.epoch == epoch
                    && scope.document == document
            };
            if inner
                .policy
                .as_ref()
                .is_some_and(|(scope, _)| !current(scope))
            {
                inner.policy = None;
            }
            inner.registry.retain(current)
        };
        self.rich.scope_changed();
        dropped
    }

    /// Drops every handle of this family without a request (sign-out or
    /// another custody). Optional: every admission compares its scope and
    /// drops the handles of another one by itself.
    pub fn release_rich(&self) -> usize {
        let dropped = {
            let mut inner = self.rich.lock();
            inner.policy = None;
            inner.registry.clear()
        };
        self.rich.scope_changed();
        dropped
    }
}
