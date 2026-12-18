//! The cloud graphs family in the main window (`contracts/nano-cloud-graphs-v1.ts`,
//! ADR-060 family `graphs`): the `nano_cloud_graphs_*_v1` commands over
//! `piui_nano::graphs::NanoCloudGraphs` of the SAME `NanoCloud` client the
//! conversations family uses, so one location, fence, profile header and
//! account custody admit every request.
//!
//! - Only the main window on an app origin reaches these commands (the
//!   allowlist guard of `lib.rs`). No capability lists the `nano-cloud`
//!   window, none is added for them, and `remote_dispatch.rs` names none: a
//!   remote viewer cannot reach cloud graphs.
//! - Every request is decoded into the library's strict request type first
//!   (unknown fields refused): anything else is `{ "code": "invalid" }` and
//!   the decoder's message never reaches the WebView. A request carries no
//!   URL, workspace, profile, user or token: the host names its own.
//! - Safe mode and a host without its cloud client answer like the
//!   conversations family (`safe-mode`, `stale-fence`) without any request.
//!   The location's own admission (fence, custody, the `graphs/1` family of
//!   the v2 context) is the library's gate, not this module's.
//! - The commands read, save a draft, start a saved revision and cancel a
//!   run. There is no delete and no other run command here: a native client
//!   deletes nothing, and pausing, decisions, repeats and retries stay in the
//!   cloud window.
//! - This module makes no network call of its own, opens no window, keeps no
//!   state and never retries; every effect runs once per invoke.

use std::sync::Arc;

use piui_nano::cloud::NanoCloudErrorV1;
use piui_nano::graphs::{
    NanoCloudGraphs, NanoCloudGraphsCapabilitiesAnswerV1, NanoCloudGraphsCommandAnswerV1,
    NanoCloudGraphsCommandRequestV1, NanoCloudGraphsFencedRequestV1, NanoCloudGraphsListAnswerV1,
    NanoCloudGraphsPreflightAnswerV1, NanoCloudGraphsPreflightRequestV1,
    NanoCloudGraphsReadAnswerV1, NanoCloudGraphsReadRequestV1, NanoCloudGraphsResultAnswerV1,
    NanoCloudGraphsResultRequestV1, NanoCloudGraphsRunAnswerV1, NanoCloudGraphsRunRequestV1,
    NanoCloudGraphsRunsAnswerV1, NanoCloudGraphsRunsRequestV1, NanoCloudGraphsSaveAnswerV1,
    NanoCloudGraphsSaveRequestV1, NanoCloudGraphsStartAnswerV1, NanoCloudGraphsStartRequestV1,
};
use serde_json::Value;
use tauri::State;

use super::{NanoHost, decode};

type Answer<T> = Result<T, NanoCloudErrorV1>;

impl NanoHost {
    /// The graphs family over the host's cloud client; no state of its own.
    fn cloud_graphs(&self) -> Answer<NanoCloudGraphs<piui_nano::cloud::NanoCloud>> {
        Ok(NanoCloudGraphs::new(self.cloud_host()?.cloud.clone()))
    }
}

#[tauri::command]
pub async fn nano_cloud_graphs_capabilities_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsCapabilitiesAnswerV1> {
    let request: NanoCloudGraphsFencedRequestV1 = decode(request)?;
    host.cloud_graphs()?.capabilities(request).await
}

#[tauri::command]
pub async fn nano_cloud_graphs_list_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsListAnswerV1> {
    let request: NanoCloudGraphsFencedRequestV1 = decode(request)?;
    host.cloud_graphs()?.list(request).await
}

#[tauri::command]
pub async fn nano_cloud_graphs_read_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsReadAnswerV1> {
    let request: NanoCloudGraphsReadRequestV1 = decode(request)?;
    host.cloud_graphs()?.read(request).await
}

/// One save after the person's explicit action; an unknown outcome is
/// `unconfirmed` and is never repeated here.
#[tauri::command]
pub async fn nano_cloud_graphs_save_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsSaveAnswerV1> {
    let request: NanoCloudGraphsSaveRequestV1 = decode(request)?;
    host.cloud_graphs()?.save(request).await
}

#[tauri::command]
pub async fn nano_cloud_graphs_preflight_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsPreflightAnswerV1> {
    let request: NanoCloudGraphsPreflightRequestV1 = decode(request)?;
    host.cloud_graphs()?.preflight(request).await
}

#[tauri::command]
pub async fn nano_cloud_graphs_runs_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsRunsAnswerV1> {
    let request: NanoCloudGraphsRunsRequestV1 = decode(request)?;
    host.cloud_graphs()?.runs(request).await
}

#[tauri::command]
pub async fn nano_cloud_graphs_run_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsRunAnswerV1> {
    let request: NanoCloudGraphsRunRequestV1 = decode(request)?;
    host.cloud_graphs()?.run(request).await
}

