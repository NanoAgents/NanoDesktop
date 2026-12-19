//! Cloud conversations of the cloud work location (ADR-084,
//! `contracts/nano-cloud-v1.ts`): the host side of the
//! `/api/desktop/v1/workspaces/{workspaceId}/cloud/` facade.
//!
//! **Integrated, not deployed.** The Tauri host serves this module through
//! the v1 commands and the consumer-driven v2 stream commands
//! (`apps/desktop/src-tauri/src/nano/cloud_commands.rs`,
//! `contracts/nano-cloud-v2.ts`); the facade is
//! `NanoDesktopCloudConversationsController` of the Nano server, which is not
//! deployed yet. The unit tests run against the in-process fake server
//! (`testing.rs`); `tests/dotnet.rs` (ignored by default) reads the real
//! `.NET` facade on loopback. Everything here is synthetic evidence.
//!
//! # Boundary
//!
//! - Every authorized request goes through `NanoAccount::send_authorized`,
//!   bound to the account generation that admitted it: a token is handed out,
//!   and a 401 retried, only while that generation is current. Nothing here
//!   holds or returns a token, header, URL or server text; answers carry the
//!   server's records with known fields only.
//! - No Nano request is made in safe mode, while not signed in, for a stale
//!   fence, or while the selected workspace's entitlements do not include
//!   `cloud`. The context read additionally needs a public meta document that
//!   offers `capabilities.cloudConversations`. That is the meta document the
//!   account's own discovery read ([`crate::discovery::CloudConversationsOffer`]):
//!   this module makes no meta request, and a server upgraded meanwhile is
//!   seen after the account discovers it again (a sign-in, a restart, a
//!   refresh from `offline` or `unsupported`).
//! - **Custody.** The context is read under the account's cloud custody: its
//!   generation and its cloud epoch, which the account bumps whenever the
//!   generation, the selected workspace or that workspace's `cloud`
//!   entitlement changes, even when it changes back (A -> B -> A). Every
//!   replacement or clearing of the current location starts a new location
//!   epoch here, so a location that comes back (A -> none -> A, profile
//!   A -> B -> A) is a new custody although its key and fence look as before.
//!   A transient failure (`offline`) changes neither: while it lasts nothing
//!   is admitted and open streams end `revoked`, as for any account that is
//!   not signed in; once signed in again the same fence is admitted again.
//! - A [`NanoCloudHostFenceV1`] is admitted only when it is exactly the host's
//!   current cloud location and generation, and the account still holds the
//!   custody that location was read under. The request then names the
//!   location's profile, from the context the host read itself, in the
//!   host-owned header `X-Nano-Cloud-Profile`; the server compares it before
//!   any read or effect and refuses another profile with `409
//!   profile_changed`, which ends the location (`stale-fence`). An answer that
//!   arrives after its custody ended is not delivered: a read, stop or
//!   approval answers `stale-fence`, a send or reconnect `interrupted`. Every
//!   delivered answer and stream event repeats the admitted fence; the
//!   WebView drops one that is not its current fence.
//! - Turn streams are pull-based and bound to the custody of their admission
//!   ([`TurnStream`]). A pending pull sees a revocation at once; a stream
//!   nobody pulls keeps its response until it is pulled, closed or dropped,
//!   because nothing runs in the background. Closing or dropping a stream
//!   makes no request: the server turn continues. The host never sends a
//!   message twice, retries a send or reconnects by itself; a turn the server
//!   no longer knows is `turn-lost`.
//! - **Readers (v2).** The WebView reads a stream only through its reader
//!   (`readers.rs`, ADR-084 decision 10): one per stream, at most one
//!   outstanding read, and every frame is the answer of a read, so nothing is
//!   buffered for a consumer that does not ask. Closing a reader answers its
//!   outstanding read `closed` and never stops the turn; a custody change
//!   answers the outstanding read `revoked` and drops idle readers.
//! - **Unexpected end.** A stream that ends without the turn's outcome is
//!   checked once with a trusted account read: a revoked device or a refused
//!   credential ends it `revoked` and expires the account; an account that
//!   still holds ends it `ended`, and an unreachable server `interrupted`,
//!   with the account left as it was.
//!
//! The host does not keep `NanoUserV1.id` in the account state, so the
//! context answer is the source of `accountId`. It is read with the token of
//! the admitting generation and adopted only while the account still holds
//! the custody it was read under.

pub mod business;
pub use rich::cases as business_v2;
pub mod catalog;
mod cursor;
mod families;
mod graph_gate;
mod readers;
mod rich;
mod sse;
mod stream;
mod wire;

#[cfg(test)]
mod tests;

