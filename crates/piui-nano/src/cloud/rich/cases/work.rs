//! Regular company work cases without CSV tables (`businesswork@1`).
//!
//! Uses the same account custody, location epoch, main-window document scope
//! and request cancellation as `business@2`. Local file paths and bytes never
//! cross IPC; picked materials are bound to this family's opaque handles and
//! verified by stamp and SHA-256 before sending. Downloaded materials are
//! checked for `nosniff`, `sandbox`, safe `Content-Type`, exact size and
//! SHA-256 before replacing the dialog-granted target under custody locks.

use std::collections::HashSet;
use std::path::PathBuf;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use reqwest::header::CONTENT_TYPE;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use super::super::{Partial, RichAdmitted, RichReply, is_handle, json_post, transfer};
use super::{
    CaseAnswer, CaseError, CaseFact, CaseIssue, CaseReceipt, CaseRow, CaseScope, Code, Decimal,
    MAX_INLINE_BYTES, NanoCloud, NanoCloudHostFenceV1, Picked, Result, is_guid, supported,
    valid_digest, valid_id, valid_receipt,
};

#[derive(Clone)]
pub(crate) struct WorkMaterialGrant {
    name: String,
    path: PathBuf,
    stamp: transfer::Stamp,
    digest: [u8; 32],
}

impl WorkMaterialGrant {
    async fn read_base64(self) -> Result<(String, String)> {
        let bytes = transfer::read_range(self.path, self.stamp, 0, self.stamp.size)
            .await
            .map_err(|_| CaseIssue::FileChanged)?;
        let actual: [u8; 32] = Sha256::digest(&bytes).into();
        if actual != self.digest {
            return Err(CaseIssue::FileChanged.into());
        }
        Ok((self.name, BASE64.encode(&bytes)))
    }
}

/// Issued only after `businesswork@1` and `business@2` are admitted for the fence.
pub struct WorkPickTicket {
    scope: RichAdmitted,
}

/// Issued only after re-verifying the live feed, version, material id and SHA-256.
/// Neither the IPC caller nor the server controls the target directory.
pub struct WorkSaveTicket {
    scope: RichAdmitted,
    request: WorkSaveMaterialRequest,
    suggested_name: String,
    extension: Option<String>,
    expected_size: u64,
    expected_content_type: String,
}

impl WorkSaveTicket {
    #[must_use]
    pub fn suggestion(&self) -> &str {
        &self.suggested_name
    }

