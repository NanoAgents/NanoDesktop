//! The server wire of the rich family (`NanoDesktopCloudRichController`,
//! `contracts/nano-cloud-rich-v1.ts` "Server wire"): what the host reads from
//! each route, the records it hands to the WebView with known fields only,
//! and how it classifies a refusal. Nothing here makes a request.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::super::wire::{Operation, Refusal, refusal, send_refusal as cloud_send_refusal};
use super::super::{MAX_SAFE_INTEGER, NanoCloudErrorCodeV1, is_session_id};
use super::{NanoCloudRichCodeV1, NanoCloudRichErrorCodeV1};

// ---------------------------------------------------------------------------
// Policy (`GET .../cloud/chat/policy`)
// ---------------------------------------------------------------------------

/// `NanoCloudAttachmentPolicyV1`: `HermesChatAttachmentPolicy` as the server
/// states it. The host keeps no copy of these numbers; it reads them per
/// location.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudAttachmentPolicyV1 {
    pub max_count: u64,
    pub max_file_bytes: u64,
    pub max_total_bytes: u64,
    pub max_inline_bytes: u64,
    pub upload_chunk_bytes: u64,
    pub max_upload_chunk_bytes: u64,
    pub image_extensions: Vec<String>,
    pub documents: Vec<NanoCloudDocumentFormatV1>,
}

/// A document that uploads first, and the MIME type the server assigns it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudDocumentFormatV1 {
    pub extension: String,
    pub mime_type: String,
}

/// `NanoCloudRichPolicyV1['steer']`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudSteerPolicyV1 {
    pub max_text_length: u64,
}

/// `NanoCloudRichPolicyV1['search']`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudSearchPolicyV1 {
    pub min_query_length: u64,
    pub max_query_length: u64,
}

/// `NanoCloudRichPolicyV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudRichPolicyV1 {
    pub attachments: NanoCloudAttachmentPolicyV1,
    pub steer: NanoCloudSteerPolicyV1,
    pub search: NanoCloudSearchPolicyV1,
}

/// A file extension as the policy writes it: a dot and lower-case ASCII
/// letters or digits.
fn is_extension(value: &str) -> bool {
    value.strip_prefix('.').is_some_and(|rest| {
        !rest.is_empty()
            && rest
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    })
}

const fn positive(value: u64) -> bool {
    value >= 1 && value <= MAX_SAFE_INTEGER
}

impl NanoCloudRichPolicyV1 {
    /// The policy when it is one the host can follow: every number positive
    /// and exact in the WebView, chunks within the largest chunk, extensions
    /// lower-case with the dot and each in one list once, and a non-empty
    /// MIME type per document.
    fn checked(self) -> Option<Self> {
        let attachments = &self.attachments;
        let mut seen: Vec<&str> = Vec::new();
        let extensions = attachments
            .image_extensions
            .iter()
            .map(String::as_str)
            .chain(
                attachments
                    .documents
                    .iter()
                    .map(|document| document.extension.as_str()),
            );
        for extension in extensions {
            if !is_extension(extension) || seen.contains(&extension) {
                return None;
            }
            seen.push(extension);
        }
        (positive(attachments.max_count)
            && positive(attachments.max_file_bytes)
            && positive(attachments.max_total_bytes)
            && positive(attachments.max_inline_bytes)
            && positive(attachments.upload_chunk_bytes)
            && positive(attachments.max_upload_chunk_bytes)
            && attachments.upload_chunk_bytes <= attachments.max_upload_chunk_bytes
            && attachments
                .documents
                .iter()
                .all(|document| !document.mime_type.trim().is_empty())
            && positive(self.steer.max_text_length)
            && positive(self.search.min_query_length)
            && self.search.min_query_length <= self.search.max_query_length
            && self.search.max_query_length <= MAX_SAFE_INTEGER)
            .then_some(self)
    }

    /// How a picked file named `name` travels: a document of the policy
    /// uploads first with its MIME type; an image extension, or any other
    /// file, goes inside the turn and the server reads its type from its
    /// bytes (`HermesChatAttachmentForm.ResolveContentType`).
    pub(crate) fn route(&self, name: &str) -> (super::NanoCloudFileRouteV1, Option<String>) {
        let extension = extension_of(name);
        let attachments = &self.attachments;
        if let Some(extension) = extension.as_deref()
            && !attachments
                .image_extensions
                .iter()
                .any(|image| image == extension)
            && let Some(document) = attachments
                .documents
                .iter()
                .find(|document| document.extension == extension)
        {
            return (
                super::NanoCloudFileRouteV1::Upload,
                Some(document.mime_type.clone()),
            );
        }
        (super::NanoCloudFileRouteV1::Inline, None)
    }
}