use std::fmt;
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use bytes::Bytes;
use reqwest::header::{ACCEPT, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::watch;
use url::Url;

use crate::account::{CloudCustody, NanoAccount};
use crate::discovery::CloudConversationsOffer;
use crate::net::{API_TIMEOUT, MAX_API_BODY, MAX_ERROR_BODY, read_capped};
use crate::status::NanoAccountStatusV1;
use crate::wire::NanoModeIdV1;

pub use families::{
    NanoCloudContextAnswerV2, NanoCloudContextProtocolV3, NanoCloudFamilyV2,
    NanoCloudLocationContextV2,
};
pub use rich::{
    NANO_CLOUD_RICH_FAMILY_ID, NANO_CLOUD_RICH_FAMILY_VERSION, NanoCloudBranchAnswerV1,
    NanoCloudBranchOutcomeV1, NanoCloudBranchRequestV1, NanoCloudCancelOutcomeV1,
    NanoCloudCancelUploadAnswerV1, NanoCloudDecideLinkedAnswerV1, NanoCloudDecideLinkedOutcomeV1,
    NanoCloudDecideLinkedRequestV1, NanoCloudDeleteAnswerV1, NanoCloudDeleteOutcomeV1,
    NanoCloudDeleteRequestV1, NanoCloudFileRefV1, NanoCloudFileRequestV1, NanoCloudFileRouteV1,
    NanoCloudLinkedAnswerV1, NanoCloudLinkedDecisionV1, NanoCloudLocalFileV1,
    NanoCloudPauseReasonV1, NanoCloudPickFilesAnswerV1, NanoCloudPickOutcomeV1,
    NanoCloudPickTicket, NanoCloudReleaseFilesAnswerV1, NanoCloudReleaseFilesRequestV1,
    NanoCloudRichCodeV1, NanoCloudRichErrorCodeV1, NanoCloudRichErrorV1,
    NanoCloudRichHistoryAnswerV1, NanoCloudRichHistoryRequestV1, NanoCloudRichPolicyAnswerV1,
    NanoCloudRichProtocolV1, NanoCloudSaveFileAnswerV1, NanoCloudSaveOutcomeV1,
    NanoCloudSaveTicket, NanoCloudSearchAnswerV1, NanoCloudSearchRequestV1,
    NanoCloudSendRichAnswerV1, NanoCloudSendRichRequestV1, NanoCloudSteerAnswerV1,
    NanoCloudSteerOutcomeV1, NanoCloudSteerRequestV1, NanoCloudUploadStateV1,
    NanoCloudUploadStepAnswerV1,
};

pub use cursor::{CursorVerdict, MAX_SAFE_INTEGER, cursor_verdict};
pub use wire::{
    CloudMessage, JournalEvent, NanoCloudApprovalV1, NanoCloudAttachmentV1,
    NanoCloudConversationV1, NanoCloudDocumentV1, NanoCloudErrorCodeV1, NanoCloudErrorV1,
    NanoCloudFamilyIdV1, NanoCloudFamilyV1, NanoCloudHistoryMessageV1, NanoCloudHistoryPageV1,
    NanoCloudKindV1, NanoCloudLocationContextV1, NanoCloudLocationV1, NanoCloudProtocolV1,
    NanoCloudStepStatusV1, NanoCloudStepV1, NanoCloudToolStepV1, NanoCloudTurnOutcomeV1,
    NanoCloudTurnStateV1, ProtocolProblem, StreamEnd, StreamFrame, is_profile_id, is_turn_id,
};

pub use readers::{
    NanoCloudCloseStreamAnswerV2, NanoCloudCloseStreamRequestV1, NanoCloudErrorCodeV2,
    NanoCloudErrorV2, NanoCloudReadOutcomeV2, NanoCloudReadStreamAnswerV2,
    NanoCloudReadStreamRequestV2, NanoCloudSendAnswerV2, NanoCloudStreamProtocolV2,
    NanoCloudTurnEventsAnswerV2,
};

use readers::{Read, Readers};
use stream::{Binding, Reader};
use wire::{Operation, Refusal};

/// `NANO_CLOUD_EVENT_V1`: the event channel of stream frames (frozen
/// `piui://` scheme). No emitter exists yet.
pub const NANO_CLOUD_EVENT_V1: &str = "piui://nano-cloud-v1";

/// `NANO_CLOUD_HISTORY_PAGE_MAX` (`HermesRuntimeProxyService.MaxSessionHistoryPageSize`).
pub const NANO_CLOUD_HISTORY_PAGE_MAX: u32 = 500;

/// `NANO_CLOUD_PROFILE_HEADER`: the host-owned header that names the profile
/// of the admitted location on every facade request but the context read.
/// Its value is the `profileId` of the context the host read itself
/// ([`is_profile_id`]), never text of a WebView request.
const PROFILE_HEADER: &str = "X-Nano-Cloud-Profile";

type Answer<T> = Result<T, NanoCloudErrorV1>;

fn refuse<T>(code: NanoCloudErrorCodeV1) -> Answer<T> {
    Err(NanoCloudErrorV1 { code })
}

/// Deserializes a member the contract requires whose value may be `null`.
/// With `deserialize_with` serde refuses a missing member instead of reading
/// it as `None`, as it does for a plain `Option`; an explicit `null` is
/// `None`.
fn required<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::deserialize(deserializer)
}

// ---------------------------------------------------------------------------
// Requests (WebView -> host); unknown fields are refused
// ---------------------------------------------------------------------------

/// `HostFenceV1`: a location key and the account generation (`null` only
/// for the local location, which this module never admits). Both members
/// are required; `accountGeneration` may be `null` but not missing.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudHostFenceV1 {
    pub location: String,
    #[serde(deserialize_with = "required")]
    pub account_generation: Option<u64>,
    /// Opaque host-issued custody stamp of context protocol 3
    /// (`nano_cloud_context_v1`/`v2`). Absent on local fences; a cloud fence
    /// without the current one (a WebView before protocol 3) still decodes and
    /// is refused with `stale-fence` before admission and any request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custody_stamp: Option<String>,
}

impl fmt::Debug for NanoCloudHostFenceV1 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NanoCloudHostFenceV1")
            .field("location", &self.location)
            .field("account_generation", &self.account_generation)
            .field(
                "custody_stamp",
                &self.custody_stamp.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

/// `NanoCloudFencedRequestV1`: the conversation list and the list of turns.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudFencedRequestV1 {
    pub fence: NanoCloudHostFenceV1,
}

/// `NanoCloudHistoryRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudHistoryRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub session_id: String,
    #[serde(default)]
    pub offset: Option<u64>,
    #[serde(default)]
    pub limit: Option<u32>,
}

/// `NanoCloudSendRequestV1`. `sessionId` and `model` are required members
/// whose value may be `null` (a new conversation, the server's default
/// mode): a request without one is refused when it is decoded, before any
/// request.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudSendRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub client_message_id: String,
    #[serde(deserialize_with = "required")]
    pub session_id: Option<String>,
    pub message: String,
    #[serde(deserialize_with = "required")]
    pub model: Option<NanoModeIdV1>,
}

/// `NanoCloudTurnEventsRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudTurnEventsRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub turn_id: String,
    pub after: u64,
}

/// `NanoCloudStopRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudStopRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub turn_id: String,
}

/// `NanoCloudApprovalChoiceV1` (`HermesApprovalChoices`). There is no default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudApprovalChoiceV1 {
    Once,
    Deny,
}

/// `NanoCloudApprovalRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudApprovalRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub turn_id: String,
    pub request_id: String,
    pub choice: NanoCloudApprovalChoiceV1,
}

/// `NormalizeClientMessageId`: 1-64 ASCII letters, digits, `-` and `_`. The
/// server silently drops any other value and then deduplicates nothing, so
/// the host refuses it instead of sending it.
pub fn is_client_message_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// A conversation id the host puts into a request: not blank, without
/// surrounding white space (the server trims it) and safe as one URL path
/// segment. `.` and `..` would be dropped from the path by URL building and
/// `%`, `/`, `\` and control characters could address another path, so those
/// are refused rather than sent.
pub fn is_session_id(value: &str) -> bool {
    !value.trim().is_empty()
        && value.trim() == value
        && value != "."
        && value != ".."
        && !value
            .chars()
            .any(|c| c.is_control() || matches!(c, '%' | '/' | '\\'))
}

/// `int` query parameters of the facade (`offset`).
const MAX_QUERY_INT: u64 = i32::MAX as u64;

// ---------------------------------------------------------------------------
// Answers (host -> WebView)
// ---------------------------------------------------------------------------

/// `NanoCloudContextAnswerV1`: context protocol 3, like `nano_cloud_context_v2`
/// ([`NanoCloudContextProtocolV3`]); every other answer of this family keeps
/// `protocol: 1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudContextAnswerV1 {
    pub protocol: NanoCloudContextProtocolV3,
    pub context: Option<NanoCloudLocationContextV1>,
}

