//! The graphs family's requests and answers (`contracts/nano-cloud-graphs-v1.ts`)
//! and the facade wire the host consumes.
//!
//! - WebView requests are strict: unknown fields are refused, ids must be
//!   canonical, revisions safe integers (draft and run revisions >= 1, task
//!   revisions >= 0). The only run command a native client sends is
//!   `cancel`; every other action of the owner stays in the web window.
//! - Server records are read forward-compatibly: unknown members are
//!   ignored, but every member the contract needs must be present and of its
//!   type, `contractVersion` must be 1, ids canonical and unique, revisions
//!   safe, statuses and kernel protocols within this version's sets. A record
//!   outside that is `unsupported-server` for a read and leaves an effect
//!   `unconfirmed`. A member the owner's record declares with a default
//!   (`kernelProtocol` 1, `resultAvailable` false, the nullable ones `null`)
//!   is written with that default when an older writer omitted it.
//! - Answers are the shared presentation records (`graph-execution-v1.ts`,
//!   `graph-drafts-v1.ts`) with every member written, so a host answer goes
//!   into the shared run panel without an adapter. Only `usage` is absent
//!   when there is no valid summary.
//! - A run's `usage` is read on its own, only on a read of one top-level run:
//!   a summary outside its rules is omitted, never its run. Its confirmed
//!   credits are the server's decimal text itself ([`NanoCloudCreditsV1`]),
//!   at most 15 significant digits so the WebView reads them exactly.
//! - Answers carry known fields only and no server error text.

use std::collections::{BTreeMap, HashSet};

use serde::de::{DeserializeOwned, IgnoredAny};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::value::RawValue;
use serde_json::{Number, Value};

use crate::cloud::{MAX_SAFE_INTEGER, NanoCloudErrorCodeV1, NanoCloudHostFenceV1};
use crate::wire::NanoServerErrorCodeV1;

/// `NANO_CLOUD_GRAPHS_PROTOCOL`: the literal `protocol: 1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct NanoCloudGraphsProtocolV1;

impl TryFrom<u8> for NanoCloudGraphsProtocolV1 {
    type Error = String;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        if value == 1 {
            Ok(Self)
        } else {
            Err(format!("unsupported Nano cloud graphs protocol {value}"))
        }
    }
}

impl From<NanoCloudGraphsProtocolV1> for u8 {
    fn from(_: NanoCloudGraphsProtocolV1) -> Self {
        1
    }
}

/// The literal `contractVersion: 1` of every shared graph record.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct GraphContractV1;

impl TryFrom<u8> for GraphContractV1 {
    type Error = String;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        if value == 1 {
            Ok(Self)
        } else {
            Err(format!("unsupported graph contract {value}"))
        }
    }
}

impl From<GraphContractV1> for u8 {
    fn from(_: GraphContractV1) -> Self {
        1
    }
}

/// A member that must be present and may be `null`.
fn required<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::deserialize(deserializer)
}

/// `NANO_CLOUD_GRAPH_ID`: a canonical lowercase UUID that is not nil.
#[must_use]
pub fn is_graph_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(byte),
        })
        && bytes.iter().any(|byte| !matches!(*byte, b'0' | b'-'))
}

/// A draft or run revision: `1..=MAX_SAFE_INTEGER`.
#[must_use]
pub const fn is_revision(value: u64) -> bool {
    value >= 1 && value <= MAX_SAFE_INTEGER
}

/// A task revision: `0..=MAX_SAFE_INTEGER` (the kernel creates tasks at 0).
#[must_use]
pub const fn is_task_revision(value: u64) -> bool {
    value <= MAX_SAFE_INTEGER
}

/// `NANO_CLOUD_GRAPH_RUN_STATUSES_V1` (`GraphRunStatusV1`).
const RUN_STATUSES: [&str; 5] = ["running", "succeeded", "failed", "cancelled", "uncertain"];

/// `NANO_CLOUD_GRAPH_TASK_STATUSES_V1` (`GraphTaskStatusV1`).
const TASK_STATUSES: [&str; 8] = [
    "running",
    "succeeded",
    "failed",
    "cancelled",
    "uncertain",
    "awaitingApproval",
    "ready",
    "skipped",
];

/// `NANO_CLOUD_GRAPH_CREDIT_DIGITS_V1`: every decimal with at most this many
/// significant digits survives a binary64 round trip exactly.
pub const NANO_CLOUD_GRAPH_CREDIT_DIGITS: usize = 15;

// ---------------------------------------------------------------------------
// Requests (WebView -> host); unknown fields are refused
// ---------------------------------------------------------------------------

/// `NanoCloudGraphsFencedRequestV1`: capabilities and the draft list.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudGraphsFencedRequestV1 {
    pub fence: NanoCloudHostFenceV1,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudGraphsReadRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub draft_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudGraphsSaveRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub draft_id: String,
    /// Present; `null` creates the draft.
    #[serde(deserialize_with = "required")]
    pub expected_revision: Option<u64>,
    /// Exact piui-system text; never parsed or re-serialized here.
    pub document: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudGraphsPreflightRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub draft_id: String,
    pub draft_revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudGraphsRunsRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub draft_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudGraphsRunRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub run_id: String,
}

/// `RunInputValue`: text, a number or a flag; `null`, arrays and objects are refused.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum NanoCloudGraphInputValueV1 {
    Text(String),
    Flag(bool),
    Number(Number),
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudGraphsStartRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub run_id: String,
    pub command_id: String,
    pub draft_id: String,
    pub draft_revision: u64,
    /// Sorted by name, so every explicit retry of the same request sends the
    /// same body (the server's receipt hash covers it).
    pub inputs: BTreeMap<String, NanoCloudGraphInputValueV1>,
}

