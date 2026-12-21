//! Main-window commands only. The host owns every native path. WebView
//! callers can name a CSV handle or a file of the current authorized case.
use std::sync::Arc;

use super::{NanoHost, decode};
use piui_nano::cloud::business_v2::{
    BookmarkRequest, CaseAnswer, CaseBookmark, CaseChanges, CaseDesk, CaseError, CaseIssue,
    CaseReceipt, CaseSources, CaseView, ChangesRequest, MarkRequest, PickRequest, Picked,
    PostRequest, ReceiptRequest, ReleaseRequest, SaveRequest, SourceAccess, SourceBundle,
    SourceOpenRequest, SourceQuestionRequest, SourceVerifyRequest, SourcesRequest, VerifiedSource,
    WorkAppendRequest, WorkCaseFeed, WorkCreateRequest, WorkFeedRequest, WorkPickRequest,
    WorkReleaseRequest, WorkSaveMaterialRequest,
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

/// Read the personal report mark of the card on screen (`businessbookmark` 1).
#[tauri::command]
pub async fn nano_cloud_case_bookmark_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseBookmark> {
    let request: BookmarkRequest = decode(request)?;
    host.cloud_host()?.cloud.case_bookmark(request).await
}

/// Save the mark after an explicit click. Never called by a timer or scroll.
#[tauri::command]
pub async fn nano_cloud_case_mark_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseBookmark> {
    let request: MarkRequest = decode(request)?;
    host.cloud_host()?.cloud.mark_case(request).await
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

/// Read the server-verified work feed of one regular company case (`businesswork` 1).
#[tauri::command]
pub async fn nano_cloud_work_feed_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<WorkCaseFeed> {
    let request: WorkFeedRequest = decode(request)?;
    host.cloud_host()?.cloud.work_case_feed(request).await
}

/// Create a regular work case without CSV tables (`businesswork` 1).
#[tauri::command]
pub async fn nano_cloud_work_create_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseReceipt> {
    let request: WorkCreateRequest = decode(request)?;
    host.cloud_host()?.cloud.create_work_case(request).await
}

/// Append one text, department-reference or file entry to an open work case.
#[tauri::command]
pub async fn nano_cloud_work_append_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<CaseReceipt> {
    let request: WorkAppendRequest = decode(request)?;
    host.cloud_host()?.cloud.append_work_entry(request).await
}

/// Pick one local file for a work case; paths and bytes stay in the host.
#[tauri::command]
pub async fn nano_cloud_work_pick_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<Option<Picked>> {
    let request: WorkPickRequest = decode(request)?;
    let cloud = &host.cloud_host()?.cloud;
    let ticket = cloud.prepare_work_pick(request)?;
    let path = tokio::task::spawn_blocking(|| rfd::FileDialog::new().pick_file())
        .await
        .map_err(|_| CaseIssue::FileUnavailable)?;
    cloud.complete_work_pick(ticket, path).await
}

/// Release one picked work-material handle without making a network request.
#[tauri::command]
pub async fn nano_cloud_work_release_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<()> {
    let request: WorkReleaseRequest = decode(request)?;
    host.cloud_host()?.cloud.release_work_pick(request)
}

/// Re-verify live feed, open native save dialog, and check headers/size/SHA-256.
#[tauri::command]
pub async fn nano_cloud_work_save_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<bool> {
    let request: WorkSaveMaterialRequest = decode(request)?;
    let cloud = &host.cloud_host()?.cloud;
    let ticket = cloud.prepare_work_save(request).await?;
    let name = ticket.suggestion().to_owned();
    let extension = ticket.extension().map(str::to_owned);
    let path = tokio::task::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_file_name(name);
        if let Some(ext) = extension {
            dialog = dialog.add_filter(ext.to_uppercase(), &[ext.as_str()]);
        }
        dialog.save_file()
    })
    .await
    .map_err(|_| CaseIssue::FileUnavailable)?;
    cloud.complete_work_save(ticket, path).await
}

/// Search areas of confirmed company sources for the open case (`businesssources` 1).
#[tauri::command]
pub async fn nano_cloud_sources_access_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<SourceAccess> {
    let request: NanoCloudFencedRequestV1 = decode(request)?;
    host.cloud_host()?.cloud.source_access(request).await
}

/// Server answer by confirmed sources only: no model, 0 credits, explicit consent.
#[tauri::command]
pub async fn nano_cloud_sources_answer_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<SourceBundle> {
    let request: SourceQuestionRequest = decode(request)?;
    host.cloud_host()?.cloud.source_answer(request).await
}

/// Re-check a shown bundle by its coordinates and context key.
#[tauri::command]
pub async fn nano_cloud_sources_verify_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<SourceAccess> {
    let request: SourceVerifyRequest = decode(request)?;
    host.cloud_host()?.cloud.source_verify(request).await
}

/// Open one source of the shown bundle with a fresh rights check.
#[tauri::command]
pub async fn nano_cloud_sources_open_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Answer<VerifiedSource> {
    let request: SourceOpenRequest = decode(request)?;
    host.cloud_host()?.cloud.source_open(request).await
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

    #[test]
    fn mark_ipc_is_a_closed_shape_without_owner_or_url() {
        let fence = json!({"location":"cloud","accountGeneration":1});
        let read = json!({"fence":fence,"id":"synthetic","version":2,"revision":1});
        assert!(decode::<BookmarkRequest>(Some(read.clone())).is_ok());
        let mut stray = read.clone();
        stray["position"] = json!(3);
        assert!(decode::<BookmarkRequest>(Some(stray)).is_err());
        let mut save = read;
        save["position"] = json!(3);
        save["stamp"] = json!("synthetic");
        assert!(decode::<MarkRequest>(Some(save.clone())).is_ok());
        for (key, value) in [
            ("ownerId", json!(83)),
            ("url", json!("https://example.invalid")),
            ("channel", json!("web/1")),
        ] {
            let mut extra = save.clone();
            extra[key] = value;
            assert!(decode::<MarkRequest>(Some(extra)).is_err());
        }
        save["position"] = json!(-1);
        assert!(decode::<MarkRequest>(Some(save)).is_err());
    }

    #[test]
    fn work_case_ipc_is_closed_and_rejects_paths_and_forged_metadata() {
        let fence = json!({"location":"cloud","accountGeneration":1});
        let create = json!({
            "fence": fence,
            "requestId": "11111111-1111-1111-1111-111111111111",
            "deskVersion": 3,
            "title": "Supply terms",
            "scope": "department",
            "message": "Initial note"
        });
        assert!(decode::<WorkCreateRequest>(Some(create.clone())).is_ok());
        for key in [
            "originKind",
            "entryKind",
            "authorId",
            "ownerId",
            "state",
            "published",
            "path",
            "payer",
            "workspaceId",
        ] {
            let mut extra = create.clone();
            extra[key] = json!("forbidden");
            assert!(decode::<WorkCreateRequest>(Some(extra)).is_err());
        }
        let save = json!({
            "fence": fence,
            "id": "11111111-1111-1111-1111-111111111111",
            "materialId": "22222222-2222-2222-2222-222222222222",
            "version": 2,
            "sha256": "a".repeat(64)
        });
        assert!(decode::<WorkSaveMaterialRequest>(Some(save.clone())).is_ok());
        let mut bad_save = save;
        bad_save["path"] = json!("evil.exe");
        assert!(decode::<WorkSaveMaterialRequest>(Some(bad_save)).is_err());
    }
}
