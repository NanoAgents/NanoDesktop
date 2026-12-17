//! Local main-window-only commands for the business account extension.
use std::sync::Arc;

use piui_nano::NanoError;
use piui_nano::account::business::{
    BusinessScope, Consent, CounterState, PracticeOffer, PracticeRequest, PublishCounter,
    WorkTextOffer, WorkTextRequest,
};
use serde::Serialize;
use tauri::State;
use uuid::Uuid;

use super::{NanoHost, commands::NanoCommandError};
use crate::state::HostState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CounterView {
    state: CounterState,
    counting: bool,
    preview_tokens: Option<u64>,
}

#[tauri::command]
pub async fn nano_business_counters_v1(
    host: State<'_, Arc<NanoHost>>,
    state: State<'_, HostState>,
    request: BusinessScope,
) -> Result<Vec<CounterView>, NanoCommandError> {
    let account = host.live_account()?;
    let states = account.business_counters(&request).await?;
    state
        .workspace
        .refresh_counter_scope(&request, &states, account.business_custody(&request)?);
    Ok(states
        .into_iter()
        .map(|row| CounterView {
            counting: state.workspace.counting(&request, &row),
            preview_tokens: state.workspace.counter_preview(&request, &row),
            state: row,
        })
        .collect())
}

#[tauri::command]
pub async fn nano_business_consent_v1(
    host: State<'_, Arc<NanoHost>>,
    state: State<'_, HostState>,
    request: Consent,
) -> Result<CounterState, NanoCommandError> {
    let account = host.live_account()?;
    if !request.enabled {
        // Stop locally before the network request, even when the server is offline.
        state.workspace.stop_counter(&request.scope, request.source);
    }
    let generation = account.business_custody(&request.scope)?;
    let current = account.business_consent(&request).await?;
    if request.enabled && account.business_custody(&request.scope)? == generation {
        state
            .workspace
            .start_counter(&request.scope, &current, generation);
    }
    Ok(current)
}

#[tauri::command]
pub async fn nano_business_snapshot_v1(
    host: State<'_, Arc<NanoHost>>,
    state: State<'_, HostState>,
    request: PublishCounter,
) -> Result<CounterState, NanoCommandError> {
    let account = host.live_account()?;
    let rows = account.business_counters(&request.scope).await?;
    state.workspace.refresh_counter_scope(
        &request.scope,
        &rows,
        account.business_custody(&request.scope)?,
    );
    let current = rows
        .iter()
        .find(|s| {
            s.source == request.source && s.version == request.version && s.enabled && s.available
        })
        .ok_or(NanoError::FeatureUnavailable)?;
    let preview = state.workspace.counter_preview(&request.scope, current);
    if !state.workspace.counting(&request.scope, current) || preview != request.preview_tokens {
        return Err(NanoError::Busy.into());
    }
    Ok(account
        .business_publish(&request.scope, current, preview)
        .await?)
}

#[tauri::command]
pub async fn nano_business_practice_v1(
    host: State<'_, Arc<NanoHost>>,
    request: BusinessScope,
) -> Result<PracticeOffer, NanoCommandError> {
    Ok(host.live_account()?.business_practice(&request).await?)
}

#[tauri::command]
pub async fn nano_business_answer_v1(
    host: State<'_, Arc<NanoHost>>,
    request: PracticeRequest,
) -> Result<String, NanoCommandError> {
    if Uuid::parse_str(&request.request_id).is_err() || Uuid::parse_str(&request.version).is_err() {
        return Err(NanoError::Invalid.into());
    }
    Ok(host.live_account()?.business_answer(&request).await?)
}

#[tauri::command]
pub async fn nano_work_text_offer_v1(
    host: State<'_, Arc<NanoHost>>,
    request: BusinessScope,
) -> Result<WorkTextOffer, NanoCommandError> {
    Ok(host.live_account()?.work_text_offer(&request).await?)
}

#[tauri::command]
pub async fn nano_work_text_answer_v1(
    host: State<'_, Arc<NanoHost>>,
    request: WorkTextRequest,
) -> Result<Option<String>, NanoCommandError> {
    // The account compares the opaque version to the current offer before the POST.
    if !Uuid::parse_str(&request.request_id).is_ok_and(|id| !id.is_nil()) {
        return Err(NanoError::Invalid.into());
    }
    Ok(host.live_account()?.work_text_answer(&request).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json, to_value};

    #[test]
    fn business_preview_is_separate_from_published_snapshot() {
        let row = json!({
            "source": "claude", "available": true, "enabled": true,
            "sinceUtc":"2026-12-17T00:00:00Z", "serverUtc":"2026-12-17T00:15:00Z",
            "version":"v", "snapshot":{"status":"available", "unit":"tokens",
                "observedAtUtc":"2026-12-17T00:10:00Z", "used":7.0,
                "remaining":null, "expiresAtUtc":null}
        });
        let state: CounterState = from_value(row.clone()).unwrap();
        assert_eq!(state.snapshot.as_ref().unwrap().published_tokens(), Some(7));
        let result = to_value(CounterView {
            state,
            counting: true,
            preview_tokens: Some(9),
        })
        .unwrap();
        assert_eq!(
            result,
            json!({"state":row,"counting":true,"previewTokens":9})
        );
    }

    #[test]
    fn business_requests_cannot_inject_transcripts_or_tool_roles() {
        let scope = json!({"workspaceId":"company","deviceId":"local"});
        let mut consent = json!({"scope":scope,"version":"v","source":"codex","enabled":true});
        assert!(from_value::<Consent>(consent.clone()).is_ok());
        consent["chat"] = json!(["text"]);
        assert!(from_value::<Consent>(consent).is_err());
        let mut request = json!({"scope":scope,"version":"v","requestId":"id",
            "messages":[{"role":"user","content":"text"}]});
        assert!(from_value::<PracticeRequest>(request.clone()).is_ok());
        request["messages"][0]["role"] = json!("tool");
        assert!(from_value::<PracticeRequest>(request).is_err());
    }
}
