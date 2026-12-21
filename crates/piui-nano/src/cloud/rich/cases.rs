//! Desk and case journal of business/2. Uses the existing account, document
//! epoch, file registry and request cancellation of the rich transport.
//! A lost command response is checked by request id, never posted again.
mod files;
mod knowledge;
mod post;
mod types;
mod work;

pub(crate) use files::CsvGrant;
pub use files::{PickTicket, SaveTicket};
pub use knowledge::{
    SourceAccess, SourceBundle, SourceConflict, SourceDiscrepancy, SourceKind, SourceOpenRequest,
    SourceQuestionRequest, SourceRef, SourceScope, SourceVerifyRequest, VerifiedSource,
};
pub use types::*;
pub(crate) use work::WorkMaterialGrant;
pub use work::{
    WorkAppendRequest, WorkCaseFeed, WorkCreateRequest, WorkEntry, WorkEntryKind, WorkEntryOrigin,
    WorkEntryStatus, WorkFeedRequest, WorkMaterial, WorkPickRequest, WorkPickTicket,
    WorkReferenceInput, WorkReferenceView, WorkReleaseRequest, WorkReport, WorkSaveMaterialRequest,
    WorkSaveTicket,
};

use serde::de::DeserializeOwned;
use serde_json::Value;
use std::collections::HashSet;
use url::Url;

use super::super::{
    NanoCloudErrorCodeV1 as Code, NanoCloudFencedRequestV1, NanoCloudHostFenceV1,
    business::{NanoCloudCaseKindV1, NanoCloudCaseRequestV1, is_guid, normalize_card},
    wire::{self, Operation, Refusal},
};
use super::{NanoCloud, RichAdmitted, RichReply, json_get, json_post};
use crate::net::read_capped;

// Shared service limit, HermesChatAttachmentPolicy.MaxInlineBytes.
// A case report can exceed the normal account metadata size.
const MAX_INLINE_BYTES: usize = 100 * 1024 * 1024;
type Result<T> = std::result::Result<T, CaseError>;

fn valid_id(id: &str) -> Result<()> {
    if is_guid(id) {
        Ok(())
    } else {
        Err(Code::Invalid.into())
    }
}

fn supported(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(Code::UnsupportedServer.into())
    }
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A mark answer belongs to exactly the card on screen and carries a
/// non-empty stamp. The WebView also checks the position against the rows.
pub(crate) fn valid_bookmark(
    bookmark: &CaseBookmark,
    id: &str,
    version: u32,
    revision: u32,
    saved: Option<u32>,
) -> bool {
    bookmark.case_id == id
        && bookmark.version == version
        && bookmark.revision == revision
        && is_guid(&bookmark.stamp)
        && bookmark.position.is_none_or(|position| position > 0)
        && saved.is_none_or(|position| bookmark.position == Some(position))
}

/// The save body: exactly the four members the server accepts.
#[derive(serde::Serialize)]
struct MarkWire<'a> {
    version: u32,
    revision: u32,
    position: u32,
    stamp: &'a str,
}

fn valid_receipt(receipt: &CaseReceipt, request_id: &str) -> bool {
    receipt.request_id == request_id
        && is_guid(&receipt.case_id)
        && receipt.version > 0
        && receipt.receipt_id.as_deref().is_none_or(is_guid)
        && !receipt.state.is_empty()
}

impl NanoCloud {
    fn case_scope(&self, fence: &NanoCloudHostFenceV1) -> Result<RichAdmitted> {
        Ok(self.admit_document(fence, "business", 2)?)
    }

    fn case_answer<T>(&self, scope: RichAdmitted, data: T) -> Result<CaseAnswer<T>> {
        if !self.rich_holds(&scope) {
            return Err(Code::StaleFence.into());
        }
        Ok(CaseAnswer {
            protocol: 2,
            fence: scope.admitted.fence,
            data,
        })
    }

    fn case_url(&self, scope: &RichAdmitted, route: &[&str]) -> Url {
        self.url(&scope.admitted.custody.workspace, route)
    }

    fn case_response(&self, scope: &RichAdmitted, reply: RichReply) -> Result<reqwest::Response> {
        if !self.rich_holds(scope) {
            return Err(Code::StaleFence.into());
        }
        let (status, body) = match reply {
            RichReply::Ok(response) => return Ok(response),
            RichReply::Refused { status, body } => (status, body),
        };
        let parsed = serde_json::from_slice::<Value>(&body).ok();
        let code = parsed
            .as_ref()
            .and_then(|v| v.pointer("/error/code"))
            .and_then(Value::as_str);
        match (status, code) {
            (400, Some("invalid_case")) => return Err(CaseIssue::InvalidCase.into()),
            (409, Some("case_changed" | "case_conflict")) => {
                return Err(CaseIssue::CaseChanged.into());
            }
            (413, Some("payload_too_large")) => return Err(CaseIssue::FileTooLarge.into()),
            _ => {}
        }
        let Refusal::Error(code) = wire::refusal(Operation::Business, status, &body) else {
            return Err(Code::UnsupportedServer.into());
        };
        if matches!(
            code,
            Code::StaleFence | Code::WorkspaceNotFound | Code::ProfileUnavailable
        ) {
            self.shared.end_location(scope.admitted.epoch);
        }
        Err(code.into())
    }

