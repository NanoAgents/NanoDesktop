use super::business::{
    NanoCloudAssistantDestinationV1 as Assistant, NanoCloudAssistantRequestV1,
    NanoCloudCaseRequestV1, NanoCloudTargetKindV1, NanoCloudTargetRequestV1,
};
use super::*;
use NanoCloudErrorCodeV1 as Code;

const ID: &str = "12345678-1234-4abc-8877-123456789abc";

fn business(server: &FakeNano) {
    server.state().cloud.as_mut().expect("cloud").context["families"] =
        json!([{"id":"conversations","version":1},{"id":"business","version":1}]);
}

fn card() -> Value {
    json!({"id":ID,"title":"Synthetic","version":1,"revision":2,"state":"running",
        "updatedAtUtc":"2026-12-16T10:00:00Z","canDecide":true,"independent":false,
        "note":"must remain private"})
}

fn case(fence: &NanoCloudHostFenceV1) -> NanoCloudCaseRequestV1 {
    NanoCloudCaseRequestV1 {
        fence: fence.clone(),
        id: ID.to_owned(),
    }
}

fn target(fence: &NanoCloudHostFenceV1, id: &str) -> NanoCloudTargetRequestV1 {
    NanoCloudTargetRequestV1 {
        fence: fence.clone(),
        kind: NanoCloudTargetKindV1::Business,
        id: id.to_owned(),
    }
}

#[tokio::test]
async fn employee_cases_are_opt_in_projected_and_fenced() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    assert_eq!(
        cloud
            .cases(fenced(&fence))
            .await
            .err()
            .expect("hidden")
            .code,
        Code::FeatureUnavailable
    );
    assert_eq!(cloud_calls(&server).len(), before);
    business(&server);
    let fence = open_location(&cloud).await;
    answer(&server, "cases", 200, json!({"cases":[card()]}));
    let list = to_value(cloud.cases(fenced(&fence)).await.expect("list"));
    assert_eq!(list["cases"][0]["id"], ID);
    assert!(list["cases"][0].get("note").is_none());
    answer(
        &server,
        "case",
        200,
        json!({"card":card(),"history":[],"files":[],
        "summary":{"billed":250.25,"verifiedBilled":75,"expected":80,"difference":-5,"unresolved":0,"currency":"RUB"}}),
    );
    let detail = to_value(cloud.case_detail(case(&fence)).await.expect("detail"));
    assert_eq!(detail["detail"]["summary"]["billed"], "250.25");
    assert_eq!(detail["detail"]["summary"]["difference"], "-5");
    for (status, code, expected) in [
        (404, "case_not_found", Code::NotFound),
        (409, "case_conflict", Code::Invalid),
    ] {
        answer(&server, "case", status, json!({"error":{"code":code}}));
        assert_eq!(
            cloud
                .case_detail(case(&fence))
                .await
                .err()
                .expect("revoked case")
                .code,
            expected
        );
        assert!(cloud.cases(fenced(&fence)).await.is_ok());
    }
    answer(
        &server,
        "case",
        404,
        json!({"error":{"code":"workspace_not_found"}}),
    );
    assert_eq!(
        cloud
            .case_detail(case(&fence))
            .await
            .err()
            .expect("revoked workspace")
            .code,
        Code::WorkspaceNotFound
    );
    assert_eq!(
        cloud
            .conversations(fenced(&fence))
            .await
            .expect_err("stale")
            .code,
        Code::StaleFence
    );
}