/// `NanoCloudConversationsAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudConversationsAnswerV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub conversations: Vec<NanoCloudConversationV1>,
}

/// `NanoCloudHistoryAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudHistoryAnswerV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub page: NanoCloudHistoryPageV1,
}

/// The outcome of `nano_cloud_send_v1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudSendOutcomeV1 {
    Streaming {
        stream_id: String,
        turn_id: String,
        session_id: Option<String>,
    },
    Answered {
        session_id: Option<String>,
    },
    Busy,
    Interrupted,
}

/// `NanoCloudSendAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudSendAnswerV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudSendOutcomeV1,
}

/// The outcome of `nano_cloud_turn_events_v1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudTurnEventsOutcomeV1 {
    Streaming {
        stream_id: String,
        turn_id: String,
        session_id: Option<String>,
    },
    TurnLost,
    Interrupted,
}

/// `NanoCloudTurnEventsAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudTurnEventsAnswerV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudTurnEventsOutcomeV1,
}

/// `NanoCloudTurnsAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudTurnsAnswerV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub turns: Vec<NanoCloudTurnStateV1>,
}

/// `NanoCloudTurnAnswerV1` (stop and approval).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudTurnAnswerV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub turn: NanoCloudTurnStateV1,
}

/// `NanoCloudCloseStreamAnswerV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudCloseStreamAnswerV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub closed: bool,
}

/// `NanoCloudStreamEventV1`: the payload of [`NANO_CLOUD_EVENT_V1`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudStreamEventV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub stream_id: String,
    pub turn_id: String,
    pub frame: StreamFrame,
}

/// A send: its answer and, exactly when the answer is `streaming`, its stream.
#[derive(Debug)]
pub struct NanoCloudSendResult {
    pub answer: NanoCloudSendAnswerV1,
    pub stream: Option<TurnStream>,
}

/// A reconnect: its answer and, exactly when the answer is `streaming`, its stream.
#[derive(Debug)]
pub struct NanoCloudTurnEventsResult {
    pub answer: NanoCloudTurnEventsAnswerV1,
    pub stream: Option<TurnStream>,
}

// ---------------------------------------------------------------------------
// The cloud client
// ---------------------------------------------------------------------------

/// The account custody a location was read under: the generation, the
/// account's cloud epoch and the selected workspace
/// (`NanoAccount::cloud_custody`).
#[derive(Debug, Clone, PartialEq, Eq)]
struct Custody {
    generation: u64,
    epoch: u64,
    workspace: String,
}

impl Custody {
    /// The custody of `account` when it may use the cloud now: signed in,
    /// with a selected workspace whose entitlements include `cloud`.
    fn of(account: CloudCustody) -> Option<Self> {
        if !(account.signed_in && account.eligible) {
            return None;
        }
        Some(Self {
            generation: account.generation,
            epoch: account.epoch,
            workspace: account.workspace?,
        })
    }

    /// Whether `account` still is this custody and may use the cloud. The
    /// epoch makes it exact: a workspace or entitlement that changed and
    /// changed back is another epoch.
    fn holds(&self, account: CloudCustody) -> bool {
        Self::of(account).as_ref() == Some(self)
    }
}

/// The host's current cloud location parameters read under `custody`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CurrentSpec {
    custody: Custody,
    /// `workLocationKeyV1` of the location.
    key: String,
    /// The location's `profileId`, named in [`PROFILE_HEADER`].
    profile: String,
    families: Vec<NanoCloudFamilyV2>,
}

/// The host's adopted cloud location together with its opaque ownership stamp.
#[derive(Clone)]
struct Current {
    spec: CurrentSpec,
    custody_stamp: String,
}

#[derive(Default)]
struct State {
    current: Option<Current>,
    /// The location epoch: bumped whenever `current` is replaced or cleared.
    epoch: u64,
}

struct Shared {
    account: NanoAccount,
    safe_mode: bool,
    state: Mutex<State>,
    /// Wakes waiting readers whenever the location epoch changes.
    location: watch::Sender<u64>,
    next_stream: AtomicU64,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Makes `next` the current location. The same location and families under
    /// the same custody is no change: a repeated context read keeps the streams
    /// and opaque custody stamp of its location. Anything else starts a new
    /// location epoch and mints a fresh opaque custody stamp, which revokes
    /// every stream, pending answer and stale fence of the old one.
    fn replace_current(&self, epoch: u64, next: Option<CurrentSpec>) -> Answer<Option<String>> {
        let (changed, stamp) = {
            let mut state = self.lock();
            match (&state.current, &next) {
                (Some(existing), Some(spec)) if existing.spec == *spec => {
                    return Ok(Some(existing.custody_stamp.clone()));
                }
                _ => {}
            }
            let changed = state.current.is_some() || next.is_some();
            // Never revive a profile cleared while this context GET was in flight.
            if changed && state.epoch != epoch {
                return refuse(NanoCloudErrorCodeV1::StaleFence);
            }
            let stamp = if let Some(spec) = next {
                let Some(stamp) = crate::pkce::random_custody_stamp() else {
                    return refuse(NanoCloudErrorCodeV1::StaleFence);
                };
                state.current = Some(Current {
                    spec,
                    custody_stamp: stamp.clone(),
                });
                Some(stamp)
            } else {
                state.current = None;
                None
            };
            if changed {
                state.epoch += 1;
            }
            (changed, stamp)
        };
        if changed {
            self.location.send_modify(|epoch| *epoch += 1);
        }
        Ok(stamp)
    }

    /// Clears the location of location epoch `epoch` if it is still current:
    /// the server answered that its profile is not the account's any more.
    fn end_location(&self, epoch: u64) {
        let ended = {
            let mut state = self.lock();
            let ended = state.epoch == epoch && state.current.is_some();
            if ended {
                state.current = None;
                state.epoch += 1;
            }
            ended
        };
        if ended {
            self.location.send_modify(|epoch| *epoch += 1);
        }
    }

    /// Whether what was admitted under `custody` at location epoch `epoch`
    /// may still be served or delivered: the account still is that custody
    /// and the location epoch is unchanged, so the admitted location has been
    /// current all along.
    fn holds(&self, custody: &Custody, epoch: u64) -> bool {
        custody.holds(self.account.cloud_custody()) && self.lock().epoch == epoch
    }
}

/// The client of the cloud conversations family. Cheap to clone.
#[derive(Clone)]
pub struct NanoCloud {
    shared: Arc<Shared>,
    /// The v2 readers. Outside [`Shared`], which the binding of every stream
    /// holds: the tasks of the readers hold the registry weakly, so dropping
    /// the last client ends them.
    readers: Readers,
    /// Document-lifetime handles; never an independent credential owner.
    rich: rich::RichState,
}

impl fmt::Debug for NanoCloud {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NanoCloud")
            .field("safe_mode", &self.shared.safe_mode)
            .finish_non_exhaustive()
    }
}

