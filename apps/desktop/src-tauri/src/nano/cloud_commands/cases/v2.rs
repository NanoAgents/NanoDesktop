//! Main-window commands only. The host owns every native path. WebView
//! callers can name a CSV handle or a file of the current authorized case.
use std::sync::Arc;

use super::{NanoHost, decode};
use piui_nano::cloud::business_v2::{
    CaseAnswer, CaseChanges, CaseDesk, CaseError, CaseIssue, CaseReceipt, CaseSources, CaseView,
    ChangesRequest, PickRequest, Picked, PostRequest, ReceiptRequest, ReleaseRequest, SaveRequest,
    SourcesRequest,
};
use piui_nano::cloud::{NanoCloudFencedRequestV1, business::NanoCloudCaseRequestV1};
use serde_json::Value;
use tauri::State;

type Answer<T> = Result<CaseAnswer<T>, CaseError>;

#[tauri::command]
pub async fn nano_cloud_case_desk_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseDesk> {
    let request: NanoCloudFencedRequestV1 = decode(request)?;
    host.cloud_host()?.cloud.case_desk(request).await
}

#[tauri::command]
pub async fn nano_cloud_case_view_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseView> {
    let request: NanoCloudCaseRequestV1 = decode(request)?;
    host.cloud_host()?.cloud.case_view(request).await
}

#[tauri::command]
pub async fn nano_cloud_case_changes_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseChanges> {
    let request: ChangesRequest = decode(request)?;
    host.cloud_host()?.cloud.case_changes(request).await
}

#[tauri::command]
pub async fn nano_cloud_case_sources_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseSources> {
    let request: SourcesRequest = decode(request)?;
    host.cloud_host()?.cloud.case_sources(request).await
}

#[tauri::command]
pub async fn nano_cloud_case_receipt_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseReceipt> {
    let request: ReceiptRequest = decode(request)?;
    host.cloud_host()?.cloud.case_receipt(request).await
}

#[tauri::command]
pub async fn nano_cloud_case_post_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseReceipt> {
    let request: PostRequest = decode(request)?;
    host.cloud_host()?.cloud.post_case(request).await
}

#[tauri::command]
pub async fn nano_cloud_case_pick_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<Option<Picked>> {
    let request: PickRequest = decode(request)?;
    let cloud = &host.cloud_host()?.cloud;
    let ticket = cloud.prepare_case_pick(request)?;
    let path = tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .add_filter("CSV", &["csv"])
            .pick_file()
    })
    .await
    .map_err(|_| CaseIssue::FileUnavailable)?;
    cloud.complete_case_pick(ticket, path).await
}

#[tauri::command]
pub async fn nano_cloud_case_release_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<()> {
    let request: ReleaseRequest = decode(request)?;
    host.cloud_host()?.cloud.release_case_pick(request)
}

#[tauri::command]
pub async fn nano_cloud_case_save_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<bool> {
    let request: SaveRequest = decode(request)?;
    let cloud = &host.cloud_host()?.cloud;
    let ticket = cloud.prepare_case_save(request).await?;
    let name = ticket.suggestion().to_owned();
    let extension = ticket.extension();
    let path = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .add_filter(extension.to_uppercase(), &[extension])
            .set_file_name(name)
            .save_file()
    })
    .await
    .map_err(|_| CaseIssue::FileUnavailable)?;
    cloud.complete_case_save(ticket, path).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn case_ipc_does_not_grant_paths_profile_overrides_or_unlisted_effects() {
        let fence = json!({"location":"cloud","accountGeneration":1});
        let mut request = json!({"fence":fence, "table":"tariffs"});
        assert!(decode::<PickRequest>(Some(request.clone())).is_ok());
        request["path"] = json!("not-approved.csv");
        assert!(decode::<PickRequest>(Some(request)).is_err());
        let mut post = json!({"fence":fence,"command":{
            "id":"synthetic", "requestId":"synthetic", "deskVersion":1,"version":1,"action":"stop"
        }});
        assert!(decode::<PostRequest>(Some(post.clone())).is_ok());
        post["command"]["workspaceId"] = json!("another");
        assert!(decode::<PostRequest>(Some(post.clone())).is_err());
        post["command"]
            .as_object_mut()
            .expect("command")
            .remove("workspaceId");
        post["command"]["action"] = json!("transfer");
        assert!(decode::<PostRequest>(Some(post)).is_err());
    }
}
