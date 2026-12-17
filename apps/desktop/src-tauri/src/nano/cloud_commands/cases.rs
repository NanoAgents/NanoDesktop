//! Main app window only. The trusted native host opens an isolated SSO window
//! for an authorized target, without serializing the launch URL back to IPC.
pub(crate) mod v2;
use std::sync::Arc;

use piui_nano::cloud::business::{
    NanoCloudAssistantRequestV1, NanoCloudBusinessSectionRequestV1, NanoCloudCaseAnswerV1,
    NanoCloudCaseRequestV1, NanoCloudCasesAnswerV1, NanoCloudCatalogRequestV1,
    NanoCloudTargetRequestV1,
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
    open_checked(app, host, Destination::Record(decode(request)?)).await
}

#[tauri::command]
pub async fn nano_cloud_open_assistant_v1<R: Runtime>(
    app: AppHandle<R>,
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudTargetAnswerV1, NanoCloudErrorV1> {
    open_checked(app, host, Destination::Assistant(decode(request)?)).await
}

#[tauri::command]
pub async fn nano_cloud_open_business_section_v1<R: Runtime>(
    app: AppHandle<R>,
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudTargetAnswerV1, NanoCloudErrorV1> {
    open_checked(app, host, Destination::Business(decode(request)?)).await
}

#[tauri::command]
pub async fn nano_cloud_open_catalog_v1<R: Runtime>(
    app: AppHandle<R>,
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudTargetAnswerV1, NanoCloudErrorV1> {
    open_checked(app, host, Destination::Catalog(decode(request)?)).await
}

enum Destination {
    Record(NanoCloudTargetRequestV1),
    Assistant(NanoCloudAssistantRequestV1),
    Business(NanoCloudBusinessSectionRequestV1),
    Catalog(NanoCloudCatalogRequestV1),
}

async fn open_checked<R: Runtime>(
    app: AppHandle<R>,
    host: State<'_, Arc<NanoHost>>,
    destination: Destination,
) -> Result<NanoCloudTargetAnswerV1, NanoCloudErrorV1> {
    let cloud = host.cloud_host()?;
    let generation = cloud.account.generation();
    let (fence, ticket, window_failure) = match destination {
        Destination::Record(request) => (
            request.fence.clone(),
            cloud.cloud.target_ticket(request).await?,
            Code::FeatureUnavailable,
        ),
        Destination::Assistant(request) => (
            request.fence.clone(),
            cloud.cloud.assistant_ticket(request).await?,
            // A local window failure leaves the grant intact. Allow manual retry.
            Code::UpstreamUnavailable,
        ),
        Destination::Business(request) => (
            request.fence.clone(),
            cloud.cloud.business_section_ticket(request).await?,
            Code::UpstreamUnavailable,
        ),
        Destination::Catalog(request) => (
            request.fence.clone(),
            cloud.cloud.catalog_ticket(request).await?,
            Code::UpstreamUnavailable,
        ),
    };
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
        _ => window_failure,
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
    fn assistant_ipc_only_accepts_a_fence_and_known_destination() {
        let mut valid = json!({
            "fence": { "location":"cloud", "accountGeneration": 1 },
            "destination":"new"
        });
        assert!(decode::<NanoCloudAssistantRequestV1>(Some(valid.clone())).is_ok());
        valid["destination"] = json!("department");
        assert!(decode::<NanoCloudAssistantRequestV1>(Some(valid.clone())).is_ok());
        for key in [
            "target",
            "url",
            "profileId",
            "workspaceId",
            "id",
            "destination",
        ] {
            let mut invalid = valid.clone();
            invalid[key] = json!("assistant/new");
            assert!(decode::<NanoCloudAssistantRequestV1>(Some(invalid)).is_err());
        }
        assert!(decode::<NanoCloudTargetRequestV1>(Some(valid)).is_err());
    }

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