/// A command admitted under the current location.
struct Admitted {
    custody: Custody,
    /// The location epoch of the admission.
    epoch: u64,
    /// The admitted location's `profileId`.
    profile: String,
    fence: NanoCloudHostFenceV1,
}

/// What a request answered before its body was read.
enum Reply {
    Ok(reqwest::Response),
    Refused(Refusal),
}

impl NanoCloud {
    /// A client of `account`. In safe mode it never makes a request.
    pub fn new(account: NanoAccount, safe_mode: bool) -> Self {
        let (location, _) = watch::channel(0);
        Self {
            shared: Arc::new(Shared {
                account,
                safe_mode,
                state: Mutex::new(State::default()),
                location,
                next_stream: AtomicU64::new(1),
            }),
            readers: Readers::default(),
            rich: rich::RichState::default(),
        }
    }

    /// Opaque ownership epochs for the isolated browser. The first changes
    /// on every workspace, entitlement or account transition, the second
    /// on a new or revoked cloud location. They carry no account identity.
    pub fn window_epoch(&self) -> (u64, u64) {
        (
            self.account().cloud_custody().epoch,
            self.shared.lock().epoch,
        )
    }

    /// Notify a native window owner when a context read or authoritative
    /// refusal replaced the location, even without an account event.
    pub fn location_changes(&self) -> watch::Receiver<u64> {
        self.shared.location.subscribe()
    }

    fn account(&self) -> &NanoAccount {
        &self.shared.account
    }

    fn url(&self, workspace: &str, route: &[&str]) -> Url {
        let mut segments = vec!["workspaces", workspace, "cloud"];
        segments.extend_from_slice(route);
        self.account().config().api_url(&segments)
    }

    /// `nano_cloud_context_v1`: the cloud location the host can address now,
    /// which becomes the host's current location. `null` without a request
    /// in safe mode, while not signed in, without a selected workspace or its
    /// entitlements, without the `cloud` feature and when the server does
    /// not offer `cloudConversations`; `null` after a request when the
    /// server names no supported family. A context whose custody ended while
    /// it was read (an account, workspace or entitlement change, even one
    /// that changed back) is not adopted: `null`, and the current location is
    /// left as it is.
    ///
    /// # Errors
    /// The refusal of the meta or context read; the current location is then
    /// left as it was.
    pub async fn context(&self) -> Answer<NanoCloudContextAnswerV1> {
        Ok(NanoCloudContextAnswerV1 {
            protocol: NanoCloudContextProtocolV3,
            context: self.paired_context().await?.map(|(legacy, _)| legacy),
        })
    }

    /// The custody a context read may use, or `None` when it must not
    /// contact the server.
    fn gate(&self) -> Option<Custody> {
        if self.shared.safe_mode {
            return None;
        }
        Custody::of(self.account().cloud_custody())
    }

    /// `meta.capabilities.cloudConversations` of the meta document the
    /// account's discovery read; no request of its own.
    async fn offered(&self, generation: u64) -> Answer<bool> {
        match self.account().cloud_offer(generation).await {
            Ok(CloudConversationsOffer::Offered) => Ok(true),
            Ok(CloudConversationsOffer::NotOffered) => Ok(false),
            Ok(CloudConversationsOffer::Malformed) => {
                refuse(NanoCloudErrorCodeV1::UnsupportedServer)
            }
            Err(error) => refuse(NanoCloudErrorCodeV1::from_account(error)),
        }
    }

    /// Admits `fence` when it is exactly the current location and generation
    /// and the account still holds the custody that location was read under:
    /// signed in, the same cloud epoch (so the same workspace, with `cloud`
    /// all along).
    fn admit(&self, fence: &NanoCloudHostFenceV1) -> Answer<Admitted> {
        self.admit_family(fence, "conversations", 1)
    }

    /// Admits a host-local command (`nano_cloud_close_stream_v1`) under the
    /// exact same custody, location epoch and opaque custody stamp as every
    /// other cloud command, without making any network request.
    ///
    /// # Errors
    /// `safe-mode` in safe mode, or `stale-fence` when the fence is absent,
    /// stale or mismatched.
    pub fn admit_local(&self, fence: &NanoCloudHostFenceV1) -> Answer<()> {
        self.admit_family(fence, "conversations", 1).map(|_| ())
    }

    /// Whether `admitted` is still in custody (see [`Shared::holds`]).
    fn holds(&self, admitted: &Admitted) -> bool {
        self.shared.holds(&admitted.custody, admitted.epoch)
    }

    /// The answer of `admitted`, or `stale-fence` when its custody ended
    /// while the request was pending: an answer of an ended custody is not
    /// delivered, even when its fence looks current again (A -> B -> A).
    fn deliver<T>(&self, admitted: &Admitted, answer: Answer<T>) -> Answer<T> {
        if self.holds(admitted) {
            answer
        } else {
            refuse(NanoCloudErrorCodeV1::StaleFence)
        }
    }

