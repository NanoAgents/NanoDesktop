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
async fn work_catalog_outcomes_are_optional_and_never_infer_graph_access() {
    let (server, _account, cloud) = cloud_server().await;
    catalogs(&server);
    let old = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    assert_eq!(
        cloud.schedules_v3(fenced(&old)).await.err().unwrap().code,
        Code::FeatureUnavailable
    );
    assert_eq!(cloud_calls(&server).len(), before);
    let reply = json!({
        "schedules":[
            {"id":"a","name":"Digest","scheduleKind":"once","enabled":false,"state":"paused",
             "lastRunFailed":true,"lastError":"private","prompt":"private"},
            {"id":"b","name":"Digest","scheduleKind":"once","enabled":true,"state":"scheduled","lastRunFailed":false},
            {"id":"c","name":"Digest","scheduleKind":"once","enabled":true,"state":"scheduled","lastStatus":"private"}
        ],
        "graphSchedules":[]
    });
    answer(&server, "schedules", 200, reply.clone());
    let legacy = to_value(cloud.schedules(fenced(&old)).await.unwrap());
    assert!(legacy["items"][0].get("lastRunFailed").is_none());
    assert!(!legacy.to_string().contains("private"));

    for graphs in [false, true] {
        let pair = if graphs {
            json!({"id":"automation","version":2})
        } else {
            json!({"id":"workcatalog","version":1})
        };
        server.state().cloud.as_mut().unwrap().context["families"]
            .as_array_mut()
            .unwrap()
            .push(pair);
        let fence = open_location(&cloud).await;
        answer(&server, "schedules", 200, reply.clone());
        let result = to_value(cloud.schedules_v3(fenced(&fence)).await.unwrap());
        assert_eq!(result["protocol"], 3);
        assert_eq!(result["items"][0]["state"], "paused");
        assert_eq!(result["items"][0]["lastRunFailed"], true);
        assert_eq!(result["items"][1]["lastRunFailed"], false);
        assert_eq!(result["items"][2].get("lastRunFailed"), Some(&Value::Null));
        assert_eq!(result["graphSchedules"].is_array(), graphs);
        assert!(!result.to_string().contains("private"));
        assert!(
            cloud_calls(&server)
                .last()
                .unwrap()
                .uri
                .ends_with("/catalog/schedules?catalog=3")
        );
        if graphs {
            answer(&server, "schedules", 200, reply.clone());
            assert_eq!(
                to_value(cloud.schedules_v2(fenced(&fence)).await.unwrap())["items"],
                legacy["items"]
            );
        }
    }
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
async fn graph_schedules_keep_runtime_jobs_and_require_an_authorized_v2_catalog() {
    let (server, _account, cloud) = cloud_server().await;
    server.state().cloud.as_mut().unwrap().context["families"] = json!([
        {"id":"conversations","version":1}, {"id":"automation","version":2}
    ]);
    let missing_base = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    assert_eq!(
        cloud
            .schedules_v2(fenced(&missing_base))
            .await
            .err()
            .unwrap()
            .code,
        Code::FeatureUnavailable
    );
    assert_eq!(cloud_calls(&server).len(), before);
    catalogs(&server);
    let v1 = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    assert_eq!(
        cloud.schedules_v2(fenced(&v1)).await.err().unwrap().code,
        Code::FeatureUnavailable
    );
    assert_eq!(cloud_calls(&server).len(), before);

    let job = json!({
        "id":"daily", "name":"Digest", "scheduleKind":"once", "enabled":true,
        "state":"scheduled", "prompt":"private"
    });
    let graph = json!({
        "source":"graph", "id":"bf0bb3ce-c528-4c40-8674-b295e62e9fba",
        "draftId":"cc5296d2-0cc0-4d95-a392-4c097253a5fa", "draftRevision":7,
        "name":"Digest", "enabled":true, "state":"scheduled", "scheduleKind":"interval",
        "intervalMinutes":30, "nextRunAt":"2026-12-17T16:30:00Z", "timeZone":"UTC",
        "prompt":"private", "inputs":{"private":true}, "result":"private", "target":"private"
    });
    let lists = json!({"schedules":[job],"graphSchedules":[graph]});
    answer(&server, "schedules", 200, lists.clone());
    let old = to_value(cloud.schedules(fenced(&v1)).await.unwrap());
    assert_eq!(old["protocol"], 1);
    assert!(old.get("graphSchedules").is_none());
    assert_eq!(old["items"].as_array().unwrap().len(), 1);

    server.state().cloud.as_mut().unwrap().context["families"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"automation","version":2}));
    let fence = open_location(&cloud).await;
    let before = cloud_calls(&server).len();
    answer(&server, "schedules", 200, lists);
    let current = to_value(cloud.schedules_v2(fenced(&fence)).await.unwrap());
    assert_eq!(cloud_calls(&server).len(), before + 1);
    assert_eq!(current["protocol"], 2);
    assert_eq!(current["fence"], to_value(&fence));
    assert_eq!(current["items"], old["items"]);
    assert_eq!(current["graphSchedules"][0]["draftRevision"], 7);
    assert_eq!(current["graphSchedules"][0]["id"], graph["id"]);
    assert_eq!(current["graphSchedules"][0]["draftId"], graph["draftId"]);
    assert_eq!(current["graphSchedules"][0]["lastRunAt"], Value::Null);
    assert!(!current.to_string().contains("private"));

    let mut once = graph.clone();
    once["scheduleKind"] = json!("once");
    once["intervalMinutes"] = Value::Null;
    once["runAt"] = json!("2026-12-17T16:30:00Z");
    for rows in [json!([]), json!([once])] {
        answer(
            &server,
            "schedules",
            200,
            json!({"schedules":[], "graphSchedules":rows}),
        );
        let full = to_value(cloud.schedules_v2(fenced(&fence)).await.unwrap());
        assert_eq!(
            full["graphSchedules"].as_array().unwrap().len(),
            rows.as_array().unwrap().len()
        );
    }

    let mut invalid = vec![json!([graph, graph]), Value::Null];
    for (key, value) in [
        ("id", json!("00000000-0000-0000-0000-000000000000")),
        ("draftId", json!("foreign")),
        ("draftRevision", json!(0)),
        ("nextRunAt", json!("2026-12-17T16:30:00")),
        ("state", json!("")),
        ("source", json!("runtime")),
        ("intervalMinutes", json!(0)),
        ("scheduleKind", json!("once")),
    ] {
        let mut row = graph.clone();
        row[key] = value;
        invalid.push(json!([row]));
    }
    for rows in invalid {
        answer(
            &server,
            "schedules",
            200,
            json!({"schedules":[job], "graphSchedules":rows}),
        );
        let partial = to_value(cloud.schedules_v2(fenced(&fence)).await.unwrap());
        assert_eq!(partial["items"], old["items"]);
        assert_eq!(partial.get("graphSchedules"), Some(&Value::Null));
    }
    answer(&server, "schedules", 200, json!({"schedules":[job]}));
    let partial = to_value(cloud.schedules_v2(fenced(&fence)).await.unwrap());
    assert_eq!(partial.get("graphSchedules"), Some(&Value::Null));
    answer(
        &server,
        "schedules",
        409,
        json!({"error":{"code":"profile_changed"}}),
    );
    assert_eq!(
        cloud.schedules_v2(fenced(&fence)).await.err().unwrap().code,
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