#[tokio::test]
async fn sso_link_is_one_confirmed_destination_on_the_device_origin() {
    let (server, _account, cloud) = cloud_server().await;
    business(&server);
    let fence = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    assert!(
        cloud
            .target_ticket(target(&fence, "../../other"))
            .await
            .is_err()
    );
    assert_eq!(cloud_calls(&server).len(), before);
    let url = format!("{}/api/hermes/sso/desktop?code=synthetic", server.origin);
    let expected = format!("business/{ID}");
    let owner = cloud.admit(&fence).expect("active owner");
    let workspace = &owner.custody.workspace;
    let profile = &owner.profile;
    for response in [
        json!({"url":url,"expiresAt":"later"}),
        json!({"url":url,"expiresAt":"later","target":expected}),
        json!({"url":url,"expiresAt":"later","target":expected,"workspaceId":"ws_other","profileId":profile}),
        json!({"url":url,"expiresAt":"later","target":expected,"workspaceId":workspace,"profileId":"prf_999"}),
        json!({"url":url,"expiresAt":"later","target":"business/another","workspaceId":workspace,"profileId":profile}),
        json!({"url":format!("{url}&next=/evil"),"expiresAt":"later","target":expected,"workspaceId":workspace,"profileId":profile}),
        json!({"url":"https://invalid.example/api/hermes/sso/desktop?code=test","expiresAt":"later","target":expected,"workspaceId":workspace,"profileId":profile}),
    ] {
        answer(&server, "launch", 200, response);
        assert!(cloud.target_ticket(target(&fence, ID)).await.is_err());
    }
    answer(
        &server,
        "launch",
        200,
        json!({"url":url,"expiresAt":"later","target":expected,"workspaceId":workspace,"profileId":profile}),
    );
    let ticket = cloud
        .target_ticket(target(&fence, ID))
        .await
        .expect("ticket");
    assert_eq!(
        cloud_calls(&server).last().expect("request").target,
        expected
    );
    assert!(ticket.current());
    let transfer = "ctr_AAECAwQFBgcICQoLDA0ODw";
    answer(
        &server,
        "launch",
        200,
        json!({"url":url,"expiresAt":"later","target":format!("context/{transfer}"),"workspaceId":workspace,"profileId":profile}),
    );
    let transfer_ticket = cloud
        .target_ticket(NanoCloudTargetRequestV1 {
            fence: fence.clone(),
            kind: NanoCloudTargetKindV1::Context,
            id: transfer.to_owned(),
        })
        .await
        .expect("transfer ticket");
    assert!(transfer_ticket.current());
    server.state().cloud.as_mut().expect("cloud").context["profileId"] = json!("prf_987");
    assert_eq!(
        cloud
            .target_ticket(target(&fence, ID))
            .await
            .err()
            .expect("profile changed")
            .code,
        Code::StaleFence
    );
    assert!(ticket.url().is_none());
    assert!(transfer_ticket.url().is_none());
}