/// `NanoCloudGraphActionV1`: the one run command a native client sends.
/// Pausing, resuming, decisions, repeats, retries of an uncertain step and
/// reconciliation may start or bill new attempts; they stay in the web
/// window. Any other action is refused `invalid` before admission.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NanoCloudGraphActionV1 {
    Cancel,
}

/// A cancel names the run, its command identity and the revision the person
/// saw; no step, task revision or approval.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudGraphsCommandRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub run_id: String,
    pub command_id: String,
    pub expected_revision: u64,
    pub action: NanoCloudGraphActionV1,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudGraphsResultRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub run_id: String,
    pub step_id: String,
    /// A task revision, `>= 0`.
    pub task_revision: u64,
}

// ---------------------------------------------------------------------------
// Values and answers (host -> WebView)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphProfileOfferV1 {
    pub harness: String,
    pub permission_modes: Vec<String>,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphDefaultProfileV1 {
    pub harness: String,
    pub permission_mode: String,
    pub model: String,
}

/// `NanoCloudGraphFeaturesV1`: what a new protocol 2 run may contain here.
/// Open sets read by name; `executors` is required, never "none" by absence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphFeaturesV1 {
    pub subpipelines: bool,
    pub coordinator_tools: Vec<String>,
    pub executors: Vec<String>,
}

/// `NanoCloudGraphCapabilitiesV1` (a `GraphCloudCapabilitiesV1`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudGraphCapabilitiesV1 {
    Available {
        contract_version: GraphContractV1,
        /// 1 or 2: the kernel protocol new runs are created on.
        kernel_protocol: u64,
        profiles: Vec<NanoCloudGraphProfileOfferV1>,
        default_profile: Option<NanoCloudGraphDefaultProfileV1>,
        /// `null` under protocol 1.
        features: Option<NanoCloudGraphFeaturesV1>,
    },
    Unavailable {
        contract_version: GraphContractV1,
        code: String,
    },
}

/// `GraphDraftSummary`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphDraftSummaryV1 {
    pub id: String,
    pub name: String,
    pub revision: u64,
}

/// `GraphDraftSnapshot`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphDraftSnapshotV1 {
    pub contract_version: GraphContractV1,
    pub id: String,
    pub revision: u64,
    pub document: String,
}

/// `NanoCloudGraphRefusalSubjectV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudGraphRefusalSubjectV1 {
    Profile {
        id: String,
    },
    Step {
        id: String,
    },
    Team {
        id: String,
    },
    Pipeline {
        id: String,
    },
    SendEdge {
        from_member_id: String,
        to_member_id: String,
    },
    ObserveEdge {
        from_member_id: String,
        to_member_id: String,
    },
    /// A subject kind this contract does not name: shown with its name, never dropped.
    Other {
        name: String,
        id: Option<String>,
    },
}

/// `NanoCloudGraphRefusalV1` (a `GraphCloudRefusalV1`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphRefusalV1 {
    pub code: String,
    pub subject: NanoCloudGraphRefusalSubjectV1,
    pub pipeline_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NanoCloudGraphPreflightKindV1 {
    Admitted,
    Refused,
    Unavailable,
    Conflict,
    Rejected,
}

/// `NanoCloudGraphPreflightV1` (a `GraphCloudPreflightV1`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphPreflightV1 {
    pub contract_version: GraphContractV1,
    pub kind: NanoCloudGraphPreflightKindV1,
    /// 1 or 2.
    pub kernel_protocol: u64,
    pub refusals: Vec<NanoCloudGraphRefusalV1>,
    pub code: Option<String>,
}

/// `NanoCloudGraphTaskV1` (a `GraphCloudTaskV1`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphTaskV1 {
    /// Non-empty, unique within its run.
    pub step_id: String,
    pub name: String,
    /// `>= 0`.
    pub revision: u64,
    /// One of `GraphTaskStatusV1`.
    pub status: String,
    pub failure_code: Option<String>,
    pub result_available: bool,
    pub executor: Option<String>,
    pub child_run_id: Option<String>,
}

/// Confirmed credits as the exact decimal text the server wrote: a JSON
/// number, finite, not negative, zero or in binary64's normal range, with at
/// most [`NANO_CLOUD_GRAPH_CREDIT_DIGITS`] significant digits. Never rounded
/// or rewritten on the host; the WebView parses it once, exactly.
#[derive(Debug, Clone)]
pub struct NanoCloudCreditsV1(Box<RawValue>);

impl NanoCloudCreditsV1 {
    /// The number's text as the server wrote it.
    #[must_use]
    pub fn as_str(&self) -> &str {
        self.0.get()
    }

    fn of(raw: Box<RawValue>) -> Option<Self> {
        let text = raw.get();
        // A JSON number that is not negative: no sign, no string, no literal.
        if !text
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        let digits = significant_digits(text);
        // The 15-digit guarantee holds in binary64's normal range only: a zero
        // is a zero, and a non-zero amount the WebView would read below
        // `f64::MIN_POSITIVE` (or as 0, `1e-400`) is never forwarded.
        let exact = serde_json::from_str::<f64>(text).ok().is_some_and(|value| {
            value.is_finite()
                && if digits == 0 {
                    value == 0.0
                } else {
                    value >= f64::MIN_POSITIVE
                }
        });
        (exact && digits <= NANO_CLOUD_GRAPH_CREDIT_DIGITS).then_some(Self(raw))
    }
}

