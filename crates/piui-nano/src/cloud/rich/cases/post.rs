//! One explicit command. There is no replay from the journal: recovery
//! checks a receipt with GET and never retains the note or the input tables.
use serde::Serialize;

use super::super::{RichReply, json_post};
use super::files::Tables;
use super::{
    CaseAnswer, CaseError, CaseIssue, CaseReceipt, CaseScope, Code, Command, MAX_INLINE_BYTES,
    NanoCloud, PostRequest, Result, RichAdmitted, valid_id, valid_receipt,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Body {
    request_id: String,
    desk_version: u32,
    #[serde(skip)]
    id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    decision_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scope: Option<CaseScope>,
    #[serde(skip_serializing_if = "Option::is_none")]
    inputs: Option<Tables>,
}

impl Body {
    fn existing(
        request_id: String,
        desk_version: u32,
        id: String,
        version: u32,
        action: &'static str,
    ) -> Result<Self> {
        valid_id(&id)?;
        valid_id(&request_id)?;
        if version == 0 {
            return Err(Code::Invalid.into());
        }
        Ok(Self {
            request_id,
            desk_version,
            id: Some(id),
            version: Some(version),
            action: Some(action),
            note: None,
            decision_id: None,
            title: None,
            scope: None,
            inputs: None,
        })
    }
}

impl NanoCloud {
    async fn case_command(&self, scope: &RichAdmitted, command: Command) -> Result<Body> {
        let approve = matches!(&command, Command::Approve(_));
        let retry = matches!(&command, Command::Retry(_));
        match command {
            Command::Create(c) => {
                valid_id(&c.request_id)?;
                if c.title.trim().is_empty() {
                    return Err(Code::Invalid.into());
                }
                Ok(Body {
                    request_id: c.request_id,
                    desk_version: c.desk_version,
                    title: Some(c.title),
                    scope: Some(c.scope),
                    inputs: Some(self.case_inputs(scope, c.inputs).await?),
                    id: None,
                    version: None,
                    action: None,
                    decision_id: None,
                    note: None,
                })
            }
            Command::Comment(c) => {
                if c.note.trim().is_empty() {
                    return Err(Code::Invalid.into());
                }
                let mut body =
                    Body::existing(c.request_id, c.desk_version, c.id, c.version, "comment")?;
                body.note = Some(c.note);
                Ok(body)
            }
            Command::Approve(c) | Command::Reject(c) => {
                valid_id(&c.decision_id)?;
                let mut body = Body::existing(
                    c.request_id,
                    c.desk_version,
                    c.id,
                    c.version,
                    if approve { "approve" } else { "reject" },
                )?;
                body.decision_id = Some(c.decision_id);
                body.note = c.note;
                Ok(body)
            }
            Command::Stop(c) | Command::Retry(c) => Body::existing(
                c.request_id,
                c.desk_version,
                c.id,
                c.version,
                if retry { "retry" } else { "stop" },
            ),
            Command::Replace(c) => {
                let mut body =
                    Body::existing(c.request_id, c.desk_version, c.id, c.version, "replace")?;
                body.inputs = Some(self.case_inputs(scope, c.inputs).await?);
                Ok(body)
            }
        }
    }

    /// Post a single versioned case request under its original request id.
    ///
    /// # Errors
    /// Invalid or changed inputs, stale custody, a typed refusal, or an
    /// unconfirmed effect to reconcile using the receipt endpoint.
    pub async fn post_case(&self, request: PostRequest) -> Result<CaseAnswer<CaseReceipt>> {
        let scope = self.case_scope(&request.fence)?;
        let command = self.case_command(&scope, request.command).await?;
        let url = match &command.id {
            Some(id) => self.case_url(&scope, &["business", "cases", id, "actions"]),
            None => self.case_url(&scope, &["business", "cases"]),
        };
        let bytes = serde_json::to_vec(&command).map_err(|_| Code::Invalid)?;
        if bytes.len() > MAX_INLINE_BYTES {
            return Err(CaseIssue::FileTooLarge.into());
        }
        let bytes = bytes.into();
        let reply = self
            .rich_request(&scope, |http, token| json_post(http, &url, token, &bytes))
            .await
            .map_err(|error| match error.code {
                Code::SignInRequired | Code::DeviceRevoked | Code::StaleFence => {
                    CaseError::Cloud(error)
                }
                _ => CaseIssue::Unconfirmed.into(),
            })?;
        if let RichReply::Refused { status, body } = &reply {
            // A proxy or server can fail after persisting the operation.
            // Only the API's typed pre-effect refusals are conclusive.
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
        let response = self.case_response(&scope, reply)?;
        let receipt: CaseReceipt = self
            .case_body(&scope, response)
            .await
            .map_err(|_| CaseError::from(CaseIssue::Unconfirmed))?;
        if !valid_receipt(&receipt, &command.request_id)
            || command.id.is_some_and(|id| id != receipt.case_id)
            || command
                .version
                .is_some_and(|version| receipt.version != version.saturating_add(1))
            || matches!(command.action, Some("approve" | "reject")) && receipt.receipt_id.is_none()
        {
            return Err(CaseIssue::Unconfirmed.into());
        }
        self.case_answer(scope, receipt)
    }
}