    #[must_use]
    pub fn extension(&self) -> Option<&str> {
        self.extension.as_deref()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkEntryKind {
    Message,
    Reference,
    Material,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkEntryOrigin {
    Manual,
    DepartmentDocument,
    DepartmentPublication,
    DepartmentSourceRow,
    DepartmentGuide,
    CaseMaterial,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkEntryStatus {
    Available,
    Unavailable,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkMaterial {
    pub id: String,
    pub revision: u32,
    pub is_own_author: bool,
    pub name: String,
    pub content_type: String,
    pub size_bytes: u64,
    pub sha256: String,
    pub at_utc: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkReport {
    pub rows: Vec<CaseRow>,
    pub billed: Decimal,
    pub verified_billed: Decimal,
    pub expected: Decimal,
    pub difference: Decimal,
    pub unresolved: u32,
    pub currency: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkReferenceView {
    pub origin_kind: WorkEntryOrigin,
    pub id: Option<String>,
    pub revision: Option<u32>,
    pub position: Option<u32>,
    pub status: WorkEntryStatus,
    pub title: Option<String>,
    pub text: Option<String>,
    pub format: Option<String>,
    pub from: Option<String>,
    pub through: Option<String>,
    pub source_hash: Option<String>,
    pub row: Option<CaseRow>,
    pub fact: Option<CaseFact>,
    pub report: Option<WorkReport>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkEntry {
    pub id: String,
    pub sequence: u32,
    pub case_version: u32,
    pub revision: u32,
    pub is_own_author: bool,
    pub entry_kind: WorkEntryKind,
    pub origin_kind: WorkEntryOrigin,
    pub access_scope: CaseScope,
    pub status: WorkEntryStatus,
    pub at_utc: String,
    pub body: Option<String>,
    pub reference: Option<WorkReferenceView>,
    pub material: Option<WorkMaterial>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkCaseFeed {
    pub case_id: String,
    pub desk_version: u32,
    pub version: u32,
    pub revision: u32,
    pub kind: String,
    pub scope: CaseScope,
    pub state: String,
    pub is_creator: bool,
    pub is_substitute: bool,
    pub until_utc: Option<String>,
    pub entries: Vec<WorkEntry>,
    pub materials: Vec<WorkMaterial>,
    pub actions: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkFeedRequest {
    pub fence: NanoCloudHostFenceV1,
    pub id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkPickRequest {
    pub fence: NanoCloudHostFenceV1,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkReleaseRequest {
    pub fence: NanoCloudHostFenceV1,
    pub handle: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkSaveMaterialRequest {
    pub fence: NanoCloudHostFenceV1,
    pub id: String,
    pub material_id: String,
    pub version: u32,
    pub sha256: String,
}

/// Strictly closed coordinate of an allowed department material.
#[derive(Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub enum WorkReferenceInput {
    #[serde(rename = "department_document")]
    DepartmentDocument {
        id: String,
        revision: u32,
        position: u32,
        #[serde(rename = "policyVersion")]
        policy_version: String,
    },
    #[serde(rename = "department_publication")]
    DepartmentPublication {
        id: String,
        #[serde(default)]
        position: Option<u32>,
    },
    #[serde(rename = "department_source_row")]
    DepartmentSourceRow {
        id: String,
        #[serde(rename = "policyVersion")]
        policy_version: String,
    },
    #[serde(rename = "department_guide")]
    DepartmentGuide { id: String, revision: u32 },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkCreateRequest {
    pub fence: NanoCloudHostFenceV1,
    pub request_id: String,
    pub desk_version: u32,
    pub title: String,
    pub scope: CaseScope,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub reference: Option<WorkReferenceInput>,
    #[serde(default)]
    pub material_handle: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkAppendRequest {
    pub fence: NanoCloudHostFenceV1,
    pub id: String,
    pub request_id: String,
    pub desk_version: u32,
    pub version: u32,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub reference: Option<WorkReferenceInput>,
    #[serde(default)]
    pub material_handle: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkReferenceWire<'a> {
    kind: &'static str,
    id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    policy_version: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkMaterialWire<'a> {
    name: &'a str,
    content_base64: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkCreateWire<'a> {
    request_id: &'a str,
    desk_version: u32,
    title: &'a str,
    scope: CaseScope,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reference: Option<WorkReferenceWire<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    material: Option<WorkMaterialWire<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkAppendWire<'a> {
    request_id: &'a str,
    desk_version: u32,
    version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reference: Option<WorkReferenceWire<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    material: Option<WorkMaterialWire<'a>>,
}

fn base64_encoded_len(size: u64) -> Option<u64> {
    size.checked_add(2)?.checked_div(3)?.checked_mul(4)
}

fn is_department_origin(origin: WorkEntryOrigin) -> bool {
    matches!(
        origin,
        WorkEntryOrigin::DepartmentDocument
            | WorkEntryOrigin::DepartmentPublication
            | WorkEntryOrigin::DepartmentSourceRow
            | WorkEntryOrigin::DepartmentGuide
    )
}

/// Mirrors `HermesFilesManagePolicy.GetNameProblem`: single filename component,
/// UTF-8 byte length <= 255, no separators, control chars or reserved prefixes.
fn is_safe_material_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 255 || name.trim() != name {
        return false;
    }
    if name == "."
        || name == ".."
        || name.contains(['/', '\\', ':', '\0'])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    lower != ".hermes" && !lower.starts_with(".nanoagent")
}

fn is_reserved_windows_stem(stem: &str) -> bool {
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn safe_extension(name: &str) -> Option<String> {
    let dot = name.rfind('.')?;
    if dot == 0 || dot + 1 >= name.len() {
        return None;
    }
    let ext = &name[dot + 1..];
    if (1..=16).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
        Some(ext.to_ascii_lowercase())
    } else {
        None
    }
}

fn is_forbidden_filename_char(c: char) -> bool {
    matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control()
}

fn sanitize_suggested_name(name: &str, ext: Option<&str>) -> String {
    let stem_raw = match ext {
        Some(extension) if name.len() > extension.len() + 1 => {
            &name[..name.len() - extension.len() - 1]
        }
        _ => name,
    };
    let mut stem: String = stem_raw
        .chars()
        .map(|c| {
            if is_forbidden_filename_char(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = stem.trim_matches([' ', '.']).to_owned();
    stem = if trimmed.is_empty() {
        "material".to_owned()
    } else {
        trimmed
    };
    let first_part = stem.split('.').next().unwrap_or("");
    if is_reserved_windows_stem(first_part) {
        stem = format!("file-{stem}");
    }
    match ext {
        Some(extension) => format!("{stem}.{extension}"),
        None => stem,
    }
}

fn expected_safe_download_mime(content_type: &str) -> &str {
    let base = content_type.split(';').next().unwrap_or("").trim();
    if base.eq_ignore_ascii_case("text/html")
        || base.eq_ignore_ascii_case("application/xhtml+xml")
        || base.eq_ignore_ascii_case("image/svg+xml")
    {
        "text/plain"
    } else {
        base
    }
}

fn valid_material(material: &WorkMaterial, max_revision: u32) -> bool {
    is_guid(&material.id)
        && material.revision > 0
        && material.revision <= max_revision
        && is_safe_material_name(&material.name)
        && !material.content_type.trim().is_empty()
        && !material.content_type.chars().any(char::is_control)
        && material.size_bytes > 0
        && material.size_bytes <= MAX_INLINE_BYTES as u64
        && valid_digest(&material.sha256)
        && !material.at_utc.is_empty()
}

fn valid_reference(
    reference: &WorkReferenceView,
    entry_origin: WorkEntryOrigin,
    status: WorkEntryStatus,
) -> bool {
    if reference.origin_kind != entry_origin
        || reference.status != status
        || !is_department_origin(reference.origin_kind)
    {
        return false;
    }
    match status {
        WorkEntryStatus::Unavailable => {
            reference.id.is_none()
                && reference.revision.is_none()
                && reference.position.is_none()
                && reference.title.is_none()
                && reference.text.is_none()
                && reference.format.is_none()
                && reference.from.is_none()
                && reference.through.is_none()
                && reference.source_hash.is_none()
                && reference.row.is_none()
                && reference.fact.is_none()
                && reference.report.is_none()
        }
        WorkEntryStatus::Available => {
            reference.id.as_deref().is_some_and(is_guid)
                && reference.revision.is_none_or(|rev| rev > 0)
                && reference.position.is_none_or(|pos| pos > 0)
                && reference.source_hash.as_deref().is_none_or(valid_digest)
        }
    }
}

fn reference_wire(input: &WorkReferenceInput) -> Result<WorkReferenceWire<'_>> {
    match input {
        WorkReferenceInput::DepartmentDocument {
            id,
            revision,
            position,
            policy_version,
        } => {
            valid_id(id)?;
            valid_id(policy_version)?;
            if *revision == 0 || *position == 0 {
                return Err(CaseIssue::InvalidCase.into());
            }
            Ok(WorkReferenceWire {
                kind: "department_document",
                id,
                revision: Some(*revision),
                position: Some(*position),
                policy_version: Some(policy_version),
            })
        }
        WorkReferenceInput::DepartmentPublication { id, position } => {
            valid_id(id)?;
            if position.is_some_and(|pos| pos == 0) {
                return Err(CaseIssue::InvalidCase.into());
            }
            Ok(WorkReferenceWire {
                kind: "department_publication",
                id,
                revision: None,
                position: *position,
                policy_version: None,
            })
        }
        WorkReferenceInput::DepartmentSourceRow { id, policy_version } => {
            valid_id(id)?;
            valid_id(policy_version)?;
            Ok(WorkReferenceWire {
                kind: "department_source_row",
                id,
                revision: None,
                position: None,
                policy_version: Some(policy_version),
            })
        }
        WorkReferenceInput::DepartmentGuide { id, revision } => {
            valid_id(id)?;
            if *revision == 0 {
                return Err(CaseIssue::InvalidCase.into());
            }
            Ok(WorkReferenceWire {
                kind: "department_guide",
                id,
                revision: Some(*revision),
                position: None,
                policy_version: None,
            })
        }
    }
}

#[derive(Clone, Copy)]
enum WorkReceiptExpect<'a> {
    Create,
    Append { case_id: &'a str, prev_version: u32 },
}

fn valid_work_receipt(
    receipt: &CaseReceipt,
    request_id: &str,
    expect: WorkReceiptExpect<'_>,
) -> bool {
    if !valid_receipt(receipt, request_id)
        || receipt.state != "open"
        || receipt.receipt_id.is_some()
    {
        return false;
    }
    match expect {
        WorkReceiptExpect::Create => receipt.version == 1,
        WorkReceiptExpect::Append {
            case_id,
            prev_version,
        } => receipt.case_id == case_id && receipt.version == prev_version.saturating_add(1),
    }
}

impl NanoCloud {
    /// Both `businesswork@1` and `business@2` must be declared under the same custody snapshot.
    fn work_scope(&self, fence: &NanoCloudHostFenceV1) -> Result<RichAdmitted> {
        let _declared = self.admit_family(fence, "businesswork", 1)?;
        self.case_scope(fence)
    }

    fn work_answer<T>(&self, scope: RichAdmitted, data: T) -> Result<CaseAnswer<T>> {
        if !self.rich_holds(&scope) {
            return Err(Code::StaleFence.into());
        }
        Ok(CaseAnswer {
            protocol: 1,
            fence: scope.admitted.fence,
            data,
        })
    }

    async fn current_work_feed(&self, scope: &RichAdmitted, id: &str) -> Result<WorkCaseFeed> {
        valid_id(id)?;
        let url = self.case_url(scope, &["business", "cases", id, "feed"]);
        let mut feed: WorkCaseFeed = self.read_case_json(scope, url).await?;
        let mut material_ids = HashSet::new();
        let mut entry_ids = HashSet::new();
        let mut last_sequence = 0_u32;
        supported(
            feed.case_id == id
                && feed.version > 0
                && feed.revision > 0
                && feed.kind == "work"
                && !feed.state.is_empty()
                && feed
                    .materials
                    .iter()
                    .all(|m| valid_material(m, feed.revision) && material_ids.insert(&m.id))
                && feed.entries.iter().all(|entry| {
                    let seq_ok = entry.sequence > last_sequence;
                    last_sequence = entry.sequence;
                    let kind_ok = match entry.entry_kind {
                        WorkEntryKind::Message => {
                            entry.origin_kind == WorkEntryOrigin::Manual
                                && entry.status == WorkEntryStatus::Available
                                && entry
                                    .body
                                    .as_deref()
                                    .is_some_and(|text| !text.trim().is_empty())
                                && entry.reference.is_none()
                                && entry.material.is_none()
                        }
                        WorkEntryKind::Reference => {
                            entry.material.is_none()
                                && entry.reference.as_ref().is_some_and(|r| {
                                    valid_reference(r, entry.origin_kind, entry.status)
                                })
                        }
                        WorkEntryKind::Material => {
                            entry.origin_kind == WorkEntryOrigin::CaseMaterial
                                && entry.reference.is_none()
                                && match entry.status {
                                    WorkEntryStatus::Available => {
                                        entry.material.as_ref().is_some_and(|m| {
                                            valid_material(m, feed.revision)
                                                && material_ids.contains(&m.id)
                                        })
                                    }
                                    WorkEntryStatus::Unavailable => entry.material.is_none(),
                                }
                        }
                    };
                    seq_ok
                        && is_guid(&entry.id)
                        && entry_ids.insert(&entry.id)
                        && entry.case_version > 0
                        && entry.case_version <= feed.version
                        && entry.revision > 0
                        && entry.revision <= feed.revision
                        && !entry.at_utc.is_empty()
                        && kind_ok
                }),
        )?;
        // Only the server-authoritative Desktop subset of work actions is kept.
        if feed.state == "open" {
            feed.actions
                .retain(|action| matches!(action.as_str(), "append" | "comment"));
            feed.actions.sort();
            feed.actions.dedup();
        } else {
            feed.actions.clear();
        }
        Ok(feed)
    }

    /// Read the server-verified work feed of one regular company case.
    ///
    /// # Errors
    /// Missing family, stale custody, server refusal or malformed projection.
    pub async fn work_case_feed(
        &self,
        request: WorkFeedRequest,
    ) -> Result<CaseAnswer<WorkCaseFeed>> {
        let scope = self.work_scope(&request.fence)?;
        let feed = self.current_work_feed(&scope, &request.id).await?;
        self.work_answer(scope, feed)
    }

    async fn read_work_material(
        &self,
        scope: &RichAdmitted,
        handle: &str,
    ) -> Result<(String, String)> {
        if !is_handle(handle) {
            return Err(Code::Invalid.into());
        }
        let grant = {
            let inner = self.rich.lock();
            if !inner.registry.in_scope(&scope.scope) {
                return Err(Code::StaleFence.into());
            }
            inner
                .registry
                .work_material(handle)
                .cloned()
                .ok_or(CaseIssue::FileChanged)?
        };
        if base64_encoded_len(grant.stamp.size).is_none_or(|len| len >= MAX_INLINE_BYTES as u64) {
            return Err(CaseIssue::FileTooLarge.into());
        }
        let encoded = grant.read_base64().await?;
        if !self.rich_holds(scope) {
            return Err(Code::StaleFence.into());
        }
        Ok(encoded)
    }

    async fn post_work_json(
        &self,
        scope: &RichAdmitted,
        url: Url,
        bytes: Vec<u8>,
        request_id: &str,
        expect: WorkReceiptExpect<'_>,
    ) -> Result<CaseReceipt> {
        if bytes.len() > MAX_INLINE_BYTES {
            return Err(CaseIssue::FileTooLarge.into());
        }
        let body = bytes.into();
        let reply = self
            .rich_request(scope, |http, token| json_post(http, &url, token, &body))
            .await
            .map_err(|error| match error.code {
                Code::SignInRequired | Code::DeviceRevoked | Code::StaleFence => {
                    CaseError::Cloud(error)
                }
                _ => CaseIssue::Unconfirmed.into(),
            })?;
        if let RichReply::Refused { status, body } = &reply {
            let parsed = serde_json::from_slice::<serde_json::Value>(body).ok();
            let code = parsed
                .as_ref()
                .and_then(|v| v.pointer("/error/code"))
                .and_then(serde_json::Value::as_str);
            if !matches!(
                (*status, code),
                (
                    400,
                    Some("invalid_case" | "invalid_request" | "profile_unavailable")
                ) | (
                    403,
                    Some("scope_missing" | "feature_not_in_plan" | "desktop_local_disabled")
                ) | (404, Some("case_not_found" | "workspace_not_found"))
                    | (
                        409,
                        Some("case_changed" | "case_conflict" | "profile_changed")
                    )
                    | (413, Some("payload_too_large"))
                    | (426, Some("client_too_old"))
                    | (429, Some("rate_limited"))
            ) {
                return Err(CaseIssue::Unconfirmed.into());
            }
        }
        let response = self.case_response(scope, reply)?;
        let receipt: CaseReceipt = self
            .case_body(scope, response)
            .await
            .map_err(|_| CaseError::from(CaseIssue::Unconfirmed))?;
        if !valid_work_receipt(&receipt, request_id, expect) {
            return Err(CaseIssue::Unconfirmed.into());
        }
        Ok(receipt)
    }

    /// Create a regular work case without CSV tables or team requirement.
    ///
    /// # Errors
    /// Missing family, invalid or changed inputs, stale custody, typed refusal
    /// or `unconfirmed` when acceptance could not be established.
    pub async fn create_work_case(
        &self,
        request: WorkCreateRequest,
    ) -> Result<CaseAnswer<CaseReceipt>> {
        let scope = self.work_scope(&request.fence)?;
        valid_id(&request.request_id)?;
        let title = request.title.trim();
        if title.is_empty() || title.chars().any(char::is_control) {
            return Err(CaseIssue::InvalidCase.into());
        }
        if request.reference.is_some() && request.material_handle.is_some() {
            return Err(CaseIssue::InvalidCase.into());
        }
        if request.reference.is_some() && request.scope == CaseScope::Case {
            return Err(CaseIssue::InvalidCase.into());
        }
        let message = request
            .message
            .as_deref()
            .filter(|text| !text.trim().is_empty());
        if message.is_none() && request.reference.is_none() && request.material_handle.is_none() {
            return Err(CaseIssue::InvalidCase.into());
        }
        let reference = match &request.reference {
            Some(input) => Some(reference_wire(input)?),
            None => None,
        };
        let encoded_material = match request.material_handle.as_deref() {
            Some(handle) => Some(self.read_work_material(&scope, handle).await?),
            None => None,
        };
        let material = encoded_material
            .as_ref()
            .map(|(name, content_base64)| WorkMaterialWire {
                name,
                content_base64,
            });
        let wire = WorkCreateWire {
            request_id: &request.request_id,
            desk_version: request.desk_version,
            title,
            scope: request.scope,
            message,
            reference,
            material,
        };
        let bytes = serde_json::to_vec(&wire).map_err(|_| Code::Invalid)?;
        let url = self.case_url(&scope, &["business", "work-cases"]);
        let receipt = self
            .post_work_json(
                &scope,
                url,
                bytes,
                &request.request_id,
                WorkReceiptExpect::Create,
            )
            .await?;
        self.work_answer(scope, receipt)
    }

    /// Append one entry (text, allowed department reference or organization file)
    /// to an existing open work case.
    ///
    /// # Errors
    /// Missing family, invalid or changed inputs, stale custody, typed refusal
    /// or `unconfirmed` when acceptance could not be established.
    pub async fn append_work_entry(
        &self,
        request: WorkAppendRequest,
    ) -> Result<CaseAnswer<CaseReceipt>> {
        let scope = self.work_scope(&request.fence)?;
        valid_id(&request.id)?;
        valid_id(&request.request_id)?;
        if request.version == 0 {
            return Err(Code::Invalid.into());
        }
        if request.reference.is_some() && request.material_handle.is_some() {
            return Err(CaseIssue::InvalidCase.into());
        }
        let message = request
            .message
            .as_deref()
            .filter(|text| !text.trim().is_empty());
        if message.is_none() && request.reference.is_none() && request.material_handle.is_none() {
            return Err(CaseIssue::InvalidCase.into());
        }
        let reference = match &request.reference {
            Some(input) => Some(reference_wire(input)?),
            None => None,
        };
        let encoded_material = match request.material_handle.as_deref() {
            Some(handle) => Some(self.read_work_material(&scope, handle).await?),
            None => None,
        };
        let material = encoded_material
            .as_ref()
            .map(|(name, content_base64)| WorkMaterialWire {
                name,
                content_base64,
            });
        let wire = WorkAppendWire {
            request_id: &request.request_id,
            desk_version: request.desk_version,
            version: request.version,
            message,
            reference,
            material,
        };
        let bytes = serde_json::to_vec(&wire).map_err(|_| Code::Invalid)?;
        let url = self.case_url(&scope, &["business", "cases", &request.id, "entries"]);
        let receipt = self
            .post_work_json(
                &scope,
                url,
                bytes,
                &request.request_id,
                WorkReceiptExpect::Append {
                    case_id: &request.id,
                    prev_version: request.version,
                },
            )
            .await?;
        self.work_answer(scope, receipt)
    }

    /// Authorize a native file dialog for one work-case material.
    ///
    /// # Errors
    /// Missing `businesswork@1` family or stale custody.
    pub fn prepare_work_pick(&self, request: WorkPickRequest) -> Result<WorkPickTicket> {
        Ok(WorkPickTicket {
            scope: self.work_scope(&request.fence)?,
        })
    }

    /// Register one picked local file under an opaque work-material handle.
    ///
    /// # Errors
    /// Stale custody, unsafe filename, empty or oversized file, or read failure.
    pub async fn complete_work_pick(
        &self,
        ticket: WorkPickTicket,
        path: Option<PathBuf>,
    ) -> Result<CaseAnswer<Option<Picked>>> {
        let WorkPickTicket { scope } = ticket;
        let Some(path) = path else {
            return self.work_answer(scope, None);
        };
        if !self.rich_holds(&scope) {
            return Err(Code::StaleFence.into());
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::trim)
            .filter(|s| is_safe_material_name(s))
            .ok_or(CaseIssue::InvalidCase)?
            .to_owned();
        let stamp = transfer::probe(path.clone())
            .await
            .ok_or(CaseIssue::FileUnavailable)?;
        if stamp.size == 0 {
            return Err(CaseIssue::InvalidCase.into());
        }
        if base64_encoded_len(stamp.size).is_none_or(|len| len >= MAX_INLINE_BYTES as u64) {
            return Err(CaseIssue::FileTooLarge.into());
        }
        let digest = transfer::sha256(path.clone(), stamp)
            .await
            .map_err(|_| CaseIssue::FileUnavailable)?;
        let handle = {
            let mut inner = self.rich.lock();
            if !inner.registry.in_scope(&scope.scope) || !self.holds(&scope.admitted) {
                return Err(Code::StaleFence.into());
            }
            inner
                .registry
                .add_work_material(WorkMaterialGrant {
                    name: name.clone(),
                    path,
                    stamp,
                    digest,
                })
                .ok_or(CaseIssue::FileUnavailable)?
        };
        self.work_answer(
            scope,
            Some(Picked {
                handle,
                name,
                size: stamp.size,
            }),
        )
    }

    /// Release one picked work-material handle without making a request.
    ///
    /// # Errors
    /// Invalid handle, missing family or stale custody.
    pub fn release_work_pick(&self, request: WorkReleaseRequest) -> Result<CaseAnswer<()>> {
        let scope = self.work_scope(&request.fence)?;
        if !is_handle(&request.handle) {
            return Err(Code::Invalid.into());
        }
        let mut inner = self.rich.lock();
        if inner.registry.in_scope(&scope.scope) {
            inner.registry.remove_work_material(&request.handle);
        }
        drop(inner);
        self.work_answer(scope, ())
    }

    /// Re-verify live feed, version, material identity and SHA-256 before
    /// opening the OS save dialog.
    ///
    /// # Errors
    /// Missing family, stale custody, changed feed or missing material.
    pub async fn prepare_work_save(
        &self,
        request: WorkSaveMaterialRequest,
    ) -> Result<WorkSaveTicket> {
        let scope = self.work_scope(&request.fence)?;
        valid_id(&request.id)?;
        valid_id(&request.material_id)?;
        if request.version == 0 || !valid_digest(&request.sha256) {
            return Err(Code::Invalid.into());
        }
        let feed = self.current_work_feed(&scope, &request.id).await?;
        let material = feed
            .materials
            .iter()
            .find(|item| {
                item.id == request.material_id
                    && item.sha256.eq_ignore_ascii_case(&request.sha256)
                    && feed.version == request.version
            })
            .ok_or(CaseIssue::CaseChanged)?;
        let extension = safe_extension(&material.name);
        let suggested_name = sanitize_suggested_name(&material.name, extension.as_deref());
        let expected_size = material.size_bytes;
        let expected_content_type = material.content_type.clone();
        Ok(WorkSaveTicket {
            scope,
            request,
            suggested_name,
            extension,
            expected_size,
            expected_content_type,
        })
    }

    /// Download the verified material after the save dialog, checking safe
    /// download headers, exact size and SHA-256 before atomic commit.
    ///
    /// # Errors
    /// Changed version, mismatched headers/size/digest, file I/O failure or lost custody.
    pub async fn complete_work_save(
        &self,
        ticket: WorkSaveTicket,
        target: Option<PathBuf>,
    ) -> Result<CaseAnswer<bool>> {
        let WorkSaveTicket {
            scope,
            request,
            extension,
            expected_size,
            expected_content_type,
            ..
        } = ticket;
        let Some(target) = target else {
            return self.work_answer(scope, false);
        };
        if extension.as_deref().is_some_and(|ext| {
            !target
                .extension()
                .is_some_and(|actual| actual.eq_ignore_ascii_case(ext))
        }) {
            return Err(CaseIssue::FileUnavailable.into());
        }
        let mut url = self.case_url(
            &scope,
            &[
                "business",
                "cases",
                &request.id,
                "materials",
                &request.material_id,
            ],
        );
        url.query_pairs_mut()
            .append_pair("version", &request.version.to_string());
        let reply = self
            .rich_request(&scope, |http, token| {
                http.get(url.clone()).bearer_auth(token)
            })
            .await?;
        let mut response = self.case_response(&scope, reply)?;
        let expected_mime = expected_safe_download_mime(&expected_content_type);
        let header_mime_ok = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .and_then(|mime| mime.split(';').next())
            .is_some_and(|mime| mime.trim().eq_ignore_ascii_case(expected_mime));
        let nosniff_ok = response
            .headers()
            .get("x-content-type-options")
            .and_then(|h| h.to_str().ok())
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("nosniff"));
        let sandbox_ok = response
            .headers()
            .get("content-security-policy")
            .and_then(|h| h.to_str().ok())
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("sandbox"));
        if response.status().as_u16() != 200 || !header_mime_ok || !nosniff_ok || !sandbox_ok {
            return Err(Code::UnsupportedServer.into());
        }
        let mut binding = self.rich_binding(&scope);
        let mut partial = Partial::create(target)
            .await
            .map_err(|_| CaseIssue::FileUnavailable)?;
        let mut digest = Sha256::new();
        loop {
            let next = tokio::select! {
                biased;
                () = binding.ended() => return Err(Code::StaleFence.into()),
                chunk = response.chunk() => chunk.map_err(|_| Code::Offline)?,
            };
            let Some(chunk) = next else {
                break;
            };
            let next_len = partial.written().saturating_add(chunk.len() as u64);
            if next_len > MAX_INLINE_BYTES as u64 || next_len > expected_size {
                return Err(CaseIssue::FileChanged.into());
            }
            digest.update(&chunk);
            partial
                .write(chunk)
                .await
                .map_err(|_| CaseIssue::FileUnavailable)?;
        }
        if partial.written() == 0
            || partial.written() != expected_size
            || !format!("{:x}", digest.finalize()).eq_ignore_ascii_case(&request.sha256)
        {
            return Err(CaseIssue::FileChanged.into());
        }
        partial
            .commit_while(self.held(&scope))
            .await
            .map_err(|_| CaseIssue::FileUnavailable)?
            .ok_or(Code::StaleFence)?;
        self.work_answer(scope, true)
    }
}