#[tokio::test]
async fn business_sections_require_current_membership_and_the_exact_section() {
    use super::business::{
        NanoCloudBusinessSectionRequestV1 as Request, NanoCloudBusinessSectionV1 as Section,
    };
    let (server, _account, cloud) = cloud_server().await;
    business(&server);
    let old = open_location(&cloud).await;
    for invalid in [
        json!({"fence":to_value(&old),"destination":"business/people"}),
        json!({"fence":to_value(&old),"destination":"usage","profileId":"prf_1"}),
        json!({"fence":to_value(&old),"destination":"audit","url":"https://invalid.example/"}),
    ] {
        assert!(serde_json::from_value::<Request>(invalid).is_err());
    }
    let request = |fence: &NanoCloudHostFenceV1, destination| Request {
        fence: fence.clone(),
        destination,
    };
    let denied = |request| cloud.business_section_ticket(request);
    let before = cloud_calls(&server).len();
    assert_eq!(
        denied(request(&old, Section::People))
            .await
            .err()
            .unwrap()
            .code,
        Code::FeatureUnavailable
    );
    assert_eq!(cloud_calls(&server).len(), before);
    server.state().cloud.as_mut().unwrap().context["families"] =
        json!([{"id":"conversations","version":1},{"id":"businesspeople","version":1}]);
    let orphan = open_location(&cloud).await;
    assert_eq!(
        denied(request(&orphan, Section::People))
            .await
            .err()
            .unwrap()
            .code,
        Code::FeatureUnavailable
    );

    for (family, route, destination, other) in [
        (
            "businesspeople",
            "business/people",
            Section::People,
            Section::Usage,
        ),
        (
            "businessusage",
            "business/usage",
            Section::Usage,
            Section::People,
        ),
        (
            "businessdevices",
            "business/devices",
            Section::Devices,
            Section::Audit,
        ),
        (
            "businessaudit",
            "business/audit",
            Section::Audit,
            Section::Devices,
        ),
    ] {
        business(&server);
        server.state().cloud.as_mut().unwrap().context["families"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":family,"version":1}));
        let fence = open_location(&cloud).await;
        let owner = cloud.admit(&fence).unwrap();
        let before = cloud_calls(&server).len();
        assert_eq!(
            denied(request(&fence, other)).await.err().unwrap().code,
            Code::FeatureUnavailable
        );
        assert_eq!(cloud_calls(&server).len(), before);
        answer(
            &server,
            "launch",
            200,
            json!({
                "url":format!("{}/api/hermes/sso/desktop?code=synthetic", server.origin),
                "expiresAt":"later","target":route,"workspaceId":owner.custody.workspace,"profileId":owner.profile
            }),
        );
        let ticket = cloud
            .business_section_ticket(request(&fence, destination))
            .await
            .unwrap();
        assert_eq!(cloud_calls(&server).last().unwrap().target, route);
        assert!(ticket.url().is_some());
        business(&server);
        open_location(&cloud).await;
        assert!(ticket.url().is_none());
    }
}

#[tokio::test]
async fn assistant_launch_requires_its_own_grant_and_exact_confirmation() {
    let (server, _account, cloud) = cloud_server().await;
    for (family, expected, allowed, refused) in [
        (
            "assistantcreate",
            "assistant/new",
            Assistant::New,
            Assistant::Department,
        ),
        (
            "departmentassistants",
            "business/assistants",
            Assistant::Department,
            Assistant::New,
        ),
    ] {
        server.state().cloud.as_mut().expect("cloud").context["families"] =
            json!([{"id":"conversations","version":1},{"id":family,"version":1}]);
        let fence = open_location(&cloud).await;
        let request = |destination| NanoCloudAssistantRequestV1 {
            fence: fence.clone(),
            destination,
        };
        let before = cloud_calls(&server).len();
        assert_eq!(
            cloud
                .assistant_ticket(request(refused))
                .await
                .err()
                .expect("missing grant")
                .code,
            Code::FeatureUnavailable
        );
        assert_eq!(cloud_calls(&server).len(), before);
        let owner = cloud.admit(&fence).expect("current owner");
        answer(
            &server,
            "launch",
            200,
            json!({
                "url":format!("{}/api/hermes/sso/desktop?code=synthetic", server.origin),
                "expiresAt":"later", "target":expected,
                "workspaceId":owner.custody.workspace, "profileId":owner.profile
            }),
        );
        let ticket = cloud
            .assistant_ticket(request(allowed))
            .await
            .expect("allowed destination");
        assert_eq!(
            cloud_calls(&server).last().expect("launch").target,
            expected
        );
        assert!(ticket.url().is_some());
        business(&server);
        open_location(&cloud).await;
        assert!(ticket.url().is_none());
    }
    let fence = open_location(&cloud).await;
    assert_eq!(
        cloud
            .assistant_ticket(NanoCloudAssistantRequestV1 {
                fence,
                destination: Assistant::New
            })
            .await
            .err()
            .expect("business alone cannot grant creation")
            .code,
        Code::FeatureUnavailable
    );
}

#[tokio::test]
async fn work_catalog_pages_require_current_grants_and_an_exact_destination() {
    use super::business::{
        NanoCloudCatalogDestinationV1 as Page, NanoCloudCatalogRequestV1 as Request,
    };
    let (server, _account, cloud) = cloud_server().await;
    catalog_lists::catalogs(&server);
    let old = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    for destination in [Page::Tasks, Page::Skills, Page::Schedule, Page::Graphs] {
        assert_eq!(
            cloud
                .catalog_ticket(Request {
                    fence: old.clone(),
                    destination
                })
                .await
                .err()
                .unwrap()
                .code,
            Code::FeatureUnavailable
        );
    }
    assert_eq!(cloud_calls(&server).len(), before);
    server.state().cloud.as_mut().unwrap().context["families"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"workcatalog","version":1}));
    let base = open_location(&cloud).await;
    assert_eq!(
        cloud
            .catalog_ticket(Request {
                fence: base.clone(),
                destination: Page::Graphs
            })
            .await
            .err()
            .unwrap()
            .code,
        Code::FeatureUnavailable
    );
    let malformed = json!({"fence":to_value(&base),"destination":"tasks/1?run=true"});
    assert!(serde_json::from_value::<Request>(malformed).is_err());
    server.state().cloud.as_mut().unwrap().context["families"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"automation","version":2}));
    let fence = open_location(&cloud).await;
    let owner = cloud.admit(&fence).unwrap();
    for (destination, target) in [
        (Page::Skills, "skills"),
        (Page::Tasks, "tasks"),
        (Page::Schedule, "schedule"),
        (Page::Graphs, "graphs"),
    ] {
        answer(
            &server,
            "launch",
            200,
            json!({
                "url": format!("{}/api/hermes/sso/desktop?code=synthetic",server.origin),
                "expiresAt":"later","target":target,"workspaceId":owner.custody.workspace,"profileId":owner.profile
            }),
        );
        let ticket = cloud
            .catalog_ticket(Request {
                fence: fence.clone(),
                destination,
            })
            .await
            .unwrap();
        assert!(ticket.url().is_some());
        assert_eq!(cloud_calls(&server).last().unwrap().target, target);
    }
    answer(
        &server,
        "launch",
        200,
        json!({
            "url":format!("{}/api/hermes/sso/desktop?code=synthetic",server.origin),
            "expiresAt":"later","target":"graphs","workspaceId":owner.custody.workspace,"profileId":owner.profile
        }),
    );
    assert_eq!(
        cloud
            .catalog_ticket(Request {
                fence,
                destination: Page::Tasks
            })
            .await
            .err()
            .unwrap()
            .code,
        Code::UnsupportedServer
    );
}