    /// Sends one authorized request of `generation`; a refused status is
    /// classified, its body read within the error cap. A refused send is
    /// classified by what it establishes about acceptance
    /// ([`wire::send_refusal`]).
    async fn request<F>(&self, operation: Operation, generation: u64, build: F) -> Answer<Reply>
    where
        F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    {
        let mut response = self
            .account()
            .send_authorized(generation, build)
            .await
            .map_err(|error| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::from_account(error)))?;
        if response.status().is_success() {
            return Ok(Reply::Ok(response));
        }
        let status = response.status().as_u16();
        let body = read_capped(&mut response, MAX_ERROR_BODY)
            .await
            .unwrap_or_default();
        Ok(Reply::Refused(if operation == Operation::Send {
            wire::send_refusal(status, &body)
        } else {
            wire::refusal(operation, status, &body)
        }))
    }

    /// [`Self::request`] for an admitted command. It names the admitted
    /// location's profile in [`PROFILE_HEADER`], so the server refuses it
    /// before any read or effect when the account's profile changed (`409
    /// profile_changed`). That refusal ends the location: `stale-fence`, and
    /// every later command under its fence is refused without a request.
    async fn fenced<F>(&self, operation: Operation, admitted: &Admitted, build: F) -> Answer<Reply>
    where
        F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    {
        let profile = admitted.profile.as_str();
        let reply = self
            .request(operation, admitted.custody.generation, |http, token| {
                build(http, token).header(PROFILE_HEADER, profile)
            })
            .await?;
        if let Reply::Refused(Refusal::Error(
            code @ (NanoCloudErrorCodeV1::StaleFence
            | NanoCloudErrorCodeV1::WorkspaceNotFound
            | NanoCloudErrorCodeV1::ProfileUnavailable),
        )) = reply
        {
            self.shared.end_location(admitted.epoch);
            return refuse(code);
        }
        Ok(reply)
    }

    fn stream_id(&self) -> String {
        format!(
            "str_{}",
            self.shared.next_stream.fetch_add(1, Ordering::Relaxed)
        )
    }

    fn binding(&self, admitted: &Admitted) -> AccountBinding {
        AccountBinding {
            shared: self.shared.clone(),
            custody: admitted.custody.clone(),
            epoch: admitted.epoch,
            status: self.account().subscribe(),
            location: self.shared.location.subscribe(),
            closed: false,
        }
    }

    /// Reads an event-stream answer up to its turn frame. `Err(None)`: the
    /// answer is not an event stream; `Err(Some(end))`: how the stream ended
    /// before its turn frame (the response is dropped either way).
    async fn open(
        &self,
        admitted: &Admitted,
        response: reqwest::Response,
        expected: Option<String>,
        after: u64,
    ) -> Result<TurnStream, Option<StreamEnd>> {
        if !is_event_stream(&response) {
            return Err(None);
        }
        let mut reader = Reader::new(
            response,
            self.binding(admitted),
            MAX_API_BODY,
            expected,
            after,
        );
        let start = reader.start().await.map_err(Some)?;
        Ok(TurnStream {
            id: self.stream_id(),
            fence: admitted.fence.clone(),
            turn_id: start.turn_id,
            session_id: start.session_id,
            reader,
        })
    }

    /// `nano_cloud_conversations_v1` (`GET .../cloud/sessions`).
    ///
    /// # Errors
    /// The admission refusal (no request), `stale-fence` for a changed
    /// profile or an answer that arrived after its custody ended, or the
    /// server's refusal.
    pub async fn conversations(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> Answer<NanoCloudConversationsAnswerV1> {
        let admitted = self.admit(&request.fence)?;
        let url = self.url(&admitted.custody.workspace, &["sessions"]);
        let value = self
            .get_json(Operation::Conversations, &admitted, url)
            .await?;
        let conversations = wire::conversations(value).ok_or(NanoCloudErrorV1::from(
            NanoCloudErrorCodeV1::UnsupportedServer,
        ))?;
        Ok(NanoCloudConversationsAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: admitted.fence,
            conversations,
        })
    }

    /// `nano_cloud_history_v1` (`GET .../cloud/sessions/{sessionId}/messages`).
    /// Without `offset` the server answers the latest page.
    ///
    /// # Errors
    /// `invalid` for a session id, offset or limit outside its rule, the
    /// admission refusal (no request), `stale-fence` for a changed profile or
    /// an answer that arrived after its custody ended, or the server's
    /// refusal.
    pub async fn history(
        &self,
        request: NanoCloudHistoryRequestV1,
    ) -> Answer<NanoCloudHistoryAnswerV1> {
        if !is_session_id(&request.session_id)
            || request.offset.is_some_and(|offset| offset > MAX_QUERY_INT)
            || request
                .limit
                .is_some_and(|limit| !(1..=NANO_CLOUD_HISTORY_PAGE_MAX).contains(&limit))
        {
            return refuse(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit(&request.fence)?;
        let mut url = self.url(
            &admitted.custody.workspace,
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
        let value = self.get_json(Operation::History, &admitted, url).await?;
        let page = wire::history_page(value).ok_or(NanoCloudErrorV1::from(
            NanoCloudErrorCodeV1::UnsupportedServer,
        ))?;
        Ok(NanoCloudHistoryAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: admitted.fence,
            page,
        })
    }

    /// `nano_cloud_turns_v1` (`GET .../cloud/chat/turns`).
    ///
    /// # Errors
    /// The admission refusal (no request), `stale-fence` for a changed
    /// profile or an answer that arrived after its custody ended, or the
    /// server's refusal.
    pub async fn turns(&self, request: NanoCloudFencedRequestV1) -> Answer<NanoCloudTurnsAnswerV1> {
        let admitted = self.admit(&request.fence)?;
        let url = self.url(&admitted.custody.workspace, &["chat", "turns"]);
        let value = self.get_json(Operation::Turns, &admitted, url).await?;
        let turns = wire::turn_states(value).ok_or(NanoCloudErrorV1::from(
            NanoCloudErrorCodeV1::UnsupportedServer,
        ))?;
        Ok(NanoCloudTurnsAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: admitted.fence,
            turns,
        })
    }

    /// The JSON answer of an admitted read. Account failures are answered as
    /// they are; anything the server answered is delivered only in custody.
    async fn get_json(&self, operation: Operation, admitted: &Admitted, url: Url) -> Answer<Value> {
        let reply = self
            .fenced(operation, admitted, |http, token| {
                http.get(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .timeout(API_TIMEOUT)
            })
            .await?;
        let answer = json_body(reply).await;
        self.deliver(admitted, answer)
    }

    /// `nano_cloud_send_v1` (`POST .../cloud/chat/stream`). The message is
    /// sent once; the host never repeats it. `interrupted` means the outcome
    /// is unknown and the server may have accepted the message: no answer
    /// arrived, a refusal that does not establish non-acceptance
    /// ([`wire::send_refusal`]: a proxy's page, no or an unknown code, a code
    /// at another status, `internal`, `upstream_unavailable`), a 2xx answer
    /// that is not the turn's event stream, a stream that ended or broke the
    /// contract before its turn frame, or a custody that ended while waiting
    /// for the answer. An explicit retry reuses the `clientMessageId`: while
    /// the accepting server process still holds the turn, it resumes it from
    /// `seq` 1 or answers `answered`; after a server restart the id is not
    /// recognised and the message would run again.
    ///
    /// # Errors
    /// `invalid` for a client message id, message or session id outside its
    /// rule, the admission refusal (no request), `sign-in-required` or
    /// `device-revoked` when the account refused the request and its one
    /// retry, `stale-fence` for `409 profile_changed`, or another typed
    /// refusal of the facade that establishes that the server did not accept
    /// the message.
    pub async fn send(&self, request: NanoCloudSendRequestV1) -> Answer<NanoCloudSendResult> {
        self.send_to(request, None).await
    }

    async fn send_to(
        &self,
        request: NanoCloudSendRequestV1,
        agent_id: Option<i32>,
    ) -> Answer<NanoCloudSendResult> {
        if !is_client_message_id(&request.client_message_id)
            || request.message.trim().is_empty()
            || request
                .session_id
                .as_deref()
                .is_some_and(|session| !is_session_id(session))
        {
            return refuse(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit(&request.fence)?;
        let body = Bytes::from(
            serde_json::to_vec(&SendWire {
                message: &request.message,
                model: request.model,
                session_id: request.session_id.as_deref(),
                client_message_id: &request.client_message_id,
            })
            .map_err(|_| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::Invalid))?,
        );
        let url = self.chat_url(&admitted, agent_id, request.session_id.as_deref(), "stream")?;
        let answer = |outcome| NanoCloudSendAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: admitted.fence.clone(),
            outcome,
        };
        let unknown = || NanoCloudSendResult {
            answer: answer(NanoCloudSendOutcomeV1::Interrupted),
            stream: None,
        };
        let reply = match self
            .fenced(Operation::Send, &admitted, |http, token| {
                http.post(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "text/event-stream")
                    .header(CONTENT_TYPE, "application/json")
                    .body(body.clone())
            })
            .await
        {
            Ok(reply) => reply,
            // No answer arrived: the request may have reached the server.
            Err(NanoCloudErrorV1 {
                code: NanoCloudErrorCodeV1::Offline,
            }) => return Ok(unknown()),
            Err(error) => return Err(error),
        };
        // The custody ended while the answer was pending: whatever the
        // server answered, the WebView learns nothing of the old custody.
        if !self.holds(&admitted) {
            return Ok(unknown());
        }
        let response = match reply {
            Reply::Ok(response) => response,
            Reply::Refused(Refusal::Answered(session_id)) => {
                return Ok(NanoCloudSendResult {
                    answer: answer(NanoCloudSendOutcomeV1::Answered { session_id }),
                    stream: None,
                });
            }
            Reply::Refused(Refusal::Busy) => {
                return Ok(NanoCloudSendResult {
                    answer: answer(NanoCloudSendOutcomeV1::Busy),
                    stream: None,
                });
            }
            // The answer does not establish that the message was not accepted.
            Reply::Refused(Refusal::Ambiguous) => return Ok(unknown()),
            Reply::Refused(Refusal::TurnLost) => {
                return refuse(NanoCloudErrorCodeV1::UnsupportedServer);
            }
            Reply::Refused(Refusal::Error(code)) => return refuse(code),
        };
        // The server answered 2xx: it may have accepted the message, so any
        // failure before the turn frame leaves the outcome unknown.
        let Ok(stream) = self.open(&admitted, response, None, 0).await else {
            return Ok(unknown());
        };
        Ok(NanoCloudSendResult {
            answer: answer(NanoCloudSendOutcomeV1::Streaming {
                stream_id: stream.id.clone(),
                turn_id: stream.turn_id.clone(),
                session_id: stream.session_id.clone(),
            }),
            stream: Some(stream),
        })
    }

    /// `nano_cloud_turn_events_v1` (`GET .../cloud/chat/turns/{turnId}/events?after=`):
    /// an explicit reconnect from the cursor `after`. `turn-lost` when the
    /// server does not know the turn (it restarted, or the finished turn's
    /// journal expired): its outcome is unknown, the history is the record,
    /// and nothing is resent. `interrupted`: no answer arrived, the stream
    /// ended before the turn frame, or the custody ended while waiting for
    /// the answer or the turn frame.
    ///
    /// # Errors
    /// `invalid` for a turn id or cursor outside its rule, the admission
    /// refusal (no request), `stale-fence` for a changed profile, the
    /// server's refusal, or `unsupported-server` for an answer that is not
    /// this turn's event stream.
    pub async fn turn_events(
        &self,
        request: NanoCloudTurnEventsRequestV1,
    ) -> Answer<NanoCloudTurnEventsResult> {
        if !is_turn_id(&request.turn_id) || request.after > MAX_SAFE_INTEGER {
            return refuse(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit(&request.fence)?;
        let mut url = self.url(
            &admitted.custody.workspace,
            &["chat", "turns", &request.turn_id, "events"],
        );
        url.query_pairs_mut()
            .append_pair("after", &request.after.to_string());
        let answer = |outcome| NanoCloudTurnEventsAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: admitted.fence.clone(),
            outcome,
        };
        let unknown = || NanoCloudTurnEventsResult {
            answer: answer(NanoCloudTurnEventsOutcomeV1::Interrupted),
            stream: None,
        };
        let reply = match self
            .fenced(Operation::TurnEvents, &admitted, |http, token| {
                http.get(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "text/event-stream")
            })
            .await
        {
            Ok(reply) => reply,
            Err(NanoCloudErrorV1 {
                code: NanoCloudErrorCodeV1::Offline,
            }) => return Ok(unknown()),
            Err(error) => return Err(error),
        };
        // The custody ended while the answer was pending: reconnect again
        // under the current fence.
        if !self.holds(&admitted) {
            return Ok(unknown());
        }
        let response = match reply {
            Reply::Ok(response) => response,
            Reply::Refused(Refusal::TurnLost) => {
                return Ok(NanoCloudTurnEventsResult {
                    answer: answer(NanoCloudTurnEventsOutcomeV1::TurnLost),
                    stream: None,
                });
            }
            Reply::Refused(Refusal::Error(code)) => return refuse(code),
            Reply::Refused(Refusal::Answered(_) | Refusal::Busy | Refusal::Ambiguous) => {
                return refuse(NanoCloudErrorCodeV1::UnsupportedServer);
            }
        };
        let stream = match self
            .open(
                &admitted,
                response,
                Some(request.turn_id.clone()),
                request.after,
            )
            .await
        {
            Ok(stream) => stream,
            // A reconnect costs nothing: an answer outside the contract is
            // refused rather than inviting another reconnect.
            Err(None | Some(StreamEnd::ProtocolError { .. })) => {
                return refuse(NanoCloudErrorCodeV1::UnsupportedServer);
            }
            Err(Some(_)) => return Ok(unknown()),
        };
        Ok(NanoCloudTurnEventsResult {
            answer: answer(NanoCloudTurnEventsOutcomeV1::Streaming {
                stream_id: stream.id.clone(),
                turn_id: stream.turn_id.clone(),
                session_id: stream.session_id.clone(),
            }),
            stream: Some(stream),
        })
    }

    /// `nano_cloud_stop_v1` (`POST .../cloud/chat/turns/{turnId}/stop`). The
    /// server answers the turn's state, also for a finished turn, and only
    /// for a turn of the fence's profile (another one looks unknown).
    ///
    /// # Errors
    /// `invalid` for a turn id outside its rule, the admission refusal (no
    /// request), `stale-fence` for a changed profile (nothing stopped) or an
    /// answer that arrived after its custody ended (the stop may have been
    /// applied; it is answered for a finished turn too, so stopping again is
    /// safe), or the server's refusal (`turn-not-found`).
    pub async fn stop(&self, request: NanoCloudStopRequestV1) -> Answer<NanoCloudTurnAnswerV1> {
        if !is_turn_id(&request.turn_id) {
            return refuse(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit(&request.fence)?;
        let url = self.url(
            &admitted.custody.workspace,
            &["chat", "turns", &request.turn_id, "stop"],
        );
        let reply = self
            .fenced(Operation::Stop, &admitted, |http, token| {
                http.post(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .timeout(API_TIMEOUT)
            })
            .await?;
        let value = json_body(reply).await;
        let turn = wire::turn_state(self.deliver(&admitted, value)?)
            .filter(|turn| turn.turn_id == request.turn_id)
            .ok_or(NanoCloudErrorV1::from(
                NanoCloudErrorCodeV1::UnsupportedServer,
            ))?;
        Ok(NanoCloudTurnAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: admitted.fence,
            turn,
        })
    }

    /// `nano_cloud_approval_v1` (`POST .../cloud/chat/turns/{turnId}/approval`):
    /// the user's explicit decision; there is no default.
    ///
    /// # Errors
    /// `invalid` for a turn id or blank request id, the admission refusal (no
    /// request), `stale-fence` for a changed profile (nothing decided) or an
    /// answer that arrived after its custody ended (the decision may have
    /// been applied; a second one is refused with `approval-not-pending`),
    /// or the server's refusal (`turn-not-found`, `turn-not-running`,
    /// `approval-not-pending`, `not-found`).
    pub async fn approval(
        &self,
        request: NanoCloudApprovalRequestV1,
    ) -> Answer<NanoCloudTurnAnswerV1> {
        if !is_turn_id(&request.turn_id) || request.request_id.trim().is_empty() {
            return refuse(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit(&request.fence)?;
        let body = Bytes::from(
            serde_json::to_vec(&ApprovalWire {
                request_id: &request.request_id,
                choice: request.choice,
            })
            .map_err(|_| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::Invalid))?,
        );
        let url = self.url(
            &admitted.custody.workspace,
            &["chat", "turns", &request.turn_id, "approval"],
        );
        let reply = self
            .fenced(Operation::Approval, &admitted, |http, token| {
                http.post(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .header(CONTENT_TYPE, "application/json")
                    .body(body.clone())
                    .timeout(API_TIMEOUT)
            })
            .await?;
        let value = json_body(reply).await;
        let turn = wire::turn_state(self.deliver(&admitted, value)?)
            .filter(|turn| turn.turn_id == request.turn_id)
            .ok_or(NanoCloudErrorV1::from(
                NanoCloudErrorCodeV1::UnsupportedServer,
            ))?;
        Ok(NanoCloudTurnAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: admitted.fence,
            turn,
        })
    }
}

// ---------------------------------------------------------------------------
// The consumer-driven stream transport (v2, `readers.rs`)
// ---------------------------------------------------------------------------

impl NanoCloud {
    /// `nano_cloud_send_v2`: [`Self::send`], whose stream becomes a reader
    /// that is read with [`Self::read_stream_v2`]. A `streaming` answer names
    /// a reader registered before the answer exists; nothing is delivered
    /// unasked. When the document that sent it was replaced meanwhile
    /// ([`Self::release_readers`]) no reader is registered, the stream is
    /// dropped and the outcome is `interrupted`.
    ///
    /// # Errors
    /// As [`Self::send`].
    pub async fn send_v2(&self, request: NanoCloudSendRequestV1) -> Answer<NanoCloudSendAnswerV2> {
        self.send_to_v2(request, None).await
    }

    async fn send_to_v2(
        &self,
        request: NanoCloudSendRequestV1,
        agent_id: Option<i32>,
    ) -> Answer<NanoCloudSendAnswerV2> {
        let document = self.readers.document();
        let NanoCloudSendResult { answer, stream } = self.send_to(request, agent_id).await?;
        let outcome = match stream {
            None => answer.outcome,
            Some(stream) => {
                if self.readers.open(stream.into(), document) {
                    answer.outcome
                } else {
                    NanoCloudSendOutcomeV1::Interrupted
                }
            }
        };
        Ok(NanoCloudSendAnswerV2 {
            protocol: NanoCloudStreamProtocolV2,
            fence: answer.fence,
            outcome,
        })
    }

    /// `nano_cloud_turn_events_v2`: [`Self::turn_events`], whose stream
    /// becomes a reader as for [`Self::send_v2`].
    ///
    /// # Errors
    /// As [`Self::turn_events`].
    pub async fn turn_events_v2(
        &self,
        request: NanoCloudTurnEventsRequestV1,
    ) -> Answer<NanoCloudTurnEventsAnswerV2> {
        let document = self.readers.document();
        let NanoCloudTurnEventsResult { answer, stream } = self.turn_events(request).await?;
        let outcome = match stream {
            None => answer.outcome,
            Some(stream) => {
                if self.readers.open(stream.into(), document) {
                    answer.outcome
                } else {
                    NanoCloudTurnEventsOutcomeV1::Interrupted
                }
            }
        };
        Ok(NanoCloudTurnEventsAnswerV2 {
            protocol: NanoCloudStreamProtocolV2,
            fence: answer.fence,
            outcome,
        })
    }

    /// `nano_cloud_read_stream_v2`: the next frame of the reader the fence
    /// opened, read from the server for this read only. While it waits, every
    /// custody change wakes it and it answers the `revoked` end; a close
    /// answers the `closed` end. `not-open` when no such reader is open.
    ///
    /// # Errors
    /// `invalid` for a blank stream id, the admission refusal (no request),
    /// or `read-pending` while another read of the stream is outstanding
    /// (nothing is read).
    pub async fn read_stream_v2(
        &self,
        request: NanoCloudReadStreamRequestV2,
    ) -> Result<NanoCloudReadStreamAnswerV2, NanoCloudErrorV2> {
        if request.stream_id.trim().is_empty() {
            return Err(NanoCloudErrorCodeV1::Invalid.into());
        }
        let admitted = self.admit(&request.fence)?;
        let outcome = match self.readers.read(&request.stream_id, &admitted.fence).await {
            Read::Frame { turn_id, frame } => NanoCloudReadOutcomeV2::Frame { turn_id, frame },
            Read::NotOpen => NanoCloudReadOutcomeV2::NotOpen,
            Read::Pending => return Err(NanoCloudErrorCodeV2::ReadPending.into()),
        };
        Ok(NanoCloudReadStreamAnswerV2 {
            protocol: NanoCloudStreamProtocolV2,
            fence: admitted.fence,
            stream_id: request.stream_id,
            outcome,
        })
    }

    /// `nano_cloud_close_stream_v2`: drops the reader without a server
    /// request (the server turn continues; only an explicit reconnect
    /// resumes it). An outstanding read answers the `closed` end frame.
    ///
    /// # Errors
    /// `invalid` for a blank stream id, or the admission refusal.
    pub fn close_stream_v2(
        &self,
        request: NanoCloudCloseStreamRequestV1,
    ) -> Answer<NanoCloudCloseStreamAnswerV2> {
        if request.stream_id.trim().is_empty() {
            return refuse(NanoCloudErrorCodeV1::Invalid);
        }
        let admitted = self.admit(&request.fence)?;
        let closed = self.readers.close(&request.stream_id, &admitted.fence);
        Ok(NanoCloudCloseStreamAnswerV2 {
            protocol: NanoCloudStreamProtocolV2,
            fence: admitted.fence,
            closed,
        })
    }

    /// Drops every v2 reader without a server request: the document that
    /// opened them was replaced (a reload or navigation of the main window).
    /// A send or reconnect that started before registers none. How many
    /// readers left.
    pub fn release_readers(&self) -> usize {
        self.readers.release()
    }

    /// How many v2 readers are open.
    #[cfg(test)]
    pub(crate) fn open_readers(&self) -> usize {
        self.readers.len()
    }
}

/// The body of `send` (`NanoCloudSendWireV1`, `ChatRequest`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SendWire<'a> {
    message: &'a str,
    model: Option<NanoModeIdV1>,
    session_id: Option<&'a str>,
    client_message_id: &'a str,
}

/// The body of `approval` (`NanoCloudApprovalWireV1`, `HermesApprovalDecisionRequest`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ApprovalWire<'a> {
    request_id: &'a str,
    choice: NanoCloudApprovalChoiceV1,
}

/// The JSON document of an accepted answer within `MAX_API_BODY`.
async fn json_body(reply: Reply) -> Answer<Value> {
    let mut response = match reply {
        Reply::Ok(response) => response,
        Reply::Refused(Refusal::Error(code)) => return refuse(code),
        // A send or reconnect outcome code on another operation.
        Reply::Refused(_) => return refuse(NanoCloudErrorCodeV1::UnsupportedServer),
    };
    let body = read_capped(&mut response, MAX_API_BODY)
        .await
        .map_err(|error| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::from_account(error)))?;
    serde_json::from_slice(&body)
        .map_err(|_| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::UnsupportedServer))
}

fn is_event_stream(response: &reqwest::Response) -> bool {
    response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|essence| essence.trim().eq_ignore_ascii_case("text/event-stream"))
}

