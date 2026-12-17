//! Main app window only. The trusted native host opens an isolated SSO window
//! for an authorized target, without serializing the launch URL back to IPC.
pub(crate) mod v2;
use std::sync::Arc;

use piui_nano::cloud::business::{
    NanoCloudCaseAnswerV1, NanoCloudCaseRequestV1, NanoCloudCasesAnswerV1, NanoCloudTargetRequestV1,
};
use piui_nano::cloud::{
    NanoCloudErrorCodeV1 as Code, NanoCloudErrorV1, NanoCloudFencedRequestV1, NanoCloudHostFenceV1,
    NanoCloudProtocolV1,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Runtime, State};

use super::super::cloud_window::{self, CloudPolicy};
use super::{NanoHost, decode};

#[derive(Serialize)]
pub struct NanoCloudTargetAnswerV1 {
    protocol: NanoCloudProtocolV1,
    fence: NanoCloudHostFenceV1,
}

#[tauri::command]
pub async fn nano_cloud_cases_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudCasesAnswerV1, NanoCloudErrorV1> {
    let request: NanoCloudFencedRequestV1 = decode(request)?;
    host.cloud_host()?.cloud.cases(request).await
}

#[tauri::command]
pub async fn nano_cloud_case_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudCaseAnswerV1, NanoCloudErrorV1> {
    let request: NanoCloudCaseRequestV1 = decode(request)?;
    host.cloud_host()?.cloud.case_detail(request).await
}

#[tauri::command]
pub async fn nano_cloud_open_target_v1<R: Runtime>(
    app: AppHandle<R>,
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudTargetAnswerV1, NanoCloudErrorV1> {
    let request: NanoCloudTargetRequestV1 = decode(request)?;
    let fence = request.fence.clone();
    let cloud = host.cloud_host()?;
    let generation = cloud.account.generation();
    let ticket = cloud.cloud.target_ticket(request).await?;
    let config = cloud.account.config();
    let policy = CloudPolicy {
        development_origin: config.development.then(|| config.origin()),
        allow_loopback_http: host.allow_loopback_http(),
    };
    let url = ticket.url().ok_or(Code::StaleFence)?;
    if !cloud_window::navigation_allowed(url, policy.development_origin.as_deref()) {
        return Err(Code::UnsupportedServer.into());
    }
    let (opened, ending) = host.cloud_window.open_target(
        host.inner().as_ref(),
        generation,
        url,
        || ticket.current(),
        |profile| cloud_window::build(&app, url.clone(), profile, policy),
    );
    host.cloud_window.finish(ending);
    if !ticket.current() {
        return Err(Code::StaleFence.into());
    }
    opened.map_err(|error| match error {
        // Tauri may still be processing Destroyed for the retired profile.
        // Fail closed and offer retry, never focus its old window.
        piui_nano::NanoError::Busy => Code::UpstreamUnavailable,
        piui_nano::NanoError::SignInRequired => Code::StaleFence,
        _ => Code::FeatureUnavailable,
    })?;
    Ok(NanoCloudTargetAnswerV1 {
        protocol: NanoCloudProtocolV1,
        fence,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn target_ipc_rejects_browser_supplied_addresses_or_owner_overrides() {
        let valid = json!({
            "fence": { "location":"cloud", "accountGeneration": 1 },
            "kind":"business", "id":"d9dd1023-0403-4be4-aaff-0bbee87bc601"
        });
        assert!(decode::<NanoCloudTargetRequestV1>(Some(valid.clone())).is_ok());
        for field in [
            "target",
            "origin",
            "url",
            "profileId",
            "workspaceId",
            "token",
        ] {
            let mut invalid = valid.clone();
            invalid[field] = json!("synthetic");
            assert!(decode::<NanoCloudTargetRequestV1>(Some(invalid)).is_err());
        }
    }
}