    async fn case_body<T: DeserializeOwned>(
        &self,
        scope: &RichAdmitted,
        mut response: reqwest::Response,
    ) -> Result<T> {
        let mut binding = self.rich_binding(scope);
        let bytes = tokio::select! {
            biased;
            () = binding.ended() => return Err(Code::StaleFence.into()),
            body = read_capped(&mut response, MAX_INLINE_BYTES) => body.map_err(Code::from_account)?,
        };
        let value = serde_json::from_slice(&bytes).map_err(|_| Code::UnsupportedServer)?;
        if !self.rich_holds(scope) {
            return Err(Code::StaleFence.into());
        }
        Ok(value)
    }

    async fn read_case_json<T: DeserializeOwned>(
        &self,
        scope: &RichAdmitted,
        url: Url,
    ) -> Result<T> {
        let reply = self
            .rich_request(scope, |http, token| json_get(http, &url, token))
            .await?;
        self.case_body(scope, self.case_response(scope, reply)?)
            .await
    }

    /// Current readable cards and creation permissions, without a staff directory.
    ///
    /// # Errors
    /// Inactive family or owner, server refusal or malformed projection.
    pub async fn case_desk(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> Result<CaseAnswer<CaseDesk>> {
        let scope = self.case_scope(&request.fence)?;
        let url = self.case_url(&scope, &["business", "desk"]);
        let mut desk: CaseDesk = self.read_case_json(&scope, url).await?;
        let mut ids = HashSet::new();
        supported(desk.cases.iter().all(|card| {
            is_guid(&card.id) && card.version > 0 && card.revision > 0 && ids.insert(&card.id)
        }))?;
        for card in &mut desk.cases {
            normalize_card(card);
        }
        self.case_answer(scope, desk)
    }

    async fn current_case(&self, scope: &RichAdmitted, id: &str) -> Result<CaseView> {
        valid_id(id)?;
        let url = self.case_url(scope, &["business", "cases", id, "view"]);
        let mut view: CaseView = self.read_case_json(scope, url).await?;
        let mut files = HashSet::new();
        supported(
            view.card.id == id
                && view.card.version > 0
                && view.card.revision > 0
                && view.receipt_id.as_deref().is_none_or(is_guid)
                && view.decision_id.as_deref().is_none_or(is_guid)
                && view.history.len() == view.card.version as usize
                && view.history.iter().enumerate().all(|(index, e)| {
                    e.version as usize == index + 1
                        && e.revision > 0
                        && e.revision <= view.card.revision
                })
                && view.files.iter().all(|file| {
                    is_guid(&file.id)
                        && files.insert(&file.id)
                        && valid_digest(&file.sha256)
                        && file.revision > 0
                        && file.revision <= view.card.revision
                }),
        )?;
        normalize_card(&mut view.card);
        // The server remains authoritative. An unknown action, an incomplete
        // decision, or a CSV action on a work case cannot manufacture a button.
        let is_work = view.card.kind == Some(NanoCloudCaseKindV1::Work);
        view.actions.retain(|action| match action.as_str() {
            "comment" => true,
            "replace" => !is_work,
            "stop" => !is_work && matches!(view.card.state.as_str(), "queued" | "running"),
            "retry" => !is_work && matches!(view.card.state.as_str(), "failed" | "stopped"),
            "approve" | "reject" => {
                !is_work
                    && view.card.can_decide
                    && view.card.state == "review"
                    && view.decision_id.is_some()
                    && view.question.as_ref().is_some_and(|q| !q.trim().is_empty())
                    && view.summary.is_some()
                    && view.rows.as_ref().is_some_and(|rows| !rows.is_empty())
            }
            _ => false,
        });
        view.actions.sort();
        view.actions.dedup();
        Ok(view)
    }

    /// The current case and permitted actions.
    ///
    /// # Errors
    /// As for the desk, plus a withdrawn or changed case.
    pub async fn case_view(&self, request: NanoCloudCaseRequestV1) -> Result<CaseAnswer<CaseView>> {
        let scope = self.case_scope(&request.fence)?;
        let view = self.current_case(&scope, &request.id).await?;
        self.case_answer(scope, view)
    }

    /// Only a continuous sequence of comments can extend a displayed snapshot.
    ///
    /// # Errors
    /// Authorization or transport failure, mismatched cursor or missing events.
    pub async fn case_changes(&self, request: ChangesRequest) -> Result<CaseAnswer<CaseChanges>> {
        let scope = self.case_scope(&request.fence)?;
        valid_id(&request.id)?;
        if request.after == 0 || request.revision == 0 {
            return Err(Code::Invalid.into());
        }
        let mut url = self.case_url(&scope, &["business", "cases", &request.id, "changes"]);
        url.query_pairs_mut()
            .append_pair("after", &request.after.to_string())
            .append_pair("revision", &request.revision.to_string())
            .append_pair("deskVersion", &request.desk_version.to_string());
        let changes: CaseChanges = self.read_case_json(&scope, url).await?;
        supported(
            changes.case_id == request.id
                && changes.after_version == request.after
                && if changes.reload {
                    changes.entries.is_empty()
                } else {
                    changes.version >= request.after
                        && changes.revision == request.revision
                        && changes.desk_version == request.desk_version
                        && changes.entries.len() == (changes.version - request.after) as usize
                        && changes.entries.iter().enumerate().all(|(i, entry)| {
                            entry.version as usize == request.after as usize + i + 1
                                && entry.action == "comment"
                                && entry.revision == request.revision
                        })
                },
        )?;
        self.case_answer(scope, changes)
    }

    /// Read only the authorized source facts of one original invoice position.
    ///
    /// # Errors
    /// As for the case view, plus a missing or invalid position.
    pub async fn case_sources(&self, request: SourcesRequest) -> Result<CaseAnswer<CaseSources>> {
        let scope = self.case_scope(&request.fence)?;
        valid_id(&request.id)?;
        if request.version == 0 || request.position == 0 {
            return Err(Code::Invalid.into());
        }
        let url = self.case_url(
            &scope,
            &[
                "business",
                "cases",
                &request.id,
                "sources",
                &request.version.to_string(),
                &request.position.to_string(),
            ],
        );
        let result: CaseSources = self.read_case_json(&scope, url).await?;
        let mut positions = HashSet::new();
        supported(
            result.case_id == request.id
                && result.version == request.version
                && result.revision > 0
                && result.invoice.position == request.position
                && result
                    .tariffs
                    .iter()
                    .all(|item| item.position > 0 && positions.insert(item.position)),
        )?;
        self.case_answer(scope, result)
    }

    /// Both mark commands need the declared pair before any request. The
    /// document scope, custody and cancellation stay those of business/2.
    fn bookmark_scope(&self, fence: &NanoCloudHostFenceV1) -> Result<RichAdmitted> {
        let _declared = self.admit_family(fence, "businessbookmark", 1)?;
        self.case_scope(fence)
    }

    /// Read the current employee's mark of the card on screen. A 409 means
    /// the card is stale; a 403/404 means the mark is not this person's to see.
    ///
    /// # Errors
    /// Missing family, ended owner, server refusal or a mismatched answer.
    pub async fn case_bookmark(
        &self,
        request: BookmarkRequest,
    ) -> Result<CaseAnswer<CaseBookmark>> {
        let scope = self.bookmark_scope(&request.fence)?;
        valid_id(&request.id)?;
        if request.version == 0 || request.revision == 0 {
            return Err(Code::Invalid.into());
        }
        let url = self.case_url(
            &scope,
            &[
                "business",
                "cases",
                &request.id,
                "bookmark",
                &request.version.to_string(),
                &request.revision.to_string(),
            ],
        );
        let bookmark: CaseBookmark = self.read_case_json(&scope, url).await?;
        supported(valid_bookmark(
            &bookmark,
            &request.id,
            request.version,
            request.revision,
            None,
        ))?;
        self.case_answer(scope, bookmark)
    }

    /// One explicit save under the stamp of this device's last read. The
    /// same stamp and position may be sent again: the server returns the
    /// same mark. Nothing here retries, schedules or replays a save.
    ///
    /// # Errors
    /// As for the read, plus a changed mark (`case-changed`) or a row that
    /// is not in the report (`invalid-case`).
    pub async fn mark_case(&self, request: MarkRequest) -> Result<CaseAnswer<CaseBookmark>> {
        let scope = self.bookmark_scope(&request.fence)?;
        valid_id(&request.id)?;
        valid_id(&request.stamp)?;
        if request.version == 0 || request.revision == 0 || request.position == 0 {
            return Err(Code::Invalid.into());
        }
        let url = self.case_url(&scope, &["business", "cases", &request.id, "bookmark"]);
        let bytes = serde_json::to_vec(&MarkWire {
            version: request.version,
            revision: request.revision,
            position: request.position,
            stamp: &request.stamp,
        })
        .map_err(|_| Code::Invalid)?;
        let bytes = bytes.into();
        let reply = self
            .rich_request(&scope, |http, token| json_post(http, &url, token, &bytes))
            .await?;
        let response = self.case_response(&scope, reply)?;
        let saved: CaseBookmark = self.case_body(&scope, response).await?;
        supported(valid_bookmark(
            &saved,
            &request.id,
            request.version,
            request.revision,
            Some(request.position),
        ))?;
        self.case_answer(scope, saved)
    }

    /// Recovery reads only the receipt. A 404 cannot establish non-execution.
    ///
    /// # Errors
    /// Missing, mismatched or inaccessible receipt, or an ended owner.
    pub async fn case_receipt(&self, request: ReceiptRequest) -> Result<CaseAnswer<CaseReceipt>> {
        let scope = self.case_scope(&request.fence)?;
        valid_id(&request.request_id)?;
        let url = self.case_url(&scope, &["business", "receipts", &request.request_id]);
        let receipt: CaseReceipt = self.read_case_json(&scope, url).await?;
        supported(valid_receipt(&receipt, &request.request_id))?;
        self.case_answer(scope, receipt)
    }
}
