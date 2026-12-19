//! Requests and their answers against the fake server: when a send's
//! acceptance is established, the required nullable members of a send, and
//! identifiers matched to their absolute end. Synthetic evidence only.

use super::*;

fn accepted(server: &FakeNano) -> Vec<String> {
    server
        .state()
        .cloud
        .as_ref()
        .expect("cloud facade")
        .accepted
        .clone()
}

fn envelope(code: &str) -> Value {
    json!({ "error": { "code": code, "message": "synthetic", "retryable": false } })
}

fn send_with(fence: &NanoCloudHostFenceV1, client_message_id: &str) -> NanoCloudSendRequestV1 {
    let mut request = send_request(fence);
    request.client_message_id = client_message_id.to_owned();
    request
}

/// The answer of a send as the fixture writes it: an outcome or `{ error }`.
fn send_answer(result: Answer<NanoCloudSendResult>) -> Value {
    match result {
        Ok(result) => {
            let mut value = to_value(&result.answer);
            let object = value.as_object_mut().expect("answer");
            object.remove("protocol");
            object.remove("fence");
            assert_eq!(result.stream.is_some(), object["outcome"] == "streaming");
            value
        }
        Err(error) => json!({ "error": error.code }),
    }
}

/// A fake answer of one `sendAcceptance` case.
fn acceptance_answer(case: &Value, accepted: bool) -> CloudStream {
    let status = u16::try_from(number(at(case, "status"))).expect("status");
    let (content_type, body) = match case.get("rawBody") {
        Some(raw) => (
            match text(at(case, "contentType")) {
                "text/html" => "text/html",
                _ => "text/plain",
            },
            Bytes::from(text(raw).to_owned()),
        ),
        None => match at(case, "body") {
            Value::Null => ("application/json", Bytes::new()),
            body => ("application/json", Bytes::from(body.to_string())),
        },
    };
    CloudStream::Raw {
        accepted,
        status,
        content_type,
        body,
    }
}

// ---------------------------------------------------------------------------
// 4. Send acceptance
// ---------------------------------------------------------------------------

#[tokio::test]
async fn stop_and_approval_answers_are_bound_to_the_requested_turn() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let answer_for_another_turn = json!({
        "turnId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sessionId":SESSION,
        "startedAtUtc":"2026-12-17T00:00:00Z","completedAtUtc":"2026-12-17T00:00:01Z",
        "outcome":"stopped","stopRequested":false
    });
    answer(&server, "stop", 202, answer_for_another_turn.clone());
    answer(&server, "approval", 200, answer_for_another_turn);
    assert_eq!(
        cloud
            .stop(stop_request(&fence))
            .await
            .expect_err("other turn")
            .code,
        NanoCloudErrorCodeV1::UnsupportedServer
    );
    assert_eq!(
        cloud
            .approval(approval_request(&fence))
            .await
            .expect_err("other turn")
            .code,
        NanoCloudErrorCodeV1::UnsupportedServer
    );
}

#[tokio::test]
async fn send_answers_follow_the_acceptance_vectors() {
    let f = fixture();
    let cases = list(at(at(&f, "sendAcceptance"), "cases"));
    let (server, _account, cloud) = cloud_server().await;
    let mut fence = open_location(&cloud).await;
    for (index, case) in cases.iter().enumerate() {
        let wanted = at(case, "answer");
        // A definite answer is a refusal the facade wrote before it accepted
        // anything; an unknown one may follow an accepted send.
        let interrupted = wanted == &json!({ "outcome": "interrupted" });
        push_stream(&server, acceptance_answer(case, interrupted));
        let before = calls_to(&server, "/cloud/chat/stream").len();
        let answered = send_answer(
            cloud
                .send(send_with(&fence, &format!("msg-acceptance_{index}")))
                .await,
        );
        assert_eq!(&answered, wanted, "{}", at(case, "case"));
        assert_eq!(
            calls_to(&server, "/cloud/chat/stream").len(),
            before + 1,
            "{}: sent once, never retried",
            at(case, "case")
        );
        if matches!(
            answered["error"].as_str(),
            Some("stale-fence" | "workspace-not-found" | "profile-unavailable")
        ) {
            // A changed owner ends the location. Its old fence stays rejected
            // even after another authorized context read succeeds; only the fresh
            // fence is admitted.
            assert_eq!(
                cloud.turns(fenced(&fence)).await.expect_err("stale").code,
                NanoCloudErrorCodeV1::StaleFence
            );
            let fresh = open_location(&cloud).await;
            assert_ne!(fresh, fence);
            assert_eq!(
                cloud
                    .turns(fenced(&fence))
                    .await
                    .expect_err("still stale")
                    .code,
                NanoCloudErrorCodeV1::StaleFence
            );
            fence = fresh;
        }
    }
}