// ---------------------------------------------------------------------------
// Turn streams
// ---------------------------------------------------------------------------

/// The binding of a stream: the account custody and the location epoch of
/// its admission. Both are compared, not the values they describe, so a
/// round trip that coalesced into one wakeup (or none) still revokes.
struct AccountBinding {
    shared: Arc<Shared>,
    custody: Custody,
    epoch: u64,
    status: watch::Receiver<NanoAccountStatusV1>,
    location: watch::Receiver<u64>,
    closed: bool,
}

impl Binding for AccountBinding {
    fn current(&self) -> bool {
        !self.closed && self.shared.holds(&self.custody, self.epoch)
    }

    async fn changed(&mut self) {
        if self.closed {
            return std::future::pending().await;
        }
        let changed = tokio::select! {
            changed = self.status.changed() => changed,
            changed = self.location.changed() => changed,
        };
        if changed.is_err() {
            self.closed = true;
        }
    }

    /// `GET /me` once through the account's authorized boundary
    /// (`NanoAccount::revalidate`): a revoked device or a refused credential
    /// expires the account, which ends this custody; an unreachable server
    /// changes nothing. The check runs as its own task, so an expiry it
    /// started completes under the account's lock even when the reader
    /// stops waiting for it.
    fn revalidate(&self) -> impl Future<Output = ()> + Send + 'static {
        let account = self.shared.account.clone();
        let generation = self.custody.generation;
        async move {
            let _ = tokio::spawn(async move { account.revalidate(generation).await }).await;
        }
    }
}