/// `Path.GetExtension(name).ToLowerInvariant()` for the names the host sends:
/// the text from the last dot of the last path segment, lower-cased; `None`
/// without a dot or with nothing after it.
pub(crate) fn extension_of(name: &str) -> Option<String> {
    let file = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let dot = file.rfind('.')?;
    let extension = &file[dot..];
    (extension.len() > 1).then(|| extension.to_lowercase())
}

pub(crate) fn policy(value: Value) -> Option<NanoCloudRichPolicyV1> {
    serde_json::from_value::<NanoCloudRichPolicyV1>(value)
        .ok()?
        .checked()
}

// ---------------------------------------------------------------------------
// Search, branch, linked conversations
// ---------------------------------------------------------------------------

/// `NanoCloudSearchHitV1` (`HermesSessionSearchHit`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudSearchHitV1 {
    pub session_id: String,
    pub snippet: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchWire {
    hits: Vec<NanoCloudSearchHitV1>,
    indexing: bool,
}

/// The hits and `indexing` of `POST .../cloud/sessions/search`.
pub(crate) fn search(value: Value) -> Option<(Vec<NanoCloudSearchHitV1>, bool)> {
    let wire = serde_json::from_value::<SearchWire>(value).ok()?;
    wire.hits
        .iter()
        .all(|hit| is_session_id(&hit.session_id))
        .then_some((wire.hits, wire.indexing))
}

/// `NanoCloudBranchV1` (`HermesSessionBranchResponse`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudBranchV1 {
    pub session_id: String,
    pub parent_session_id: String,
    pub title: String,
    pub agent_id: u64,
    #[serde(default)]
    pub draft: Option<String>,
}

pub(crate) fn branch(value: Value) -> Option<NanoCloudBranchV1> {
    let branch = serde_json::from_value::<NanoCloudBranchV1>(value).ok()?;
    (is_session_id(&branch.session_id)
        && is_session_id(&branch.parent_session_id)
        && branch.agent_id <= MAX_SAFE_INTEGER)
        .then_some(branch)
}

/// `NanoCloudLinkedV1` (`HermesSubSessionView` without the derived
/// `isProposal`, `isLive` and `isBranch`). `sessionId` is empty while a
/// proposal has no conversation yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudLinkedV1 {
    pub id: u64,
    pub parent_session_id: String,
    pub session_id: String,
    pub title: String,
    /// Runtime-defined (open string).
    pub state: String,
    /// Open string.
    pub initiation: String,
    #[serde(default)]
    pub prompt: Option<String>,
    pub created_at_utc: String,
    #[serde(default)]
    pub finished_at_utc: Option<String>,
}

