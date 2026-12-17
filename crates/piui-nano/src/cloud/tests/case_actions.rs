use super::business::NanoCloudCaseRequestV1;
use super::business_v2::*;
use super::*;
use sha2::{Digest, Sha256};

const ID: &str = "703e9189-b216-483e-a349-54bccadca04c";
const REQ: &str = "6be19b15-4bed-4aa7-a01e-abcd38d5b9ec";
const FILE: &str = "7cbd1a03-195a-4d34-9701-a2158132af3e";

fn enable(server: &FakeNano) {
    server.state().cloud.as_mut().expect("cloud").context["families"] = json!([
        {"id":"conversations","version":1},{"id":"business","version":1},{"id":"business","version":2}]);
}

fn view() -> Value {
    json!({"card":{"id":ID,"title":"Synthetic","version":1,"revision":1,"state":"review",
        "updatedAtUtc":"2026-12-16T10:00:00Z","canDecide":true,"independent":false},
        "history":[{"version":1,"atUtc":"2026-12-16T10:00:00Z","action":"draft-ready","revision":1,
        "note":"Visible","actorId":83}],"summary":{"billed":25.01,"verifiedBilled":25.01,"expected":20,
        "difference":5.01,"unresolved":0,"currency":"RUB"},"files":[],"question":"Approve?",
        "decisionId":FILE,"deskVersion":7,"actions":["approve","comment","unrecognized","stop"],"credits":0,
        "rows":[{"reference":"1","status":"over","service":"delivery","date":"2026-12-14","quantity":1,
        "billed":25.01,"rate":20,"expected":20,"difference":5.01}]})
}

fn current(fence: &NanoCloudHostFenceV1) -> NanoCloudCaseRequestV1 {
    NanoCloudCaseRequestV1 {
        fence: fence.clone(),
        id: ID.to_owned(),
    }
}

fn command(fence: &NanoCloudHostFenceV1, value: Value) -> PostRequest {
    serde_json::from_value(json!({"fence":fence,"command":value})).expect("typed IPC")
}

#[tokio::test]
async fn business_requires_both_grants_and_checks_the_cursor_and_identity() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    assert!(cloud.case_desk(fenced(&fence)).await.is_err());
    assert_eq!(before, cloud_calls(&server).len());
    enable(&server);
    let fence = open_location(&cloud).await;
    answer(
        &server,
        "desk",
        200,
        json!({"deskVersion":7,"canCreate":true,"canUseDepartment":false,"cases":[view()["card"]]}),
    );
    assert!(
        cloud
            .case_desk(fenced(&fence))
            .await
            .expect("desk")
            .data
            .can_create
    );
    answer(&server, "view", 200, view());
    let page = to_value(cloud.case_view(current(&fence)).await.expect("view"));
    assert_eq!(page["data"]["rows"][0]["billed"], "25.01");
    assert_eq!(page["data"]["credits"], "0");
    assert_eq!(page["data"]["actions"], json!(["approve", "comment"]));
    assert!(page["data"]["history"][0].get("actorId").is_none());
    let request = || ChangesRequest {
        fence: fence.clone(),
        id: ID.to_owned(),
        after: 1,
        revision: 1,
        desk_version: 7,
    };
    let mut change = json!({"caseId":ID,"afterVersion":1,"version":2,"revision":1,"deskVersion":7,
        "reload":false,"entries":[{"version":2,"revision":1,"action":"comment","atUtc":"2026-12-16T10:05:00Z","note":"Hi"}]});
    answer(&server, "changes", 200, change.clone());
    cloud.case_changes(request()).await.expect("continuous");
    change["entries"][0]["action"] = json!("transfer");
    answer(&server, "changes", 200, change);
    assert!(cloud.case_changes(request()).await.is_err());
    answer(
        &server,
        "sources",
        200,
        json!({"caseId":ID,"version":1,"revision":1,
        "invoice":{"position":1,"fact":{"service":"delivery","from":"2026-12-14","reference":"1","quantity":1,"billed":25.01}},
        "tariffs":[{"position":3,"fact":{"service":"delivery","from":"2026-01-01","rate":20}}]}),
    );
    let query = |position| SourcesRequest {
        fence: fence.clone(),
        id: ID.to_owned(),
        version: 1,
        position,
    };
    cloud
        .case_sources(query(1))
        .await
        .expect("original position");
    assert!(cloud.case_sources(query(2)).await.is_err());
    answer(
        &server,
        "view",
        404,
        json!({"error":{"code":"case_not_found"}}),
    );
    assert!(cloud.case_view(current(&fence)).await.is_err());
    assert!(cloud.case_desk(fenced(&fence)).await.is_ok());
}