/// One open turn stream, bound to the fence that opened it and the custody
/// of its admission. Pull frames with [`TurnStream::next`]; each comes as the
/// payload of [`NANO_CLOUD_EVENT_V1`]. Dropping or closing it makes no
/// request: the server turn continues, and an explicit reconnect resumes it
/// from the cursor.
///
/// # Revocation and idle ownership
///
/// The stream is revoked when its custody ends: a sign-out, device
/// revocation or new account generation, a workspace switch, the end of the
/// workspace's `cloud` entitlement, or a replaced or cleared location — each
/// also when it changes back before anything is pulled — and while the
/// account is not signed in (a transient `offline` too, which ends no
/// custody: the same fence reconnects once signed in). Revocation is seen
/// by a pull: a [`TurnStream::next`] that is pending wakes at once, drops the
/// response (which cuts the upstream request) and answers `revoked`; the
/// next pull after a revocation does the same before delivering any frame it
/// already read. Nothing of a stream runs in the background, so a stream
/// that nobody pulls keeps its response, and the server keeps writing into
/// it, until it is pulled, closed or dropped. Its owner must therefore keep
/// a pull pending or drop the stream itself when the custody ends: the v2
/// readers (`readers.rs`) wait for exactly that while no read is
/// outstanding.
///
/// An end without the turn's outcome (`ended`, `interrupted`) is answered
/// after one check of the account through its authorized boundary
/// (`NanoAccount::revalidate`): `revoked` when that check ended the
/// custody (a revoked device, a refused credential), else the end as it
/// was. An unreachable server changes nothing.
pub struct TurnStream {
    id: String,
    fence: NanoCloudHostFenceV1,
    turn_id: String,
    session_id: Option<String>,
    reader: Reader<reqwest::Response, AccountBinding>,
}