/// The significant digits of a JSON number's text: its mantissa's digits
/// without leading and trailing zeros (trailing zeros change no value).
fn significant_digits(text: &str) -> usize {
    let mantissa = text.split(['e', 'E']).next().unwrap_or_default();
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    digits.trim_start_matches('0').trim_end_matches('0').len()
}

impl PartialEq for NanoCloudCreditsV1 {
    fn eq(&self, other: &Self) -> bool {
        self.as_str() == other.as_str()
    }
}

impl Eq for NanoCloudCreditsV1 {}

impl Serialize for NanoCloudCreditsV1 {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(serializer)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NanoCloudGraphUsageKindV1 {
    Recorded,
    Partial,
    Unmetered,
}

/// `NanoCloudGraphRunUsageV1`: the attempts the server recorded under one
/// top-level run, exactly as it stated them. `partial` and `unmetered` carry
/// no figure; a `recorded` summary carries its counts, and confirmed credits
/// only when every attempt is priced. An unknown count or price is `null`,
/// never zero.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphRunUsageV1 {
    pub kind: NanoCloudGraphUsageKindV1,
    pub attempts: Option<u64>,
    pub unpriced: Option<u64>,
    pub confirmed_credits: Option<NanoCloudCreditsV1>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub without_tokens: Option<u64>,
}

/// `NanoCloudGraphRunV1`: `GraphCloudRunV1` with every member written,
/// kernel protocols 1 and 2.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphRunV1 {
    pub contract_version: GraphContractV1,
    pub id: String,
    pub draft_id: String,
    pub draft_revision: u64,
    pub revision: u64,
    /// One of `GraphRunStatusV1`.
    pub status: String,
    pub cancel_requested: bool,
    /// As the server wrote it (ISO 8601); shown, never compared.
    pub created_at_utc: String,
    pub paused: bool,
    pub tasks: Vec<NanoCloudGraphTaskV1>,
    /// 1 or 2.
    pub kernel_protocol: u64,
    pub pause_code: Option<String>,
    pub parent_run_id: Option<String>,
    pub parent_step_id: Option<String>,
    /// Only on a read of one top-level run, and only when valid; absent
    /// otherwise (lists, children and receipts never carry it).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<NanoCloudGraphRunUsageV1>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudGraphOutputV1 {
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NanoCloudGraphResultKindV1 {
    Available,
    Unavailable,
}

