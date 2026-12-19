//! Explicit one-shot work text, separate from the relay and the private practice journal.
use super::{BoundBusinessScope, NanoAccount, NanoError, json_answer};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Recipients {
    gateway_operator: String,
    gateway_region: String,
    provider_operator: String,
    provider_region: String,
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Access {
    Ready,
    Limit,
    Review,
    Expired,
    Unavailable,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkTextOffer {
    workspace_member_id: u32,
    payer: String,
    period_start_utc: String,
    period_end_utc: String,
    personal_limit_credits: Option<f64>,
    personal_available_credits: Option<f64>,
    personal_reserved_credits: Option<f64>,
    status: Access,
    recipients: Recipients,
    version: Option<String>,
}

impl WorkTextOffer {
    fn valid(&self) -> bool {
        let names = &self.recipients;
        let labels = [
            &self.payer,
            &names.gateway_operator,
            &names.gateway_region,
            &names.provider_operator,
            &names.provider_region,
            &self.period_start_utc,
            &self.period_end_utc,
        ];
        self.workspace_member_id != 0
            && labels
                .iter()
                .all(|value| !value.trim().is_empty() && !value.contains(char::is_control))
            && [
                self.personal_limit_credits,
                self.personal_available_credits,
                self.personal_reserved_credits,
            ]
            .into_iter()
            .flatten()
            .all(|value| value.is_finite() && value >= 0.)
            && (self.status != Access::Ready
                || (self.version.as_ref().is_some_and(|v| !v.trim().is_empty())
                    && self.personal_reserved_credits.is_some()
                    && match (self.personal_limit_credits, self.personal_available_credits) {
                        (None, None) => true,
                        (Some(limit), Some(left)) => left > 0. && left <= limit,
                        _ => false,
                    }))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkTextRequest {
    pub scope: BoundBusinessScope,
    pub version: String,
    pub request_id: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkTextAnswer {
    answer: String,
}

impl NanoAccount {
    /// # Errors
    /// Refuse stale credentials or incomplete disclosure of payer, recipients and limits.
    pub async fn work_text_offer(
        &self,
        scope: &BoundBusinessScope,
    ) -> Result<WorkTextOffer, NanoError> {
        let offer: WorkTextOffer = self
            .business_call(scope, Method::GET, &["work-text"], None)
            .await?;
        if !offer.valid() {
            return Err(NanoError::UnsupportedServer);
        }
        Ok(offer)
    }

    /// Returns None only if the offer changed before any text left the device.
    /// # Errors
    /// Refuse before the POST on a change of account, workspace or authorization.
    /// An unconfirmed POST is never automatically replayed.
    pub async fn work_text_answer(
        &self,
        request: &WorkTextRequest,
    ) -> Result<Option<String>, NanoError> {
        let scope = &request.scope;
        let custody = self.admit_business(scope)?;
        if request.text.trim().is_empty() || request.request_id.is_empty() {
            return Err(NanoError::Invalid);
        }
        let preview = self.work_text_offer(scope).await?;
        if preview.status != Access::Ready || preview.version.as_ref() != Some(&request.version) {
            return Ok(None);
        }
        let mut changed = self.subscribe();
        if self.admit_business(scope)? != custody {
            return Err(NanoError::SignInRequired);
        }
        let token = self.ensure_access_token(custody.0, None).await?;
        if self.admit_business(scope)? != custody {
            return Err(NanoError::SignInRequired);
        }
        let url = self.inner.config.api_url(&[
            "workspaces",
            scope.workspace_id.as_str(),
            "work-text",
            "answer",
        ]);
        let post = async {
            let response = self.inner.http.post(url).bearer_auth(token.expose())
                .json(&json!({"version":request.version, "requestId":request.request_id, "text":request.text}))
                .send().await.map_err(|_| NanoError::Offline)?;
            let reply: WorkTextAnswer = json_answer(response).await?;
            if reply.answer.trim().is_empty() {
                return Err(NanoError::UnsupportedServer);
            }
            Ok(Some(reply.answer))
        };
        tokio::pin!(post);
        loop {
            tokio::select! {
                biased;
                updated = changed.changed() => {
                    if updated.is_err() || self.admit_business(scope)? != custody {
                        return Err(NanoError::SignInRequired);
                    }
                }
                result = &mut post => {
                    if self.admit_business(scope)? != custody {
                        return Err(NanoError::SignInRequired);
                    }
                    return result;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::FakeNano;

    fn preview() -> serde_json::Value {
        json!({
            "workspaceMemberId": 2, "payer": "Synthetic", "periodStartUtc": "2026-12-01T00:00:00Z",
            "periodEndUtc": "2027-01-01T00:00:00Z", "personalLimitCredits": 5.0,
            "personalAvailableCredits": 2.75, "personalReservedCredits": 0.5,
            "status": "ready", "version":"abc",
            "recipients":{"gatewayOperator":"Gateway", "gatewayRegion":"One", "providerOperator":"Provider", "providerRegion":"Two"}
        })
    }

    #[tokio::test]
    async fn work_text_sends_only_approved_fields_and_never_reposts_a_refusal() {
        let fake = FakeNano::start().await;
        let (account, _) = fake.signed_in().await;
        let status = account.status();
        let request = WorkTextRequest {
            scope: BoundBusinessScope {
                workspace_id: "ws_synthetic01".into(),
                device_id: status.device.unwrap().id,
                custody_stamp: status.business_custody_stamp,
            },
            request_id: "operation".into(),
            version: "abc".into(),
            text: "synthetic".into(),
        };
        fake.state().work_text_offer = Some(preview());
        assert_eq!(
            account.work_text_answer(&request).await.unwrap().as_deref(),
            Some("synthetic result")
        );
        assert_eq!(
            fake.state().work_text_posts,
            vec![json!({"version":"abc","requestId":"operation","text":"synthetic"})]
        );
        fake.state().refuse_work_text = true;
        assert!(account.work_text_answer(&request).await.is_err());
        assert_eq!(fake.state().work_text_posts.len(), 2);
    }

    #[tokio::test]
    async fn work_text_refuses_before_sending_to_new_recipients_or_without_capacity() {
        let fake = FakeNano::start().await;
        let (account, _) = fake.signed_in().await;
        let status = account.status();
        let mut request = WorkTextRequest {
            scope: BoundBusinessScope {
                workspace_id: "ws_synthetic01".into(),
                device_id: status.device.unwrap().id,
                custody_stamp: status.business_custody_stamp.clone(),
            },
            request_id: "operation".into(),
            version: "abc".into(),
            text: "private".into(),
        };
        let mut disclosure = preview();
        disclosure["version"] = json!("updated terms");
        fake.state().work_text_offer = Some(disclosure);
        assert_eq!(account.work_text_answer(&request).await.unwrap(), None);
        let mut disclosure = preview();
        disclosure["status"] = json!("limit");
        fake.state().work_text_offer = Some(disclosure);
        assert_eq!(account.work_text_answer(&request).await.unwrap(), None);
        let mut disclosure = preview();
        disclosure["recipients"]["providerRegion"] = json!("");
        fake.state().work_text_offer = Some(disclosure);
        assert!(account.work_text_answer(&request).await.is_err());
        request.scope.custody_stamp = None;
        fake.state().work_text_offer = Some(preview());
        assert_eq!(
            account.work_text_answer(&request).await,
            Err(NanoError::SignInRequired)
        );
        request.scope.custody_stamp = status.business_custody_stamp;
        request.scope.workspace_id = "other".into();
        fake.state().work_text_offer = Some(preview());
        assert!(account.work_text_answer(&request).await.is_err());
        assert!(fake.state().work_text_posts.is_empty());
    }
}
