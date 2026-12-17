use super::catalog::{NanoCloudSendAgentRequestV1, NanoCloudSkillsRequestV1};
use super::*;
use NanoCloudErrorCodeV1 as Code;

pub(super) fn catalogs(server: &FakeNano) {
    server.state().cloud.as_mut().expect("cloud").context["families"] = json!([
        {"id":"conversations","version":1}, {"id":"conversations","version":2},
        {"id":"personas","version":1}, {"id":"skills","version":1}, {"id":"automation","version":1}
    ]);
}

#[tokio::test]
async fn catalog_projection_is_opt_in_and_profile_bound() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    assert_eq!(
        cloud
            .agents(fenced(&fence))
            .await
            .err()
            .expect("not advertised")
            .code,
        Code::FeatureUnavailable
    );
    assert_eq!(
        cloud
            .tasks(fenced(&fence))
            .await
            .err()
            .expect("not advertised")
            .code,
        Code::FeatureUnavailable
    );
    assert_eq!(cloud_calls(&server).len(), before);

    server.state().cloud.as_mut().expect("cloud").context["families"] = json!([
        {"id":"conversations","version":1}, {"id":"skills","version":1}
    ]);
    let fence = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    assert_eq!(
        cloud
            .skills(NanoCloudSkillsRequestV1 { fence, agent_id: 9 })
            .await
            .err()
            .expect("no personas")
            .code,
        Code::FeatureUnavailable
    );
    assert_eq!(cloud_calls(&server).len(), before);
    catalogs(&server);
    let fence = open_location(&cloud).await;
    answer(
        &server,
        "agents",
        200,
        json!({"agents":[{"id":0,"name":"Нано"},{"id":9,"name":"Редактор","prompt":"private"}]}),
    );
    let response = to_value(cloud.agents(fenced(&fence)).await.expect("agents"));
    assert_eq!(response["fence"], to_value(&fence));
    assert_eq!(response["items"][1], json!({"id":9,"name":"Редактор"}));
    answer(
        &server,
        "skills",
        200,
        json!({"skills":[{"name":"Search","content":"private"}]}),
    );
    let skills = to_value(
        cloud
            .skills(NanoCloudSkillsRequestV1 {
                fence: fence.clone(),
                agent_id: 9,
            })
            .await
            .expect("skills"),
    );
    assert!(skills["items"][0].get("content").is_none());
    assert!(
        cloud_calls(&server)
            .last()
            .unwrap()
            .uri
            .ends_with("/catalog/agents/9/skills")
    );

    answer(
        &server,
        "tasks",
        200,
        json!({"tasks":[{"id":3,"title":"Draft","state":"Running","createdAtUtc":"2026-12-17T00:00:00Z","description":"private"}]}),
    );
    let tasks = to_value(cloud.tasks(fenced(&fence)).await.expect("tasks"));
    assert!(tasks["items"][0].get("description").is_none());
    answer(
        &server,
        "schedules",
        200,
        json!({"schedules":[{"id":"draft","name":"Digest","scheduleKind":"once","enabled":true,"state":"scheduled","prompt":"private"}]}),
    );
    let jobs = to_value(cloud.schedules(fenced(&fence)).await.expect("schedules"));
    assert!(jobs["items"][0].get("prompt").is_none());
    answer(
        &server,
        "agents",
        200,
        json!({"agents":[{"id":0,"name":"A"},{"id":0,"name":"B"}]}),
    );
    assert_eq!(
        cloud
            .agents(fenced(&fence))
            .await
            .err()
            .expect("duplicate")
            .code,
        Code::UnsupportedServer
    );
    answer(&server, "agents", 200, json!(false));
    assert_eq!(
        cloud
            .agents(fenced(&fence))
            .await
            .err()
            .expect("malformed")
            .code,
        Code::UnsupportedServer
    );
    answer(
        &server,
        "tasks",
        409,
        json!({"error":{"code":"profile_changed"}}),
    );
    assert_eq!(
        cloud
            .tasks(fenced(&fence))
            .await
            .err()
            .expect("changed")
            .code,
        Code::StaleFence
    );
    assert_eq!(
        cloud
            .schedules(fenced(&fence))
            .await
            .err()
            .expect("stale")
            .code,
        Code::StaleFence
    );
}

#[tokio::test]
async fn extra_agent_is_explicit_new_chat_only_and_keeps_the_original_send_protocol() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    let turn = send_request(&fence);
    assert_eq!(
        cloud
            .send_agent(NanoCloudSendAgentRequestV1 { agent_id: 9, turn })
            .await
            .expect_err("no family")
            .code,
        Code::FeatureUnavailable
    );
    assert_eq!(cloud_calls(&server).len(), before);

    catalogs(&server);
    let fence = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    for (agent_id, session_id) in [(0, None), (-1, None), (9, Some(SESSION.to_owned()))] {
        let mut turn = send_request(&fence);
        turn.session_id = session_id;
        assert_eq!(
            cloud
                .send_agent(NanoCloudSendAgentRequestV1 { agent_id, turn })
                .await
                .expect_err("invalid")
                .code,
            Code::Invalid
        );
    }
    assert_eq!(cloud_calls(&server).len(), before);
    let turn = send_request(&fence);
    let sent = turn.client_message_id.clone();
    push_stream(
        &server,
        CloudStream::Refuse(
            409,
            json!({"error":{"code":"message_answered"},"sessionId":SESSION}),
        ),
    );
    let response = to_value(
        cloud
            .send_agent(NanoCloudSendAgentRequestV1 { agent_id: 9, turn })
            .await
            .expect("old answer"),
    );
    assert_eq!(response["sessionId"], SESSION);
    let requests = cloud_calls(&server);
    let last = requests.last().unwrap();
    assert!(last.uri.ends_with("/catalog/agents/9/chat/stream"));
    assert_eq!(
        serde_json::from_slice::<Value>(&last.body).unwrap()["clientMessageId"],
        sent
    );
    assert_eq!(requests.len(), before + 1);
    let admitted = cloud.admit(&fence).unwrap();
    assert!(
        cloud
            .chat_url(&admitted, Some(9), None, "with-attachments")
            .unwrap()
            .path()
            .ends_with("/catalog/agents/9/chat/with-attachments")
    );
    assert!(
        cloud
            .chat_url(&admitted, None, None, "stream")
            .unwrap()
            .path()
            .ends_with("/cloud/chat/stream")
    );
}