#[tokio::test]
async fn a_send_accepted_behind_a_replaced_or_lost_answer_is_interrupted_and_runs_once() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    // The facade accepts the send and a proxy replaces its answer.
    push_stream(
        &server,
        CloudStream::Raw {
            accepted: true,
            status: 502,
            content_type: "text/html",
            body: Bytes::from_static(b"<html><body>502 Bad Gateway</body></html>"),
        },
    );
    let replaced = cloud
        .send(send_with(&fence, "msg-replaced"))
        .await
        .expect("an outcome, not a refusal");
    assert!(replaced.stream.is_none());
    assert_eq!(to_value(&replaced.answer)["outcome"], json!("interrupted"));
    assert_eq!(accepted(&server), vec!["msg-replaced"]);
    assert_eq!(
        calls_to(&server, "/cloud/chat/stream").len(),
        1,
        "the host does not retry"
    );

    // The user retries explicitly with the same clientMessageId: the server
    // still holds the turn and streams it from seq 1; nothing runs twice.
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Body(receiver));
    sender
        .send(Bytes::from(
            [
                turn_block(),
                Bytes::from(text_block(1) + &complete_block(2)),
            ]
            .concat(),
        ))
        .expect("chunk");
    let retried = cloud
        .send(send_with(&fence, "msg-replaced"))
        .await
        .expect("retry");
    let mut stream = retried.stream.expect("the same turn");
    assert_eq!(stream.turn_id(), TURN);
    assert_eq!(seq_of(stream.next().await.map(|event| event.frame)), 1);
    assert_eq!(accepted(&server), vec!["msg-replaced"], "one effect");

    // Accepted, then the connection is closed without an answer.
    push_stream(&server, CloudStream::Lost);
    let lost = cloud
        .send(send_with(&fence, "msg-lost"))
        .await
        .expect("an outcome, not a refusal");
    assert!(lost.stream.is_none());
    assert_eq!(to_value(&lost.answer)["outcome"], json!("interrupted"));

    // A typed failure written after the facade accepted the send.
    push_stream(
        &server,
        CloudStream::Raw {
            accepted: true,
            status: 500,
            content_type: "application/json",
            body: Bytes::from(envelope("internal").to_string()),
        },
    );
    let failed = cloud
        .send(send_with(&fence, "msg-failed"))
        .await
        .expect("an outcome, not a refusal");
    assert_eq!(to_value(&failed.answer)["outcome"], json!("interrupted"));
    assert_eq!(
        accepted(&server),
        vec!["msg-replaced", "msg-lost", "msg-failed"]
    );
    assert_eq!(
        calls_to(&server, "/cloud/chat/stream").len(),
        4,
        "one request per explicit send"
    );
}

#[tokio::test]
async fn reads_keep_their_refusals() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    answer(&server, "messages", 502, envelope("upstream_unavailable"));
    assert_eq!(
        cloud.history(history_request(&fence, SESSION)).await,
        Err(NanoCloudErrorCodeV1::UpstreamUnavailable.into())
    );
    answer(&server, "sessions", 500, envelope("internal"));
    assert_eq!(
        cloud.conversations(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::UpstreamUnavailable.into())
    );
    answer(&server, "turns", 429, envelope("synthetic_future_code"));
    assert_eq!(
        cloud.turns(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::RateLimited.into())
    );
}

// ---------------------------------------------------------------------------
// 5. Required nullable members
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_send_request_needs_its_nullable_members() {
    let f = fixture();
    let shapes = at(at(&f, "requests"), "sendShapes");
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let live = |case: &Value| {
        let mut value = at(case, "value").clone();
        if value["fence"].get("accountGeneration").is_some() {
            value["fence"] = to_value(&fence);
        }
        value
    };
    let before = requests(&server);
    for case in list(at(shapes, "invalid")) {
        assert!(
            serde_json::from_value::<NanoCloudSendRequestV1>(live(case)).is_err(),
            "{}",
            at(case, "case")
        );
    }
    assert_eq!(requests(&server), before, "refused before any request");
    for case in list(at(shapes, "valid")) {
        let request: NanoCloudSendRequestV1 =
            serde_json::from_value(live(case)).unwrap_or_else(|error| {
                panic!("{}: {error}", at(case, "case"));
            });
        let (sender, receiver) = mpsc::unbounded_channel();
        push_stream(&server, CloudStream::Body(receiver));
        sender.send(turn_block()).expect("turn frame");
        cloud.send(request).await.expect("send");
        let sent = calls_to(&server, "/cloud/chat/stream")
            .pop()
            .expect("the send");
        let body: Value = serde_json::from_slice(&sent.body).expect("send body");
        let value = at(case, "value");
        for member in ["sessionId", "model"] {
            assert_eq!(body.get(member), value.get(member), "{}", at(case, "case"));
        }
    }
}

// ---------------------------------------------------------------------------
// 6. Identifiers end at the end
// ---------------------------------------------------------------------------

#[test]
fn identifiers_with_a_trailing_line_end_are_refused() {
    let f = fixture();
    let requests = at(&f, "requests");
    for end in ["\n", "\r", "\r\n"] {
        let client = format!("msg-synthetic_01{end}");
        let turn = format!("{TURN}{end}");
        let session = format!("{SESSION}{end}");
        let profile = format!("prf_101{end}");
        for (key, value) in [
            ("clientMessageIds", &client),
            ("turnIds", &turn),
            ("sessionIds", &session),
        ] {
            assert!(
                list(at(at(requests, key), "invalid")).contains(&Value::from(value.as_str())),
                "the fixture lists {key} {value:?}"
            );
        }
        assert!(list(at(at(&f, "profileIds"), "invalid")).contains(&Value::from(profile.as_str())));
        assert!(!is_client_message_id(&client), "{client:?}");
        assert!(!is_turn_id(&turn), "{turn:?}");
        assert!(!is_session_id(&session), "{session:?}");
        assert!(!is_profile_id(&profile), "{profile:?}");
    }
}