impl NanoCloudLinkedV1 {
    fn checked(self) -> Option<Self> {
        ((1..=i32::MAX as u64).contains(&self.id)
            && is_session_id(&self.parent_session_id)
            && (self.session_id.is_empty() || is_session_id(&self.session_id))
            && !self.state.trim().is_empty())
        .then_some(self)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkedListWire {
    items: Vec<NanoCloudLinkedV1>,
    active_session_ids: Vec<String>,
    wake_pending: bool,
}

/// The linked conversations of `GET .../cloud/sub-sessions`, the
/// conversations with a running turn and `wakePending`.
pub(crate) fn linked_list(value: Value) -> Option<(Vec<NanoCloudLinkedV1>, Vec<String>, bool)> {
    let wire = serde_json::from_value::<LinkedListWire>(value).ok()?;
    let items = wire
        .items
        .into_iter()
        .map(NanoCloudLinkedV1::checked)
        .collect::<Option<Vec<_>>>()?;
    wire.active_session_ids
        .iter()
        .all(|session| is_session_id(session))
        .then_some((items, wire.active_session_ids, wire.wake_pending))
}

/// The record a decision on a linked conversation answers.
pub(crate) fn linked(value: Value) -> Option<NanoCloudLinkedV1> {
    serde_json::from_value::<NanoCloudLinkedV1>(value)
        .ok()?
        .checked()
}

// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------

/// `HermesChatAttachmentPolicy.IsUploadSessionId`: 32 lower-case hex digits.
pub(crate) fn is_upload_session_id(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// `HermesChatAttachmentPolicy.IsUploadId`: an upload session id, `/` and a
/// file name of 1-255 characters without `/`, `\` or control characters,
/// other than `.` and `..`.
pub(crate) fn is_upload_id(value: &str) -> bool {
    let Some((session, name)) = value.split_once('/') else {
        return false;
    };
    is_upload_session_id(session)
        && (1..=255).contains(&name.encode_utf16().count())
        && name != "."
        && name != ".."
        && !name
            .chars()
            .any(|c| matches!(c, '/' | '\\') || ('\u{0}'..='\u{1f}').contains(&c) || c == '\u{7f}')
}

/// `HermesChatUploadSession` (`NanoCloudUploadSessionWireV1`). `name`,
/// `chunks` and `seconds` are the server's own bookkeeping.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadSessionWire {
    session_id: String,
    size: u64,
    offset: u64,
    chunk_bytes: u64,
    done: bool,
    #[serde(default)]
    upload_id: Option<String>,
}

/// Where the server's upload session of one file stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum UploadSession {
    /// The server holds `offset` bytes (fewer than the file) and takes
    /// chunks of up to `chunk` bytes.
    Open {
        session: String,
        offset: u64,
        chunk: u64,
    },
    /// The server holds the whole file; a turn names it by `upload_id`.
    Done { session: String, upload_id: String },
}

/// The upload session of a file of `size` bytes: an open session holds
/// fewer bytes than the file, a done one names its upload reference.
pub(crate) fn upload_session(value: Value, size: u64) -> Option<UploadSession> {
    let wire = serde_json::from_value::<UploadSessionWire>(value).ok()?;
    if !is_upload_session_id(&wire.session_id)
        || wire.size != size
        || wire.offset > wire.size
        || wire.chunk_bytes == 0
    {
        return None;
    }
    if wire.done {
        let upload_id = wire.upload_id.filter(|id| is_upload_id(id))?;
        return Some(UploadSession::Done {
            session: wire.session_id,
            upload_id,
        });
    }
    (wire.offset < wire.size).then_some(UploadSession::Open {
        session: wire.session_id,
        offset: wire.offset,
        chunk: wire.chunk_bytes,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadResultWire {
    upload_id: String,
    size: u64,
}

/// The upload reference of `POST .../cloud/chat/uploads` for a file of `size` bytes.
pub(crate) fn upload_result(value: Value, size: u64) -> Option<String> {
    let wire = serde_json::from_value::<UploadResultWire>(value).ok()?;
    (is_upload_id(&wire.upload_id) && wire.size == size).then_some(wire.upload_id)
}

// ---------------------------------------------------------------------------
// History attachments
// ---------------------------------------------------------------------------

/// What one history attachment says about its server file, at
/// `messages[message].attachments[attachment]` of the page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawFileRef {
    pub(crate) message: usize,
    pub(crate) attachment: usize,
    /// The route token of the server file, in the alphabet of
    /// `HermesRuntimeProxyService.EncodeRouteToken`.
    pub(crate) token: Option<String>,
    pub(crate) document_key: Option<String>,
    pub(crate) source: Option<String>,
    pub(crate) name: Option<String>,
}

/// A route token: unpadded base64url, the only form the server writes.
fn is_route_token(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// `%XX` decoding of one path segment; `None` for a broken escape or a
/// result that is not UTF-8.
fn percent_decode(segment: &str) -> Option<String> {
    let bytes = segment.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = segment.get(index + 1..index + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The token of a server file as the web chat reads it
/// (`HermesSubdomainController.ExtractGeneratedFileRouteToken`): `fileId`,
/// else the last `/files/{token}` segment of `url` without its query or
/// fragment. Only a route token is kept: the host puts it into its own fixed
/// route and never follows the URL.
fn file_token(file_id: Option<&str>, url: Option<&str>) -> Option<String> {
    if let Some(file_id) = file_id.map(str::trim).filter(|value| !value.is_empty()) {
        return is_route_token(file_id).then(|| file_id.to_owned());
    }
    let url = url.map(str::trim).filter(|value| !value.is_empty())?;
    let path = url.split(['?', '#']).next().unwrap_or(url);
    let lower = path.to_ascii_lowercase();
    let marker = lower.rfind("/files/")?;
    let segment = path[marker + "/files/".len()..].trim_matches('/');
    if segment.is_empty() || segment.contains('/') {
        return None;
    }
    percent_decode(segment).filter(|token| is_route_token(token))
}

/// A member as the server wrote it; absent, `null`, empty and blank are `None`.
fn text(value: &Value, name: &str) -> Option<String> {
    value
        .get(name)
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
        .map(str::to_owned)
}

/// The server files of a history page answer, read from the same document
/// as the page (`wire::history_page`), so the positions match.
pub(crate) fn file_refs(value: &Value) -> Vec<RawFileRef> {
    let mut refs = Vec::new();
    let Some(messages) = value.get("messages").and_then(Value::as_array) else {
        return refs;
    };
    for (message, record) in messages.iter().enumerate() {
        let Some(attachments) = record.get("attachments").and_then(Value::as_array) else {
            continue;
        };
        for (attachment, item) in attachments.iter().enumerate() {
            let file_id = item.get("fileId").and_then(Value::as_str);
            let url = item.get("url").and_then(Value::as_str);
            refs.push(RawFileRef {
                message,
                attachment,
                token: file_token(file_id, url),
                document_key: text(item, "documentKey"),
                source: text(item, "source"),
                name: text(item, "name"),
            });
        }
    }
    refs
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct ErrorBody {
    error: ErrorDetail,
    #[serde(default)]
    offset: Option<u64>,
}

#[derive(Deserialize)]
struct ErrorDetail {
    code: String,
}

fn error_code(body: &[u8]) -> Option<(String, Option<u64>)> {
    serde_json::from_slice::<ErrorBody>(body)
        .ok()
        .map(|body| (body.error.code, body.offset))
}

/// The family's own codes, each at its contract status
/// (`NanoDesktopCloudRichErrorCodes.Status`), and the host code it means.
/// `upload_offset`, `upload_busy` and `runtime_outdated` are read apart.
const RICH_CODES: [(u16, &str, NanoCloudRichCodeV1); 15] = [
    (
        409,
        "steer_not_accepted",
        NanoCloudRichCodeV1::SteerNotAccepted,
    ),
    (
        422,
        "session_rejected",
        NanoCloudRichCodeV1::SessionRejected,
    ),
    (
        400,
        "attachment_format",
        NanoCloudRichCodeV1::AttachmentFormat,
    ),
    (
        400,
        "attachment_count",
        NanoCloudRichCodeV1::AttachmentCount,
    ),
    (
        413,
        "attachment_too_large",
        NanoCloudRichCodeV1::AttachmentTooLarge,
    ),
    (404, "upload_not_found", NanoCloudRichCodeV1::UploadNotFound),
    (404, "upload_gone", NanoCloudRichCodeV1::UploadGone),
    (422, "storage_quota", NanoCloudRichCodeV1::StorageQuota),
    (409, "proposal_closed", NanoCloudRichCodeV1::ProposalClosed),
    (409, "linked_limit", NanoCloudRichCodeV1::LinkedLimit),
    (409, "linked_disabled", NanoCloudRichCodeV1::LinkedDisabled),
    (404, "linked_not_found", NanoCloudRichCodeV1::LinkedNotFound),
    (409, "linked_rejected", NanoCloudRichCodeV1::LinkedRejected),
    (404, "file_not_found", NanoCloudRichCodeV1::FileNotFound),
    (409, "turn_busy", NanoCloudRichCodeV1::TurnBusy),
];

/// The v1 codes that establish that the facade made no effect: typed answers
/// written before the operation, each at its contract status. `internal`
/// and `upstream_unavailable` are not among them (they can follow the
/// effect), and neither is anything outside the desktop envelope.
const DEFINITE_CLOUD_CODES: [(u16, &str); 17] = [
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
    (404, "session_not_found"),
    (404, "turn_not_found"),
    (409, "turn_not_running"),
    (409, "profile_changed"),
    (413, "payload_too_large"),
    (426, "client_too_old"),
    (429, "rate_limited"),
];

/// What a refused rich request means.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RichRefusal {
    /// A typed refusal: for an effect, one that establishes that nothing was done.
    Code(NanoCloudRichErrorCodeV1),
    /// `409 upload_offset` (`busy: false`) or `409 upload_busy` (`busy: true`)
    /// with the offset the server holds.
    Offset { busy: bool, offset: u64 },
    /// `503 runtime_outdated`: the runtime has no resumable uploads.
    RuntimeOutdated,
    /// For an effect: a refusal that does not establish that nothing was done.
    Ambiguous,
}

fn rich_code(status: u16, code: &str) -> Option<NanoCloudRichCodeV1> {
    RICH_CODES
        .iter()
        .find(|(known_status, known, _)| *known_status == status && *known == code)
        .map(|(_, _, host)| *host)
}

/// `409 profile_changed`: the profile named in `X-Nano-Cloud-Profile` is not
/// the account's any more.
pub(crate) fn is_profile_changed(status: u16, body: &[u8]) -> bool {
    error_code(body).is_some_and(|(code, _)| {
        matches!(
            (status, code.as_str()),
            (409, "profile_changed") | (404, "workspace_not_found") | (400, "profile_unavailable")
        )
    })
}

fn offset_refusal(status: u16, code: &str, offset: Option<u64>) -> Option<RichRefusal> {
    match (status, code, offset) {
        (409, "upload_offset", Some(offset)) if offset <= MAX_SAFE_INTEGER => {
            Some(RichRefusal::Offset {
                busy: false,
                offset,
            })
        }
        (409, "upload_busy", Some(offset)) if offset <= MAX_SAFE_INTEGER => {
            Some(RichRefusal::Offset { busy: true, offset })
        }
        (503, "runtime_outdated", _) => Some(RichRefusal::RuntimeOutdated),
        _ => None,
    }
}

/// A refused read: the family's codes, else as a v1 read.
pub(crate) fn read_refusal(status: u16, body: &[u8]) -> RichRefusal {
    if let Some((code, offset)) = error_code(body) {
        if let Some(refused) = offset_refusal(status, &code, offset) {
            return refused;
        }
        if let Some(host) = rich_code(status, &code) {
            return RichRefusal::Code(NanoCloudRichErrorCodeV1::Rich(host));
        }
    }
    match refusal(Operation::Conversations, status, body) {
        Refusal::Error(code) => RichRefusal::Code(NanoCloudRichErrorCodeV1::Cloud(code)),
        _ => RichRefusal::Code(NanoCloudRichErrorCodeV1::Cloud(
            NanoCloudErrorCodeV1::UnsupportedServer,
        )),
    }
}

/// A refused effect: only a typed code at its contract status establishes
/// that nothing was done; every other answer is [`RichRefusal::Ambiguous`].
pub(crate) fn effect_refusal(status: u16, body: &[u8]) -> RichRefusal {
    let Some((code, offset)) = error_code(body) else {
        return RichRefusal::Ambiguous;
    };
    if let Some(refused) = offset_refusal(status, &code, offset) {
        return refused;
    }
    if let Some(host) = rich_code(status, &code) {
        return RichRefusal::Code(NanoCloudRichErrorCodeV1::Rich(host));
    }
    if DEFINITE_CLOUD_CODES.contains(&(status, code.as_str())) {
        return match refusal(Operation::Stop, status, body) {
            Refusal::Error(code) => RichRefusal::Code(NanoCloudRichErrorCodeV1::Cloud(code)),
            _ => RichRefusal::Ambiguous,
        };
    }
    RichRefusal::Ambiguous
}

/// What a refused send with attachments answers: the v1 send outcomes, and
/// the family's attachment codes the facade answers before any turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SendRefusal {
    Answered(Option<String>),
    Busy,
    Ambiguous,
    Code(NanoCloudRichErrorCodeV1),
}

/// The attachment refusals of `chat/with-attachments`: written by
/// `HermesChatAttachmentForm` before the message reaches the turn hub.
const SEND_RICH_CODES: [&str; 4] = [
    "attachment_format",
    "attachment_count",
    "attachment_too_large",
    "upload_not_found",
];

pub(crate) fn send_refusal(status: u16, body: &[u8]) -> SendRefusal {
    if let Some((code, _)) = error_code(body)
        && SEND_RICH_CODES.contains(&code.as_str())
        && let Some(host) = rich_code(status, &code)
    {
        return SendRefusal::Code(NanoCloudRichErrorCodeV1::Rich(host));
    }
    match cloud_send_refusal(status, body) {
        Refusal::Answered(session_id) => SendRefusal::Answered(session_id),
        Refusal::Busy => SendRefusal::Busy,
        Refusal::Error(code) => SendRefusal::Code(NanoCloudRichErrorCodeV1::Cloud(code)),
        Refusal::Ambiguous | Refusal::TurnLost => SendRefusal::Ambiguous,
    }
}
