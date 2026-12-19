//! Private, user-initiated business actions. These never use the chat relay or its session header.
use std::fmt;

use super::{API_TIMEOUT, NanoAccount, NanoAccountStateV1, NanoError, json_answer};
use crate::pkce::custody_stamp_eq;
use reqwest::Method;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

mod work_text;
pub use work_text::{WorkTextOffer, WorkTextRequest};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BusinessScope {
    pub workspace_id: String,
    pub device_id: String,
}

/// IPC business scope bound to the host's opaque ownership stamp from
/// `NanoAccountStatusV1.businessCustodyStamp`.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BoundBusinessScope {
    pub workspace_id: String,
    pub device_id: String,
    #[serde(default)]
    pub custody_stamp: Option<String>,
}

impl BoundBusinessScope {
    /// Extracts the workspace/device pair without the IPC ownership stamp.
    pub fn as_scope(&self) -> BusinessScope {
        BusinessScope {
            workspace_id: self.workspace_id.clone(),
            device_id: self.device_id.clone(),
        }
    }
}

impl fmt::Debug for BoundBusinessScope {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BoundBusinessScope")
            .field("workspace_id", &self.workspace_id)
            .field("device_id", &self.device_id)
            .field(
                "custody_stamp",
                &self.custody_stamp.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

/// Opaque local consent boundary, including switches from one workspace to another and back.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct BusinessStamp(u64, u64);

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Codex,
    Claude,
    Pi,
    Prime,
    Acp,
    /// The account-wide Codex usage window, read once per explicit request.
    /// Separate consent; never a token counter.
    #[serde(rename = "codex-window")]
    CodexWindow,
}

impl Source {
    pub fn key(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
            Self::Pi => "pi",
            Self::Prime => "prime",
            Self::Acp => "acp",
            Self::CodexWindow => "codex-window",
        }
    }
}

/// Opt-in list parameter: only a client that can parse `codex-window` asks for
/// it, so an older client keeps reading (and withdrawing) its own sources.
const COUNTER_LIST_INCLUDE: (&str, &str) = ("include", "codex-window");

/// A manual percent reading of the Codex usage window, exactly as shown.
pub struct WindowReading<'a> {
    pub used_percent: u8,
    pub resets_at_utc: Option<&'a str>,
    pub observed_at_utc: &'a str,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CounterSnapshot {
    observed_at_utc: String,
    status: String,
    unit: String,
    used: Option<f64>,
    remaining: Option<f64>,
    expires_at_utc: Option<String>,
}

