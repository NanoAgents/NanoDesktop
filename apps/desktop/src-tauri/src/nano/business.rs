//! Local main-window-only commands for the business account extension.
use std::sync::Arc;

use piui_nano::NanoError;
use piui_nano::account::business::{
    BoundBusinessScope, Consent, CounterState, PracticeOffer, PracticeRequest, PublishCounter,
    Source, WindowReading, WorkTextOffer, WorkTextRequest,
};
use serde::Serialize;
use tauri::State;
use uuid::Uuid;

use super::{NanoHost, commands::NanoCommandError};
use crate::state::HostState;
use crate::workspace_api::{CodexWindowShare, CodexWindowView, ServerTime};

/// The consented, company-enabled usage-window row of this list, if any.
fn window_row<'a>(rows: &'a [CounterState], version: Option<&str>) -> Option<&'a CounterState> {
    rows.iter().find(|row| {
        row.source == Source::CodexWindow
            && row.enabled
            && row.available
            && row.since_utc.is_some()
            && version.is_none_or(|version| row.version == version)
    })
}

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
    request: BoundBusinessScope,
) -> Result<Vec<CounterView>, NanoCommandError> {
    let account = host.live_account()?;
    let states = account.business_counters(&request).await?;
    let scope = request.as_scope();
    state
        .workspace
        .refresh_counter_scope(&scope, &states, account.admit_business(&request)?);
    if window_row(&states, None).is_none() {
        state.workspace.forget_codex_window();
    }
    Ok(states
        .into_iter()
        .map(|row| CounterView {
            counting: state.workspace.counting(&scope, &row),
            preview_tokens: state.workspace.counter_preview(&scope, &row),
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
    let generation = account.admit_business(&request.scope)?;
    let scope = request.scope.as_scope();
    if request.source == Source::CodexWindow {
        // Any consent change makes the last reading's version obsolete.
        state.workspace.forget_codex_window();
    }
    if !request.enabled {
        // Stop locally before the network request, even when the server is offline.
        state.workspace.stop_counter(&scope, request.source);
    }
    let current = account.business_consent(&request).await?;
    if request.enabled && account.admit_business(&request.scope)? == generation {
        state.workspace.start_counter(&scope, &current, generation);
    }
    Ok(current)
}

#[tauri::command]
pub async fn nano_business_snapshot_v1(
    host: State<'_, Arc<NanoHost>>,
    state: State<'_, HostState>,
    request: PublishCounter,
) -> Result<CounterState, NanoCommandError> {
    if request.source == Source::CodexWindow {
        return Err(NanoError::FeatureUnavailable.into());
    }
    let account = host.live_account()?;
    let rows = account.business_counters(&request.scope).await?;
    let scope = request.scope.as_scope();
    state
        .workspace
        .refresh_counter_scope(&scope, &rows, account.admit_business(&request.scope)?);
    let current = rows
        .iter()
        .find(|s| {
            s.source == request.source && s.version == request.version && s.enabled && s.available
        })
        .ok_or(NanoError::FeatureUnavailable)?;
    let preview = state.workspace.counter_preview(&scope, current);
    if !state.workspace.counting(&scope, current) || preview != request.preview_tokens {
        return Err(NanoError::Busy.into());
    }
    Ok(account
        .business_publish(&request.scope, current, preview)
        .await?)
}

/// Reads the account-wide Codex usage window once, from an open personal Codex
/// chat, after consent. Nothing is sent to Nano by this command.
#[tauri::command]
pub async fn nano_business_codex_window_v1(
    host: State<'_, Arc<NanoHost>>,
    state: State<'_, HostState>,
    request: BoundBusinessScope,
) -> Result<CodexWindowView, NanoCommandError> {
    let account = host.live_account()?;
    let _ = account.admit_business(&request)?;
    // A new manual read always replaces the last one, even if it fails.
    state.workspace.forget_codex_window();
    let rows = account.business_counters(&request).await?;
    let generation = account.admit_business(&request)?;
    let scope = request.as_scope();
    state
        .workspace
        .refresh_counter_scope(&scope, &rows, generation);
    let row = window_row(&rows, None).ok_or(NanoError::FeatureUnavailable)?;
    // The server's own time of this consent version: never in its future and
    // not before `sinceUtc`, whatever the device clock says.
    let observed = ServerTime::parse(&row.server_utc).ok_or(NanoError::UnsupportedServer)?;
    let version = row.version.clone();
    let view = state
        .workspace
        .read_codex_window(&scope, &version, generation, observed)
        .await;
    if account.admit_business(&request)? != generation {
        state.workspace.forget_codex_window();
        return Err(NanoError::SignInRequired.into());
    }
    Ok(view)
}

/// Shares exactly the reading on screen, once. Any difference, a newer read,
/// a closed chat, a Codex or Nano sign-in change, withdrawn consent or a reset
/// window refuses it; the person reads again.
#[tauri::command]
pub async fn nano_business_codex_window_share_v1(
    host: State<'_, Arc<NanoHost>>,
    state: State<'_, HostState>,
    request: CodexWindowShare,
) -> Result<CounterState, NanoCommandError> {
    let account = host.live_account()?;
    let _ = account.admit_business(&request.scope)?;
    if !Uuid::parse_str(&request.reading_id).is_ok_and(|id| !id.is_nil()) {
        state.workspace.forget_codex_window();
        return Err(NanoError::Invalid.into());
    }
    let reading = state
        .workspace
        .take_codex_window(&request)
        .await
        .ok_or(NanoError::Busy)?;
    if account.admit_business(&request.scope)? != reading.generation {
        return Err(NanoError::Busy.into());
    }
    let rows = account.business_counters(&request.scope).await?;
    let scope = request.scope.as_scope();
    state
        .workspace
        .refresh_counter_scope(&scope, &rows, account.admit_business(&request.scope)?);
    let row = window_row(&rows, Some(&reading.version)).ok_or(NanoError::Busy)?;
    if account.admit_business(&request.scope)? != reading.generation || !reading.current() {
        return Err(NanoError::Busy.into());
    }
    Ok(account
        .business_publish_window(
            &request.scope,
            row,
            &WindowReading {
                used_percent: reading.used_percent,
                resets_at_utc: reading.resets_at_utc.as_deref(),
                observed_at_utc: &reading.observed_at_utc,
            },
        )
        .await?)
}

#[tauri::command]
pub async fn nano_business_practice_v1(
    host: State<'_, Arc<NanoHost>>,
    request: BoundBusinessScope,
) -> Result<PracticeOffer, NanoCommandError> {
    Ok(host.live_account()?.business_practice(&request).await?)
}

#[tauri::command]
pub async fn nano_business_answer_v1(
    host: State<'_, Arc<NanoHost>>,
    request: PracticeRequest,
) -> Result<String, NanoCommandError> {
    let account = host.live_account()?;
    let _ = account.admit_business(&request.scope)?;
    if Uuid::parse_str(&request.request_id).is_err() || Uuid::parse_str(&request.version).is_err() {
        return Err(NanoError::Invalid.into());
    }
    Ok(account.business_answer(&request).await?)
}

#[tauri::command]
pub async fn nano_work_text_offer_v1(
    host: State<'_, Arc<NanoHost>>,
    request: BoundBusinessScope,
) -> Result<WorkTextOffer, NanoCommandError> {
    Ok(host.live_account()?.work_text_offer(&request).await?)
}

#[tauri::command]
pub async fn nano_work_text_answer_v1(
    host: State<'_, Arc<NanoHost>>,
    request: WorkTextRequest,
) -> Result<Option<String>, NanoCommandError> {
    let account = host.live_account()?;
    let _ = account.admit_business(&request.scope)?;
    // The account compares the opaque version to the current offer before the POST.
    if !Uuid::parse_str(&request.request_id).is_ok_and(|id| !id.is_nil()) {
        return Err(NanoError::Invalid.into());
    }
    Ok(account.work_text_answer(&request).await?)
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