#[tokio::test]
async fn business_unknown_outcome_is_checked_without_a_second_post() {
    let (server, _account, cloud) = cloud_server().await;
    enable(&server);
    let fence = open_location(&cloud).await;
    let payload = json!({"action":"approve","requestId":REQ,"deskVersion":7,"id":ID,"version":1,"decisionId":FILE});
    answer(
        &server,
        "action",
        200,
        json!({"requestId":FILE,"caseId":ID,"version":2,"state":"approved"}),
    );
    assert!(matches!(
        cloud.post_case(command(&fence, payload)).await,
        Err(CaseError::Case {
            code: CaseIssue::Unconfirmed
        })
    ));
    let read = || ReceiptRequest {
        fence: fence.clone(),
        request_id: REQ.to_owned(),
    };
    assert!(cloud.case_receipt(read()).await.is_err());
    answer(
        &server,
        "receipt",
        200,
        json!({"requestId":REQ,"caseId":ID,"version":2,"state":"approved","receiptId":FILE}),
    );
    cloud.case_receipt(read()).await.expect("matched");
    let posts: Vec<_> = cloud_calls(&server)
        .into_iter()
        .filter(|c| c.method == Method::POST)
        .collect();
    assert_eq!(posts.len(), 1);
    assert!(
        posts[0]
            .uri
            .ends_with(&format!("/business/cases/{ID}/actions"))
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&posts[0].body).expect("wire"),
        json!({
        "action":"approve","requestId":REQ,"deskVersion":7,"version":1,"decisionId":FILE})
    );
}

#[tokio::test]
async fn business_csv_paths_never_cross_ipc_and_changed_files_cannot_be_posted() {
    let (server, _account, cloud) = cloud_server().await;
    enable(&server);
    let fence = open_location(&cloud).await;
    let dir = tempfile::tempdir().expect("private");
    let pick = |table| {
        cloud
            .prepare_case_pick(PickRequest {
                fence: fence.clone(),
                table,
            })
            .expect("admitted")
    };
    let mut handles = vec![];
    for (table, name) in [(Table::Tariffs, "one.csv"), (Table::Invoices, "two.csv")] {
        let path = dir.path().join(name);
        std::fs::write(&path, format!("\u{feff}Synthetic {name}")).expect("write CSV");
        let picked = cloud
            .complete_case_pick(pick(table), Some(path))
            .await
            .expect("pick")
            .data
            .expect("handle");
        assert_eq!(picked.name, name);
        handles.push(picked.handle);
    }
    let post = || {
        command(
            &fence,
            json!({"action":"create","requestId":REQ,"deskVersion":7,"title":"Case","scope":"restricted",
        "inputs":{"tariffs":handles[0],"invoices":handles[1]}}),
        )
    };
    answer(&server, "create", 502, json!({"error":{"code":"internal"}}));
    let before = cloud_calls(&server).len();
    assert!(matches!(
        cloud.post_case(post()).await,
        Err(CaseError::Case {
            code: CaseIssue::Unconfirmed
        })
    ));
    assert_eq!(cloud_calls(&server).len(), before + 1);
    answer(
        &server,
        "create",
        200,
        json!({"requestId":REQ,"caseId":ID,"version":1,"state":"queued"}),
    );
    cloud.post_case(post()).await.expect("create");
    let calls = cloud_calls(&server);
    let body: Value = serde_json::from_slice(&calls.last().expect("sent").body).expect("json");
    assert_eq!(body["inputs"]["tariffs"], "Synthetic one.csv");
    std::fs::write(dir.path().join("two.csv"), "replacement").expect("edit");
    assert!(cloud.post_case(post()).await.is_err());
    cloud.release_rich_document();
    assert!(cloud.post_case(post()).await.is_err());
    assert_eq!(calls.len(), cloud_calls(&server).len());
}

#[tokio::test]
async fn business_corrupt_download_keeps_original_file() {
    let (server, _account, cloud) = cloud_server().await;
    enable(&server);
    let fence = open_location(&cloud).await;
    let dir = tempfile::tempdir().expect("private");
    let path = dir.path().join("out.csv");
    std::fs::write(&path, "original").expect("write");
    let hash = format!("{:x}", Sha256::digest(b"valid"));
    let mut page = view();
    page["files"] = json!([{"id":FILE,"sha256":hash,"revision":1,"kind":"tariffs","name":"file.csv","atUtc":"2026-12-16T10:00:00Z"}]);
    answer(&server, "view", 200, page);
    for bytes in ["corrupt", "valid"] {
        push_stream(
            &server,
            CloudStream::Raw {
                accepted: false,
                status: 200,
                content_type: "text/csv; charset=utf-8",
                body: Bytes::from_static(bytes.as_bytes()),
            },
        );
        let ticket = cloud
            .prepare_case_save(SaveRequest {
                fence: fence.clone(),
                id: ID.to_owned(),
                file_id: FILE.to_owned(),
                version: 1,
                sha256: hash.clone(),
            })
            .await
            .expect("authorized");
        let saved = cloud.complete_case_save(ticket, Some(path.clone())).await;
        assert_eq!(saved.is_ok(), bytes == "valid");
        assert_eq!(std::fs::read_dir(dir.path()).expect("directory").count(), 1);
        assert_eq!(
            std::fs::read_to_string(&path).expect("read"),
            if bytes == "valid" {
                "valid"
            } else {
                "original"
            }
        );
    }
}