/// `NanoCloudGraphTaskResultV1` (a `GraphCloudResultV1`): `available` with
/// its text and outputs and `code: null`; `unavailable` with its code,
/// `text: null` and no outputs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphTaskResultV1 {
    pub contract_version: GraphContractV1,
    pub run_id: String,
    pub step_id: String,
    pub task_revision: u64,
    pub kind: NanoCloudGraphResultKindV1,
    pub outputs: Vec<NanoCloudGraphOutputV1>,
    pub text: Option<String>,
    pub code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsCapabilitiesAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub capabilities: NanoCloudGraphCapabilitiesV1,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsListAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub drafts: Vec<NanoCloudGraphDraftSummaryV1>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsReadAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub draft: Option<NanoCloudGraphDraftSnapshotV1>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NanoCloudGraphSaveRejectionV1 {
    InvalidDocument,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudGraphsSaveOutcomeV1 {
    Saved {
        snapshot: NanoCloudGraphDraftSnapshotV1,
    },
    Conflict,
    Rejected {
        reason: NanoCloudGraphSaveRejectionV1,
    },
    Unconfirmed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsSaveAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudGraphsSaveOutcomeV1,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsPreflightAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub preflight: NanoCloudGraphPreflightV1,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsRunsAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub runs: Vec<NanoCloudGraphRunV1>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsRunAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub run: Option<NanoCloudGraphRunV1>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudGraphsStartOutcomeV1 {
    /// Boxed: a run dwarfs the other outcomes; serde serialises `Box<T>`
    /// transparently, so the JSON shape is unchanged.
    Accepted {
        run: Box<NanoCloudGraphRunV1>,
    },
    Rejected {
        code: String,
        refusals: Vec<NanoCloudGraphRefusalV1>,
    },
    Conflict {
        code: String,
    },
    Unconfirmed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsStartAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudGraphsStartOutcomeV1,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudGraphsCommandOutcomeV1 {
    /// Boxed for the same reason as the start outcome; JSON is unchanged.
    Accepted {
        run: Box<NanoCloudGraphRunV1>,
    },
    Rejected {
        code: String,
    },
    Conflict {
        code: String,
    },
    NotFound,
    Unconfirmed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsCommandAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudGraphsCommandOutcomeV1,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphsResultAnswerV1 {
    pub protocol: NanoCloudGraphsProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub result: Option<NanoCloudGraphTaskResultV1>,
}

// ---------------------------------------------------------------------------
// Facade request bodies (exactly the existing owner's request records)
// ---------------------------------------------------------------------------

/// `HermesGraphDraftSaveRequest`.
pub(crate) fn save_body(request: &NanoCloudGraphsSaveRequestV1) -> Value {
    serde_json::json!({
        "contractVersion": 1,
        "id": request.draft_id,
        "expectedRevision": request.expected_revision,
        "document": request.document,
    })
}

/// `HermesGraphPreflightRequest`.
pub(crate) fn preflight_body(request: &NanoCloudGraphsPreflightRequestV1) -> Value {
    serde_json::json!({ "contractVersion": 1, "draftRevision": request.draft_revision })
}

/// `HermesGraphStartRequest`: pinned data is never offered from a WebView.
pub(crate) fn start_body(request: &NanoCloudGraphsStartRequestV1) -> Value {
    serde_json::json!({
        "contractVersion": 1,
        "runId": request.run_id,
        "commandId": request.command_id,
        "draftId": request.draft_id,
        "draftRevision": request.draft_revision,
        "inputs": request.inputs,
        "usePinnedData": false,
    })
}

/// `HermesGraphCommandRequest` of a cancel: no step, task revision or approval.
pub(crate) fn command_body(request: &NanoCloudGraphsCommandRequestV1) -> Value {
    serde_json::json!({
        "contractVersion": 1,
        "commandId": request.command_id,
        "expectedRevision": request.expected_revision,
        "action": request.action,
    })
}

// ---------------------------------------------------------------------------
// Facade records the host reads (forward-compatible)
// ---------------------------------------------------------------------------

/// Whether `body` is one JSON document (what a success of a JSON route must be).
pub(crate) fn is_json(body: &[u8]) -> bool {
    serde_json::from_slice::<IgnoredAny>(body).is_ok()
}

fn parse<T: DeserializeOwned>(body: &[u8]) -> Result<T, ()> {
    serde_json::from_slice(body).map_err(|_| ())
}

fn positive(value: i64) -> Result<u64, ()> {
    u64::try_from(value)
        .ok()
        .filter(|value| is_revision(*value))
        .ok_or(())
}

fn task_revision(value: i64) -> Result<u64, ()> {
    u64::try_from(value)
        .ok()
        .filter(|value| is_task_revision(*value))
        .ok_or(())
}

/// `NanoCloudGraphKernelProtocolV1`: 1 or 2.
fn kernel(value: i64) -> Result<u64, ()> {
    match value {
        1 => Ok(1),
        2 => Ok(2),
        _ => Err(()),
    }
}

/// The owner's record default of `kernelProtocol` (`HermesGraphRunView`,
/// `HermesGraphCapabilities`): a writer before protocol 2 omits it.
const fn protocol_one() -> i64 {
    1
}

fn graph_id(value: String) -> Result<String, ()> {
    if is_graph_id(&value) {
        Ok(value)
    } else {
        Err(())
    }
}

fn optional_graph_id(value: Option<String>) -> Result<Option<String>, ()> {
    value.map(graph_id).transpose()
}

fn non_empty(value: String) -> Result<String, ()> {
    if value.is_empty() { Err(()) } else { Ok(value) }
}

/// Not blank, as the presentation reads a name of an open set.
fn text(value: String) -> Result<String, ()> {
    if value.trim().is_empty() {
        Err(())
    } else {
        Ok(value)
    }
}

fn one_of(value: String, set: &[&str]) -> Result<String, ()> {
    if set.contains(&value.as_str()) {
        Ok(value)
    } else {
        Err(())
    }
}

fn contract_one(value: i64) -> Result<(), ()> {
    if value == 1 { Ok(()) } else { Err(()) }
}

/// Each key once: a record listed twice is ambiguous.
fn unique<'a>(keys: impl IntoIterator<Item = &'a str>) -> Result<(), ()> {
    let mut seen = HashSet::new();
    keys.into_iter()
        .all(|key| seen.insert(key))
        .then_some(())
        .ok_or(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProfileOfferWire {
    harness: String,
    permission_modes: Vec<String>,
    models: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DefaultProfileWire {
    harness: String,
    permission_mode: String,
    model: String,
}

/// `HermesGraphCloudFeatures`. A server that declares the graphs family
/// always writes `executors`; features without them are outside the contract.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FeaturesWire {
    subpipelines: bool,
    coordinator_tools: Vec<String>,
    executors: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CapabilitiesWire {
    contract_version: i64,
    kind: String,
    #[serde(default)]
    profiles: Vec<ProfileOfferWire>,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    default_profile: Option<DefaultProfileWire>,
    #[serde(default = "protocol_one")]
    kernel_protocol: i64,
    #[serde(default)]
    features: Option<FeaturesWire>,
}

fn names(values: Vec<String>) -> Result<Vec<String>, ()> {
    values.into_iter().map(text).collect()
}

/// `HermesGraphCapabilities`.
pub(crate) fn capabilities(body: &[u8]) -> Result<NanoCloudGraphCapabilitiesV1, ()> {
    let wire: CapabilitiesWire = parse(body)?;
    contract_one(wire.contract_version)?;
    match wire.kind.as_str() {
        "available" => Ok(NanoCloudGraphCapabilitiesV1::Available {
            contract_version: GraphContractV1,
            kernel_protocol: kernel(wire.kernel_protocol)?,
            profiles: wire
                .profiles
                .into_iter()
                .map(|offer| NanoCloudGraphProfileOfferV1 {
                    harness: offer.harness,
                    permission_modes: offer.permission_modes,
                    models: offer.models,
                })
                .collect(),
            default_profile: wire
                .default_profile
                .map(|profile| NanoCloudGraphDefaultProfileV1 {
                    harness: profile.harness,
                    permission_mode: profile.permission_mode,
                    model: profile.model,
                }),
            features: wire
                .features
                .map(|features| {
                    Ok::<_, ()>(NanoCloudGraphFeaturesV1 {
                        subpipelines: features.subpipelines,
                        coordinator_tools: names(features.coordinator_tools)?,
                        executors: names(features.executors)?,
                    })
                })
                .transpose()?,
        }),
        "unavailable" => Ok(NanoCloudGraphCapabilitiesV1::Unavailable {
            contract_version: GraphContractV1,
            code: non_empty(wire.code.ok_or(())?)?,
        }),
        _ => Err(()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SummaryWire {
    id: String,
    name: String,
    revision: i64,
}

/// `HermesGraphDraftSummary[]`, each id once.
pub(crate) fn drafts(body: &[u8]) -> Result<Vec<NanoCloudGraphDraftSummaryV1>, ()> {
    let wire: Vec<SummaryWire> = parse(body)?;
    let drafts = wire
        .into_iter()
        .map(|summary| {
            Ok(NanoCloudGraphDraftSummaryV1 {
                id: graph_id(summary.id)?,
                name: summary.name,
                revision: positive(summary.revision)?,
            })
        })
        .collect::<Result<Vec<_>, ()>>()?;
    unique(drafts.iter().map(|draft| draft.id.as_str()))?;
    Ok(drafts)
}

/// The stored document of `draft_id` (`GET graphs/{draftId}`): the body is
/// the text exactly as stored, its revision the `x-nano-graph-revision`
/// header, a canonical positive decimal.
pub(crate) fn document_snapshot(
    revision: Option<&str>,
    text: String,
    draft_id: &str,
) -> Result<NanoCloudGraphDraftSnapshotV1, ()> {
    let revision = revision.ok_or(())?;
    if revision.is_empty()
        || revision.starts_with('0')
        || !revision.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(());
    }
    Ok(NanoCloudGraphDraftSnapshotV1 {
        contract_version: GraphContractV1,
        id: graph_id(draft_id.to_owned())?,
        revision: positive(revision.parse().map_err(|_| ())?)?,
        document: text,
    })
}

/// The `saved` acknowledgement: the snapshot without its document.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedWire {
    contract_version: i64,
    id: String,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveWire {
    kind: String,
    #[serde(default)]
    snapshot: Option<SavedWire>,
    #[serde(default)]
    code: Option<String>,
}

/// `NanoDesktopCloudGraphSaveDto`; `None` when it establishes no outcome.
///
/// The owner stores or replays exactly the request's document: a fresh write
/// stores it, and a replay requires the stored document to be ordinal-equal
/// (`HermesGraphDraftService.SaveAsync`, `IsReplay`). So the acknowledgement
/// carries only the identity and the revision, which must be the expected one
/// plus one, and the snapshot's document is the request's own.
pub(crate) fn saved(
    body: &[u8],
    request: &NanoCloudGraphsSaveRequestV1,
) -> Option<NanoCloudGraphsSaveOutcomeV1> {
    let wire: SaveWire = parse(body).ok()?;
    match (wire.kind.as_str(), wire.code.as_deref()) {
        ("saved", _) => {
            let saved = wire.snapshot?;
            contract_one(saved.contract_version).ok()?;
            let revision = positive(saved.revision).ok()?;
            if saved.id != request.draft_id
                || Some(revision) != request.expected_revision.unwrap_or(0).checked_add(1)
            {
                return None;
            }
            Some(NanoCloudGraphsSaveOutcomeV1::Saved {
                snapshot: NanoCloudGraphDraftSnapshotV1 {
                    contract_version: GraphContractV1,
                    id: saved.id,
                    revision,
                    document: request.document.clone(),
                },
            })
        }
        ("conflict", _) => Some(NanoCloudGraphsSaveOutcomeV1::Conflict),
        ("rejected", Some("invalid_document")) => Some(NanoCloudGraphsSaveOutcomeV1::Rejected {
            reason: NanoCloudGraphSaveRejectionV1::InvalidDocument,
        }),
        _ => None,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubjectWire {
    kind: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    from_member_id: Option<String>,
    #[serde(default)]
    to_member_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RefusalWire {
    code: String,
    subject: SubjectWire,
    #[serde(default)]
    pipeline_id: Option<String>,
}

fn refusal(wire: RefusalWire) -> Result<NanoCloudGraphRefusalV1, ()> {
    let subject = wire.subject;
    let id = || subject.id.clone().filter(|id| !id.is_empty()).ok_or(());
    let edge = || {
        Ok::<_, ()>((
            subject
                .from_member_id
                .clone()
                .filter(|id| !id.is_empty())
                .ok_or(())?,
            subject
                .to_member_id
                .clone()
                .filter(|id| !id.is_empty())
                .ok_or(())?,
        ))
    };
    let subject = match subject.kind.as_str() {
        "profile" => NanoCloudGraphRefusalSubjectV1::Profile { id: id()? },
        "step" => NanoCloudGraphRefusalSubjectV1::Step { id: id()? },
        "team" => NanoCloudGraphRefusalSubjectV1::Team { id: id()? },
        "pipeline" => NanoCloudGraphRefusalSubjectV1::Pipeline { id: id()? },
        "sendEdge" => {
            let (from_member_id, to_member_id) = edge()?;
            NanoCloudGraphRefusalSubjectV1::SendEdge {
                from_member_id,
                to_member_id,
            }
        }
        "observeEdge" => {
            let (from_member_id, to_member_id) = edge()?;
            NanoCloudGraphRefusalSubjectV1::ObserveEdge {
                from_member_id,
                to_member_id,
            }
        }
        "" => return Err(()),
        other => NanoCloudGraphRefusalSubjectV1::Other {
            name: other.to_owned(),
            id: subject.id.clone(),
        },
    };
    Ok(NanoCloudGraphRefusalV1 {
        code: non_empty(wire.code)?,
        subject,
        pipeline_id: optional_graph_id(wire.pipeline_id)?,
    })
}

fn refusals(wire: Vec<RefusalWire>) -> Result<Vec<NanoCloudGraphRefusalV1>, ()> {
    wire.into_iter().map(refusal).collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreflightWire {
    contract_version: i64,
    kind: String,
    kernel_protocol: i64,
    #[serde(default)]
    refusals: Vec<RefusalWire>,
    #[serde(default)]
    code: Option<String>,
}

/// `HermesGraphPreflightResult`. An admission names no refusal and no code.
pub(crate) fn preflight(body: &[u8]) -> Result<NanoCloudGraphPreflightV1, ()> {
    let wire: PreflightWire = parse(body)?;
    contract_one(wire.contract_version)?;
    let kind = match wire.kind.as_str() {
        "admitted" => NanoCloudGraphPreflightKindV1::Admitted,
        "refused" => NanoCloudGraphPreflightKindV1::Refused,
        "unavailable" => NanoCloudGraphPreflightKindV1::Unavailable,
        "conflict" => NanoCloudGraphPreflightKindV1::Conflict,
        "rejected" => NanoCloudGraphPreflightKindV1::Rejected,
        _ => return Err(()),
    };
    let refusals = refusals(wire.refusals)?;
    let code = wire.code.map(non_empty).transpose()?;
    if kind == NanoCloudGraphPreflightKindV1::Admitted && (!refusals.is_empty() || code.is_some()) {
        return Err(());
    }
    Ok(NanoCloudGraphPreflightV1 {
        contract_version: GraphContractV1,
        kind,
        kernel_protocol: kernel(wire.kernel_protocol)?,
        refusals,
        code,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskWire {
    step_id: String,
    name: String,
    revision: i64,
    status: String,
    #[serde(default)]
    failure_code: Option<String>,
    #[serde(default)]
    result_available: bool,
    #[serde(default)]
    executor: Option<String>,
    #[serde(default)]
    child_run_id: Option<String>,
}

/// `HermesGraphRunUsage`, read apart from its run.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsageWire {
    kind: String,
    #[serde(default)]
    attempts: Option<u64>,
    #[serde(default)]
    unpriced: Option<u64>,
    #[serde(default)]
    confirmed_credits: Option<Box<RawValue>>,
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    without_tokens: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunWire {
    contract_version: i64,
    id: String,
    draft_id: String,
    draft_revision: i64,
    revision: i64,
    status: String,
    cancel_requested: bool,
    created_at_utc: String,
    paused: bool,
    tasks: Vec<TaskWire>,
    #[serde(default = "protocol_one")]
    kernel_protocol: i64,
    #[serde(default)]
    pause_code: Option<String>,
    #[serde(default)]
    parent_run_id: Option<String>,
    #[serde(default)]
    parent_step_id: Option<String>,
    /// Kept raw: a summary outside its rules must not cost the run.
    #[serde(default)]
    usage: Option<Box<RawValue>>,
}

/// A count of a summary: a safe whole number.
fn count(value: Option<u64>) -> Option<u64> {
    value.filter(|value| *value <= MAX_SAFE_INTEGER)
}

/// The run's summary, or `None` when there is none or it is outside its
/// rules (see the contract's "Run usage"): the whole summary is omitted,
/// never replaced by zeros or partly kept.
fn usage(raw: &RawValue) -> Option<NanoCloudGraphRunUsageV1> {
    let wire: UsageWire = serde_json::from_str(raw.get()).ok()?;
    let figures = [
        wire.attempts,
        wire.unpriced,
        wire.input_tokens,
        wire.output_tokens,
        wire.without_tokens,
    ];
    // A stated count outside the safe range cannot reach the WebView exactly.
    if figures
        .iter()
        .any(|value| value.is_some_and(|value| value > MAX_SAFE_INTEGER))
    {
        return None;
    }
    let kind = match wire.kind.as_str() {
        "recorded" => NanoCloudGraphUsageKindV1::Recorded,
        "partial" => NanoCloudGraphUsageKindV1::Partial,
        "unmetered" => NanoCloudGraphUsageKindV1::Unmetered,
        _ => return None,
    };
    if kind != NanoCloudGraphUsageKindV1::Recorded {
        // No figure without a record.
        let empty = figures.iter().all(Option::is_none) && wire.confirmed_credits.is_none();
        return empty.then_some(NanoCloudGraphRunUsageV1 {
            kind,
            attempts: None,
            unpriced: None,
            confirmed_credits: None,
            input_tokens: None,
            output_tokens: None,
            without_tokens: None,
        });
    }
    let attempts = count(wire.attempts)?;
    let unpriced = count(wire.unpriced)?;
    let without_tokens = count(wire.without_tokens)?;
    if unpriced > attempts || without_tokens > attempts {
        return None;
    }
    let confirmed_credits = match wire.confirmed_credits {
        None => None,
        // Credits exist only when every attempt is priced; then exactly or not at all.
        Some(raw) if attempts > 0 && unpriced == 0 => Some(NanoCloudCreditsV1::of(raw)?),
        Some(_) => return None,
    };
    Some(NanoCloudGraphRunUsageV1 {
        kind,
        attempts: Some(attempts),
        unpriced: Some(unpriced),
        confirmed_credits,
        input_tokens: wire.input_tokens,
        output_tokens: wire.output_tokens,
        without_tokens: Some(without_tokens),
    })
}

/// Which runs may carry a summary: only a read of one run, and of that run
/// only when it is top-level. Lists, children and receipts never do.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Summary {
    Keep,
    Drop,
}

fn run_of(wire: RunWire, summary: Summary) -> Result<NanoCloudGraphRunV1, ()> {
    contract_one(wire.contract_version)?;
    let tasks = wire
        .tasks
        .into_iter()
        .map(|task| {
            Ok(NanoCloudGraphTaskV1 {
                step_id: non_empty(task.step_id)?,
                name: task.name,
                revision: task_revision(task.revision)?,
                status: one_of(task.status, &TASK_STATUSES)?,
                failure_code: task.failure_code.map(non_empty).transpose()?,
                result_available: task.result_available,
                executor: task.executor.map(non_empty).transpose()?,
                child_run_id: optional_graph_id(task.child_run_id)?,
            })
        })
        .collect::<Result<Vec<_>, ()>>()?;
    unique(tasks.iter().map(|task| task.step_id.as_str()))?;
    let parent_run_id = optional_graph_id(wire.parent_run_id)?;
    let usage = match (&wire.usage, summary, &parent_run_id) {
        (Some(raw), Summary::Keep, None) => usage(raw),
        _ => None,
    };
    Ok(NanoCloudGraphRunV1 {
        contract_version: GraphContractV1,
        id: graph_id(wire.id)?,
        draft_id: graph_id(wire.draft_id)?,
        draft_revision: positive(wire.draft_revision)?,
        revision: positive(wire.revision)?,
        status: one_of(wire.status, &RUN_STATUSES)?,
        cancel_requested: wire.cancel_requested,
        created_at_utc: non_empty(wire.created_at_utc)?,
        paused: wire.paused,
        tasks,
        kernel_protocol: kernel(wire.kernel_protocol)?,
        pause_code: wire.pause_code.map(non_empty).transpose()?,
        parent_run_id,
        parent_step_id: wire.parent_step_id.map(non_empty).transpose()?,
        usage,
    })
}

/// `HermesGraphRunView` of `run_id`: the one answer that may carry `usage`.
pub(crate) fn run(body: &[u8], run_id: &str) -> Result<NanoCloudGraphRunV1, ()> {
    let run = run_of(parse(body)?, Summary::Keep)?;
    if run.id == run_id { Ok(run) } else { Err(()) }
}

/// `HermesGraphRunView[]` of `draft_id`: top-level runs, each id once, without summaries.
pub(crate) fn runs(body: &[u8], draft_id: &str) -> Result<Vec<NanoCloudGraphRunV1>, ()> {
    let wire: Vec<RunWire> = parse(body)?;
    let runs = wire
        .into_iter()
        .map(|wire| {
            run_of(wire, Summary::Drop).and_then(|run| {
                if run.draft_id == draft_id {
                    Ok(run)
                } else {
                    Err(())
                }
            })
        })
        .collect::<Result<Vec<_>, ()>>()?;
    unique(runs.iter().map(|run| run.id.as_str()))?;
    Ok(runs)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExecutionWire {
    kind: String,
    #[serde(default)]
    run: Option<RunWire>,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    refusals: Option<Vec<RefusalWire>>,
}

/// `HermesGraphExecutionResult` of a start; `None` when it establishes no
/// outcome of THIS request (including an accepted run of another identity).
/// A receipt carries no summary.
pub(crate) fn started(
    body: &[u8],
    request: &NanoCloudGraphsStartRequestV1,
) -> Option<NanoCloudGraphsStartOutcomeV1> {
    let wire: ExecutionWire = parse(body).ok()?;
    let code = wire.code.filter(|code| !code.is_empty());
    match wire.kind.as_str() {
        "accepted" => {
            let run = run_of(wire.run?, Summary::Drop).ok()?;
            (run.id == request.run_id
                && run.draft_id == request.draft_id
                && run.draft_revision == request.draft_revision
                && run.parent_run_id.is_none())
            .then(|| NanoCloudGraphsStartOutcomeV1::Accepted { run: Box::new(run) })
        }
        "rejected" => Some(NanoCloudGraphsStartOutcomeV1::Rejected {
            code: code?,
            refusals: refusals(wire.refusals.unwrap_or_default()).ok()?,
        }),
        "conflict" => Some(NanoCloudGraphsStartOutcomeV1::Conflict { code: code? }),
        _ => None,
    }
}

/// `HermesGraphExecutionResult` of a cancel of `run_id`; `None` when it
/// establishes no outcome. An accepted cancel is the run it was sent to,
/// with its cancel requested (the owner sets it before it answers); a
/// receipt carries no summary.
pub(crate) fn commanded(body: &[u8], run_id: &str) -> Option<NanoCloudGraphsCommandOutcomeV1> {
    let wire: ExecutionWire = parse(body).ok()?;
    let code = wire.code.filter(|code| !code.is_empty());
    match wire.kind.as_str() {
        "accepted" => {
            let run = run_of(wire.run?, Summary::Drop).ok()?;
            (run.id == run_id && run.cancel_requested)
                .then(|| NanoCloudGraphsCommandOutcomeV1::Accepted { run: Box::new(run) })
        }
        "rejected" => Some(NanoCloudGraphsCommandOutcomeV1::Rejected { code: code? }),
        "conflict" => Some(NanoCloudGraphsCommandOutcomeV1::Conflict { code: code? }),
        "notFound" => Some(NanoCloudGraphsCommandOutcomeV1::NotFound),
        _ => None,
    }
}

#[derive(Deserialize)]
struct OutputWire {
    name: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResultWire {
    contract_version: i64,
    run_id: String,
    step_id: String,
    task_revision: i64,
    kind: String,
    #[serde(default)]
    outputs: Vec<OutputWire>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    code: Option<String>,
}

/// `HermesGraphTaskResult` of exactly the requested task revision.
pub(crate) fn task_result(
    body: &[u8],
    request: &NanoCloudGraphsResultRequestV1,
) -> Result<NanoCloudGraphTaskResultV1, ()> {
    let wire: ResultWire = parse(body)?;
    contract_one(wire.contract_version)?;
    let revision = task_revision(wire.task_revision)?;
    if wire.run_id != request.run_id
        || wire.step_id != request.step_id
        || revision != request.task_revision
    {
        return Err(());
    }
    let code = wire.code.map(non_empty).transpose()?;
    let (kind, text, outputs, code) = match (wire.kind.as_str(), wire.text, code) {
        ("available", Some(text), None) => (
            NanoCloudGraphResultKindV1::Available,
            Some(text),
            wire.outputs,
            None,
        ),
        ("unavailable", None, Some(code)) if wire.outputs.is_empty() => (
            NanoCloudGraphResultKindV1::Unavailable,
            None,
            Vec::new(),
            Some(code),
        ),
        _ => return Err(()),
    };
    Ok(NanoCloudGraphTaskResultV1 {
        contract_version: GraphContractV1,
        run_id: wire.run_id,
        step_id: wire.step_id,
        task_revision: revision,
        kind,
        outputs: outputs
            .into_iter()
            .map(|output| NanoCloudGraphOutputV1 {
                name: output.name,
                text: output.text,
            })
            .collect(),
        text,
        code,
    })
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct ErrorBody {
    error: ErrorDetail,
}

#[derive(Deserialize)]
struct ErrorDetail {
    code: String,
}

/// The code of the desktop error envelope, if the body is one.
pub(crate) fn error_code(body: &[u8]) -> Option<String> {
    serde_json::from_slice::<ErrorBody>(body)
        .ok()
        .map(|body| body.error.code)
}

/// A refusal that ends the location, exactly as the conversations family's
/// fenced requests read it (`NanoCloud::fenced`): the profile the host named
/// is not the account's any more (`profile_changed`), the profile is gone
/// (`profile_unavailable`) or the membership is (`workspace_not_found`).
pub(crate) const fn ends_location(code: NanoCloudErrorCodeV1) -> bool {
    matches!(
        code,
        NanoCloudErrorCodeV1::StaleFence
            | NanoCloudErrorCodeV1::WorkspaceNotFound
            | NanoCloudErrorCodeV1::ProfileUnavailable
    )
}

/// The refusal of a read, exactly as nano-cloud-v1 reads the facade's codes
/// (`cloud::wire::refusal`): the family codes first, then the section 1 codes,
/// then the status. Codes are case-sensitive; an unknown code is read as if
/// there were none.
pub(crate) fn read_refusal(status: u16, code: Option<&str>) -> NanoCloudErrorCodeV1 {
    match code {
        Some("profile_unavailable") => NanoCloudErrorCodeV1::ProfileUnavailable,
        Some("profile_changed") => NanoCloudErrorCodeV1::StaleFence,
        Some(code) => NanoServerErrorCodeV1::ALL
            .into_iter()
            .find(|known| known.as_str() == code)
            .map_or_else(|| from_status(status), from_server),
        None => from_status(status),
    }
}

/// `NANO_CLOUD_GRAPHS_CERTAIN_REFUSALS_V1`: nano-cloud-v1's send refusals
/// without the conversation codes.
const CERTAIN_REFUSALS: [(u16, &str); 13] = [
    (400, "invalid_request"),
    (400, "profile_unavailable"),
    (402, "credits_exhausted"),
    (402, "subscription_expired"),
    (403, "scope_missing"),
    (403, "mode_not_in_plan"),
    (403, "feature_not_in_plan"),
    (403, "desktop_local_disabled"),
    (404, "workspace_not_found"),
    (409, "profile_changed"),
    (413, "payload_too_large"),
    (426, "client_too_old"),
    (429, "rate_limited"),
];

/// The certain refusal of an effect, or `None` when the answer leaves its
/// acceptance unknown.
pub(crate) fn certain_refusal(status: u16, code: Option<&str>) -> Option<NanoCloudErrorCodeV1> {
    let code = code?;
    CERTAIN_REFUSALS
        .contains(&(status, code))
        .then(|| read_refusal(status, Some(code)))
}

/// mirrors `NanoCloudErrorCodeV1::from_server` of `cloud::wire` (private there).
const fn from_server(code: NanoServerErrorCodeV1) -> NanoCloudErrorCodeV1 {
    use NanoCloudErrorCodeV1 as C;
    use NanoServerErrorCodeV1 as S;
    match code {
        S::InvalidRequest | S::PayloadTooLarge => C::Invalid,
        S::Unauthorized | S::TokenExpired => C::SignInRequired,
        S::ScopeMissing => C::ScopeMissing,
        S::DeviceRevoked => C::DeviceRevoked,
        S::CreditsExhausted | S::SubscriptionExpired => C::CreditsExhausted,
        S::ModeNotInPlan => C::ModeLocked,
        S::FeatureNotInPlan | S::DesktopLocalDisabled => C::FeatureUnavailable,
        S::WorkspaceNotFound => C::WorkspaceNotFound,
        S::ClientTooOld => C::ClientTooOld,
        S::RateLimited => C::RateLimited,
        S::UpstreamUnavailable | S::Internal => C::UpstreamUnavailable,
    }
}

/// mirrors `NanoCloudErrorCodeV1::from_status` of `cloud::wire` (private there).
const fn from_status(status: u16) -> NanoCloudErrorCodeV1 {
    use NanoCloudErrorCodeV1 as C;
    match status {
        401 => C::SignInRequired,
        402 => C::CreditsExhausted,
        403 => C::FeatureUnavailable,
        413 => C::Invalid,
        426 => C::ClientTooOld,
        429 => C::RateLimited,
        500..=599 => C::UpstreamUnavailable,
        _ => C::UnsupportedServer,
    }
}