impl fmt::Debug for TurnStream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TurnStream")
            .field("id", &self.id)
            .field("turn_id", &self.turn_id)
            .field("cursor", &self.reader.cursor())
            .field("ended", &self.reader.ended())
            .finish_non_exhaustive()
    }
}

impl TurnStream {
    /// The host-issued stream id.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// The server turn.
    pub fn turn_id(&self) -> &str {
        &self.turn_id
    }

    /// The conversation the turn frame named (`null` for a new one).
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    /// The fence that opened the stream.
    pub fn fence(&self) -> &NanoCloudHostFenceV1 {
        &self.fence
    }

    /// The last accepted `seq`.
    pub fn cursor(&self) -> u64 {
        self.reader.cursor()
    }

    fn event(&self, frame: StreamFrame) -> NanoCloudStreamEventV1 {
        NanoCloudStreamEventV1 {
            protocol: NanoCloudProtocolV1,
            fence: self.fence.clone(),
            stream_id: self.id.clone(),
            turn_id: self.turn_id.clone(),
            frame,
        }
    }

    /// The next frame: an event, or the end and the final cursor. `None`
    /// after the end frame. Reads from the server only while no decoded
    /// frame is waiting; while it waits, a revocation ends it at once with
    /// `revoked`.
    pub async fn next(&mut self) -> Option<NanoCloudStreamEventV1> {
        let frame = self.reader.pull().await?;
        Some(self.event(frame))
    }

    /// `nano_cloud_close_stream_v1`: drops the upstream response without a
    /// request and answers the `closed` end frame, or `None` when the stream
    /// had already ended.
    pub fn close(mut self) -> Option<NanoCloudStreamEventV1> {
        let frame = self.reader.close()?;
        Some(self.event(frame))
    }
}