/// One explicit start of a saved revision with the WebView's run and command
/// identity, minted once per action and repeated only by the person.
#[tauri::command]
pub async fn nano_cloud_graphs_start_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsStartAnswerV1> {
    let request: NanoCloudGraphsStartRequestV1 = decode(request)?;
    host.cloud_graphs()?.start(request).await
}

/// One cancel of a run of this owner with its command identity; no other
/// run command exists here.
#[tauri::command]
pub async fn nano_cloud_graphs_command_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsCommandAnswerV1> {
    let request: NanoCloudGraphsCommandRequestV1 = decode(request)?;
    host.cloud_graphs()?.command(request).await
}

#[tauri::command]
pub async fn nano_cloud_graphs_result_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<NanoCloudGraphsResultAnswerV1> {
    let request: NanoCloudGraphsResultRequestV1 = decode(request)?;
    host.cloud_graphs()?.result(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DRAFT: &str = "6f0b6c1e-2a4d-4c55-9a51-2f6a3d8e7b10";
    const RUN: &str = "3d2c1b0a-9f8e-4d7c-b6a5-4f3e2d1c0b9a";
    const COMMAND: &str = "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2918";

    fn fence() -> Value {
        json!({ "location": "cloud", "accountGeneration": 1 })
    }

    #[test]
    fn graph_ipc_never_takes_an_address_owner_or_credential_override() {
        let requests = [
            json!({ "fence": fence() }),
            json!({ "fence": fence(), "draftId": DRAFT }),
            json!({ "fence": fence(), "runId": RUN }),
        ];
        assert!(decode::<NanoCloudGraphsFencedRequestV1>(Some(requests[0].clone())).is_ok());
        assert!(decode::<NanoCloudGraphsReadRequestV1>(Some(requests[1].clone())).is_ok());
        assert!(decode::<NanoCloudGraphsRunRequestV1>(Some(requests[2].clone())).is_ok());
        for field in [
            "url",
            "origin",
            "workspaceId",
            "profileId",
            "userId",
            "token",
            "headers",
        ] {
            let mut fenced = requests[0].clone();
            fenced[field] = json!("synthetic");
            assert!(decode::<NanoCloudGraphsFencedRequestV1>(Some(fenced)).is_err());
            let mut read = requests[1].clone();
            read[field] = json!("synthetic");
            assert!(decode::<NanoCloudGraphsReadRequestV1>(Some(read)).is_err());
        }
        assert!(decode::<NanoCloudGraphsFencedRequestV1>(None).is_err());
        assert!(decode::<NanoCloudGraphsFencedRequestV1>(Some(json!({}))).is_err());
    }

    #[test]
    fn only_a_cancel_is_a_run_command_of_the_native_client() {
        let cancel = json!({
            "fence": fence(), "runId": RUN, "commandId": COMMAND,
            "expectedRevision": 5, "action": "cancel"
        });
        assert!(decode::<NanoCloudGraphsCommandRequestV1>(Some(cancel.clone())).is_ok());
        for action in [
            "pause",
            "resume",
            "decide",
            "repeat",
            "retryUncertain",
            "reconcile",
            "Cancel",
        ] {
            let mut other = cancel.clone();
            other["action"] = json!(action);
            assert!(
                decode::<NanoCloudGraphsCommandRequestV1>(Some(other)).is_err(),
                "{action}"
            );
        }
        for (field, value) in [
            ("stepId", json!("one")),
            ("taskRevision", json!(3)),
            ("approved", json!(true)),
        ] {
            let mut extra = cancel.clone();
            extra[field] = value;
            assert!(
                decode::<NanoCloudGraphsCommandRequestV1>(Some(extra)).is_err(),
                "{field}"
            );
        }
    }

    #[test]
    fn a_start_offers_no_pinned_data_and_only_scalar_inputs() {
        let start = json!({
            "fence": fence(), "runId": RUN, "commandId": COMMAND, "draftId": DRAFT,
            "draftRevision": 2, "inputs": { "topic": "x", "count": 3, "deep": false }
        });
        assert!(decode::<NanoCloudGraphsStartRequestV1>(Some(start.clone())).is_ok());
        let mut pinned = start.clone();
        pinned["usePinnedData"] = json!(true);
        assert!(decode::<NanoCloudGraphsStartRequestV1>(Some(pinned)).is_err());
        for value in [json!(null), json!(["a"]), json!({ "a": 1 })] {
            let mut input = start.clone();
            input["inputs"]["topic"] = value;
            assert!(decode::<NanoCloudGraphsStartRequestV1>(Some(input)).is_err());
        }
    }

    #[test]
    fn there_is_no_delete_request_shape() {
        // The draft delete of the owner is not a command of this host.
        let delete = json!({ "fence": fence(), "draftId": DRAFT, "expectedRevision": 1 });
        assert!(decode::<NanoCloudGraphsReadRequestV1>(Some(delete.clone())).is_err());
        assert!(decode::<NanoCloudGraphsSaveRequestV1>(Some(delete)).is_err());
    }
}