#[tokio::test]
async fn old_context_cannot_reopen_a_revoked_workspace() {
    let (server, _account, cloud) = cloud_server().await;
    business(&server);
    let fence = open_location(&cloud).await;
    let held = custody::hold(&server, "context");
    let pending = {
        let cloud = cloud.clone();
        tokio::spawn(async move { cloud.context_v2().await })
    };
    held.arrived.notified().await;
    answer(
        &server,
        "cases",
        404,
        json!({"error":{"code":"workspace_not_found"}}),
    );
    assert!(cloud.cases(fenced(&fence)).await.is_err());
    held.release.notify_one();
    assert_eq!(
        pending
            .await
            .expect("task")
            .expect_err("stale context")
            .code,
        Code::StaleFence
    );
    assert_eq!(
        cloud
            .conversations(fenced(&fence))
            .await
            .expect_err("stale")
            .code,
        Code::StaleFence
    );
}

#[test]
fn native_report_does_not_round_a_currency_value() {
    let summary: business::NanoCloudCaseSummaryV1 = serde_json::from_str(
        r#"{"billed":9007199254740991.01,"verifiedBilled":1.00,"expected":0,"difference":-0.01,"unresolved":1,"currency":"RUB"}"#).expect("report");
    assert_eq!(summary.billed, "9007199254740991.01");
    assert_eq!(summary.verified_billed, "1.00");
}
