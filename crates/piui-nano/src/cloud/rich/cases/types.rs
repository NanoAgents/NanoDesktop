//! The HTTP reader projects known fields only. WebView requests are closed
//! shapes. No caller-supplied account, URL, file path or user id is accepted.
use super::super::super::business::{
    NanoCloudCaseCardV1, NanoCloudCaseFileV1, NanoCloudCaseSummaryV1, money,
};
use super::super::super::{NanoCloudErrorCodeV1, NanoCloudErrorV1, NanoCloudHostFenceV1, required};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum CaseError {
    Cloud(NanoCloudErrorV1),
    Case { code: CaseIssue },
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CaseIssue {
    CaseChanged,
    InvalidCase,
    FileChanged,
    FileUnavailable,
    FileTooLarge,
    Unconfirmed,
}

impl From<CaseIssue> for CaseError {
    fn from(code: CaseIssue) -> Self {
        Self::Case { code }
    }
}

impl From<NanoCloudErrorV1> for CaseError {
    fn from(value: NanoCloudErrorV1) -> Self {
        Self::Cloud(value)
    }
}

impl From<NanoCloudErrorCodeV1> for CaseError {
    fn from(value: NanoCloudErrorCodeV1) -> Self {
        Self::Cloud(value.into())
    }
}

#[derive(Serialize)]
pub struct CaseAnswer<T> {
    pub protocol: u8,
    pub fence: NanoCloudHostFenceV1,
    pub data: T,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseDesk {
    pub desk_version: u32,
    pub can_create: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_create_work: Option<bool>,
    pub can_use_department: bool,
    pub cases: Vec<NanoCloudCaseCardV1>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseEntry {
    pub version: u32,
    pub at_utc: String,
    pub revision: u32,
    pub action: String,
    pub note: Option<String>,
}

// IPC uses exact decimal strings, including nullable quantities.
#[derive(Serialize, Deserialize)]
#[serde(transparent)]
pub struct Decimal(#[serde(deserialize_with = "money")] pub String);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseRow {
    pub reference: String,
    pub date: String,
    pub service: String,
    pub quantity: Decimal,
    pub billed: Decimal,
    pub rate: Option<Decimal>,
    pub expected: Option<Decimal>,
    pub difference: Option<Decimal>,
    pub edition: Option<String>,
    pub clause: Option<String>,
    pub status: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseView {
    pub card: NanoCloudCaseCardV1,
    pub history: Vec<CaseEntry>,
    pub files: Vec<NanoCloudCaseFileV1>,
    pub summary: Option<NanoCloudCaseSummaryV1>,
    pub question: Option<String>,
    pub receipt_id: Option<String>,
    pub desk_version: u32,
    pub actions: Vec<String>,
    pub decision_id: Option<String>,
    pub until_utc: Option<String>,
    pub rows: Option<Vec<CaseRow>>,
    pub credits: Option<Decimal>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseChanges {
    pub case_id: String,
    pub after_version: u32,
    pub version: u32,
    pub revision: u32,
    pub desk_version: u32,
    pub reload: bool,
    pub entries: Vec<CaseEntry>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseFact {
    pub service: String,
    pub from: String,
    pub through: Option<String>,
    pub reference: Option<String>,
    pub edition: Option<String>,
    pub clause: Option<String>,
    pub quantity: Option<Decimal>,
    pub billed: Option<Decimal>,
    pub rate: Option<Decimal>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseSource {
    pub position: u32,
    pub fact: CaseFact,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseSources {
    pub case_id: String,
    pub version: u32,
    pub revision: u32,
    pub invoice: CaseSource,
    pub tariffs: Vec<CaseSource>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseReceipt {
    pub case_id: String,
    pub version: u32,
    pub state: String,
    pub request_id: String,
    pub receipt_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangesRequest {
    pub fence: NanoCloudHostFenceV1,
    pub id: String,
    pub after: u32,
    pub revision: u32,
    pub desk_version: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourcesRequest {
    pub fence: NanoCloudHostFenceV1,
    pub id: String,
    pub version: u32,
    pub position: u32,
}

/// The current employee's personal mark of one immutable report (family
/// `businessbookmark` 1). `position` counts rows of the full report from one.
/// `stamp` is this device's concurrency tag, never an access credential: it is
/// kept in memory only and returned unchanged in the next explicit save.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseBookmark {
    pub case_id: String,
    pub version: u32,
    pub revision: u32,
    #[serde(deserialize_with = "required")]
    pub position: Option<u32>,
    pub stamp: String,
}

/// Read the mark of the card on screen. No position, stamp or owner id.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BookmarkRequest {
    pub fence: NanoCloudHostFenceV1,
    pub id: String,
    pub version: u32,
    pub revision: u32,
}

/// One explicit save. The HTTP body carries exactly version, revision,
/// position and stamp; the case id is part of the route.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarkRequest {
    pub fence: NanoCloudHostFenceV1,
    pub id: String,
    pub version: u32,
    pub revision: u32,
    pub position: u32,
    pub stamp: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReceiptRequest {
    pub fence: NanoCloudHostFenceV1,
    pub request_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CaseScope {
    Case,
    Department,
    Restricted,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Table {
    Tariffs,
    Invoices,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Inputs {
    pub tariffs: String,
    pub invoices: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PickRequest {
    pub fence: NanoCloudHostFenceV1,
    pub table: Table,
}

#[derive(Serialize)]
pub struct Picked {
    pub handle: String,
    pub name: String,
    pub size: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReleaseRequest {
    pub fence: NanoCloudHostFenceV1,
    pub handle: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveRequest {
    pub fence: NanoCloudHostFenceV1,
    pub id: String,
    pub file_id: String,
    pub version: u32,
    pub sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PostRequest {
    pub fence: NanoCloudHostFenceV1,
    pub command: Command,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum Command {
    Create(Create),
    Comment(Comment),
    Stop(Existing),
    Retry(Existing),
    Approve(Decision),
    Reject(Decision),
    Replace(Replace),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Create {
    pub request_id: String,
    pub desk_version: u32,
    pub title: String,
    pub scope: CaseScope,
    pub inputs: Inputs,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Comment {
    pub request_id: String,
    pub desk_version: u32,
    pub id: String,
    pub version: u32,
    pub note: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Existing {
    pub request_id: String,
    pub desk_version: u32,
    pub id: String,
    pub version: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Decision {
    pub request_id: String,
    pub desk_version: u32,
    pub id: String,
    pub version: u32,
    pub decision_id: String,
    pub note: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Replace {
    pub request_id: String,
    pub desk_version: u32,
    pub id: String,
    pub version: u32,
    pub inputs: Inputs,
}
