//! One turn of one live session. A paired viewer and the local WebView enter
//! through the same ownership, trust and native admission checks.
use super::{
    BridgeFailureCode, HostState, NativeRuntimeError, NativeTurnPhaseV1, State, WorkspaceError,
    authorize_live_session, validate_session_id,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StopTurnRequestV1 {
    pub session_id: String,
    pub turn_id: Uuid,
    pub command_id: Uuid,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StopTurnOutcome {
    Accepted,
    Stale,
    Unsupported,
    Unknown,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopTurnReceiptV1 {
    pub protocol: u8,
    pub session_id: String,
    pub turn_id: Uuid,
    pub command_id: Uuid,
    pub outcome: StopTurnOutcome,
}

#[tauri::command]
pub async fn workspace_stop_turn_v1(
    state: State<'_, HostState>,
    request: StopTurnRequestV1,
) -> Result<StopTurnReceiptV1, WorkspaceError> {
    stop_turn(state.inner(), request).await
}

pub(super) async fn stop_turn(
    host: &HostState,
    request: StopTurnRequestV1,
) -> Result<StopTurnReceiptV1, WorkspaceError> {
    if host.safe_mode {
        return Err(WorkspaceError::safe_mode());
    }
    let id = &request.session_id;
    validate_session_id(id)?;
    if request.turn_id.is_nil() || request.command_id.is_nil() {
        return Err(WorkspaceError::invalid());
    }
    let _operation = authorize_live_session(host, id).await?;
    let workspace = &host.workspace;
    workspace.require_execution_owner(&workspace.record(id)?)?;
    let receipt = |outcome| StopTurnReceiptV1 {
        protocol: 1,
        session_id: id.clone(),
        turn_id: request.turn_id,
        command_id: request.command_id,
        outcome,
    };
    // Sidekicks have a broker stop barrier. Run members retain direct stop.
    if workspace.is_fusion_sidekick(id) {
        return Ok(receipt(StopTurnOutcome::Unsupported));
    }
    let Some((runtime, state)) = workspace.live_runtime(id)? else {
        return Ok(receipt(StopTurnOutcome::Stale));
    };
    let _admission = state.composer_gate.lock().await;
    // A lagging event cache cannot tell which outbox to secure on a lost ACK.
    // Read just the active identity from the owner under both admission gates.
    match runtime.current_turn_v1().await {
        Ok(Some(turn)) if turn.id == request.turn_id && turn.phase == NativeTurnPhaseV1::Active => {
        }
        Ok(_) => return Ok(receipt(StopTurnOutcome::Stale)),
        Err(NativeRuntimeError::Bridge(BridgeFailureCode::UnsupportedMethod)) => {
            return Ok(receipt(StopTurnOutcome::Unsupported));
        }
        Err(_) => return Ok(receipt(StopTurnOutcome::Unknown)),
    }
    // Invalidate pending profile dialogs before waiting for a native ACK.
    if let Some(lease) = &state.browser_lease {
        lease.interrupt(Some(request.turn_id));
    }
    // The runner still checks and reserves this ID synchronously at the
    // adapter. A native completion between the two requests is harmless.
    let outcome = match runtime.interrupt_turn_v1(request.turn_id).await {
        Ok(true) => StopTurnOutcome::Accepted,
        Ok(false) | Err(NativeRuntimeError::Bridge(BridgeFailureCode::NoActiveTurn)) => {
            return Ok(receipt(StopTurnOutcome::Stale));
        }
        Err(NativeRuntimeError::Bridge(BridgeFailureCode::UnsupportedMethod)) => {
            return Ok(receipt(StopTurnOutcome::Unsupported));
        }
        Err(_) => StopTurnOutcome::Unknown,
    };
    // On acceptance, never consult the lagging projection to skip revocation.
    // The two gates prevent another composer dispatch or grant until here.
    workspace.pause_queue(id);
    let revoked = workspace.inner.computer_use.revoke(id);
    #[cfg(windows)]
    if let Some(form) = &state.browser_form {
        form.revoke();
    }
    Ok(receipt(if revoked.is_ok() {
        outcome
    } else {
        StopTurnOutcome::Unknown
    }))
}