impl CounterSnapshot {
    pub fn published_tokens(&self) -> Option<u64> {
        self.used
            .filter(|v| {
                self.status == "available"
                    && self.unit == "tokens"
                    && v.is_finite()
                    && *v >= 0.
                    && *v <= ((1u64 << 53) - 1) as f64
                    && v.fract() == 0.
            })
            .map(|v| v as u64)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CounterState {
    pub source: Source,
    pub enabled: bool,
    pub available: bool,
    pub version: String,
    pub since_utc: Option<String>,
    pub server_utc: String,
    pub snapshot: Option<CounterSnapshot>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CounterList {
    sources: Vec<CounterState>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Consent {
    pub scope: BoundBusinessScope,
    pub source: Source,
    pub version: String,
    pub enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PublishCounter {
    pub scope: BoundBusinessScope,
    pub source: Source,
    pub version: String,
    pub preview_tokens: Option<u64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PracticeOffer {
    pub version: String,
    payer: String,
    processors: String,
    workspace_member_id: u32,
    period_start_utc: String,
    period_end_utc: String,
    funding: String,
    confirmed_credits: f64,
    reserved_credits: f64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Message {
    role: Role,
    content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PracticeRequest {
    pub scope: BoundBusinessScope,
    pub version: String,
    pub request_id: String,
    messages: Vec<Message>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PracticeResult {
    answer: String,
}

impl NanoAccount {
    pub fn business_custody(&self, scope: &BusinessScope) -> Result<BusinessStamp, NanoError> {
        let state = self.inner.lock();
        if state.phase != NanoAccountStateV1::SignedIn
            || state.selected.as_deref() != Some(scope.workspace_id.as_str())
            || state.device.as_ref().map(|d| &d.id) != Some(&scope.device_id)
            || state.business_custody_stamp.is_none()
        {
            return Err(NanoError::SignInRequired);
        }
        Ok(BusinessStamp(state.generation, state.business_epoch))
    }

    /// Admits an IPC business request only while signed in to the exact
    /// workspace/device AND presenting the host's current opaque ownership
    /// stamp (`NanoAccountStatusV1.businessCustodyStamp`).
    ///
    /// # Errors
    /// [`NanoError::SignInRequired`] when not signed in, the workspace/device
    /// changed, or the ownership stamp is absent, malformed or stale.
    pub fn admit_business(&self, scope: &BoundBusinessScope) -> Result<BusinessStamp, NanoError> {
        let state = self.inner.lock();
        let Some(expected) = state.business_custody_stamp.as_deref() else {
            return Err(NanoError::SignInRequired);
        };
        let stamp_matches = scope
            .custody_stamp
            .as_deref()
            .is_some_and(|provided| custody_stamp_eq(provided, expected));
        if state.phase != NanoAccountStateV1::SignedIn
            || state.selected.as_deref() != Some(scope.workspace_id.as_str())
            || state.device.as_ref().map(|d| &d.id) != Some(&scope.device_id)
            || !stamp_matches
        {
            return Err(NanoError::SignInRequired);
        }
        Ok(BusinessStamp(state.generation, state.business_epoch))
    }

    async fn business_call<T: DeserializeOwned>(
        &self,
        scope: &BoundBusinessScope,
        method: Method,
        suffix: &[&str],
        data: Option<Value>,
    ) -> Result<T, NanoError> {
        self.business_call_with(scope, method, suffix, &[], data)
            .await
    }

    async fn business_call_with<T: DeserializeOwned>(
        &self,
        scope: &BoundBusinessScope,
        method: Method,
        suffix: &[&str],
        query: &[(&str, &str)],
        data: Option<Value>,
    ) -> Result<T, NanoError> {
        let mut changed = self.subscribe();
        let custody = self.admit_business(scope)?;
        let mut segments = vec!["workspaces", scope.workspace_id.as_str()];
        segments.extend_from_slice(suffix);
        let mut url = self.inner.config.api_url(&segments);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        let work = async {
            let response = self
                .send_authorized(custody.0, |http, token| {
                    let request = http.request(method.clone(), url.clone()).bearer_auth(token);
                    let request = if let Some(data) = &data {
                        request.json(data)
                    } else {
                        request
                    };
                    if method == Method::POST {
                        request
                    } else {
                        request.timeout(API_TIMEOUT)
                    }
                })
                .await?;
            json_answer(response).await
        };
        tokio::pin!(work);
        loop {
            tokio::select! {
                biased;
                changed_value = changed.changed() => {
                    if changed_value.is_err() || self.admit_business(scope)? != custody {
                        return Err(NanoError::SignInRequired);
                    }
                }
                result = &mut work => {
                    if self.admit_business(scope)? != custody {
                        return Err(NanoError::SignInRequired);
                    }
                    return result;
                }
            }
        }
    }

    pub async fn business_counters(
        &self,
        scope: &BoundBusinessScope,
    ) -> Result<Vec<CounterState>, NanoError> {
        let list: CounterList = self
            .business_call_with(
                scope,
                Method::GET,
                &["subscription-counters"],
                &[COUNTER_LIST_INCLUDE],
                None,
            )
            .await?;
        Ok(list.sources)
    }

    pub async fn business_consent(&self, change: &Consent) -> Result<CounterState, NanoError> {
        let state: CounterState = self
            .business_call(
                &change.scope,
                Method::PUT,
                &["subscription-counters", change.source.key(), "consent"],
                Some(json!({"version": change.version, "enabled": change.enabled})),
            )
            .await?;
        if state.source != change.source || state.enabled != change.enabled {
            return Err(NanoError::UnsupportedServer);
        }
        Ok(state)
    }

    pub async fn business_publish(
        &self,
        scope: &BoundBusinessScope,
        state: &CounterState,
        used: Option<u64>,
    ) -> Result<CounterState, NanoError> {
        if !state.enabled
            || !state.available
            || state.since_utc.is_none()
            || state.source == Source::CodexWindow
        {
            return Err(NanoError::FeatureUnavailable);
        }
        self.business_call(
            scope,
            Method::PUT,
            &["subscription-counters", state.source.key(), "snapshot"],
            Some(json!({
                "version": state.version,
                "observedAtUtc": state.server_utc,
                "status": if used.is_some() { "available" } else { "unavailable" },
                "unit": "tokens",
                "used": used
            })),
        )
        .await
    }

    /// Sends one reviewed Codex window reading. Only these fields leave the
    /// device; the remaining share is derived from the same whole percent.
    pub async fn business_publish_window(
        &self,
        scope: &BoundBusinessScope,
        state: &CounterState,
        reading: &WindowReading<'_>,
    ) -> Result<CounterState, NanoError> {
        if !state.enabled
            || !state.available
            || state.since_utc.is_none()
            || state.source != Source::CodexWindow
            || reading.used_percent > 100
        {
            return Err(NanoError::FeatureUnavailable);
        }
        let published: CounterState = self
            .business_call(
                scope,
                Method::PUT,
                &["subscription-counters", state.source.key(), "snapshot"],
                Some(json!({
                    "version": state.version,
                    "observedAtUtc": reading.observed_at_utc,
                    "status": "available",
                    "unit": "percent",
                    "used": reading.used_percent,
                    "remaining": 100 - reading.used_percent,
                    "expiresAtUtc": reading.resets_at_utc
                })),
            )
            .await?;
        if published.source != Source::CodexWindow {
            return Err(NanoError::UnsupportedServer);
        }
        Ok(published)
    }

    pub async fn business_practice(
        &self,
        scope: &BoundBusinessScope,
    ) -> Result<PracticeOffer, NanoError> {
        self.business_call(scope, Method::GET, &["practice"], None)
            .await
    }

    pub async fn business_answer(&self, request: &PracticeRequest) -> Result<String, NanoError> {
        // Refuse before sending the text if the previews, terms or payer have changed.
        let offer = self.business_practice(&request.scope).await?;
        if offer.version != request.version {
            return Err(NanoError::FeatureUnavailable);
        }
        let result: PracticeResult = self
            .business_call(
                &request.scope,
                Method::POST,
                &["practice", "answer"],
                Some(json!({
                    "version": request.version,
                    "requestId": request.request_id,
                    "messages": request.messages
                })),
            )
            .await?;
        if result.answer.trim().is_empty() {
            return Err(NanoError::UnsupportedServer);
        }
        Ok(result.answer)
    }
}
