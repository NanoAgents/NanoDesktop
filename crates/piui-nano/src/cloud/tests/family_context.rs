//! Family discovery uses the actual authorized context path. Synthetic HTTP
//! evidence; family changes must invalidate outstanding work, not just the menu.
use super::*;

fn families(server: &FakeNano, value: Value) {
    server.state().cloud.as_mut().expect("cloud facade").context["families"] = value;
}

fn both() -> Value {
    json!([{"id":"conversations","version":1},{"id":"conversations","version":2}])
}

#[tokio::test]
async fn additive_context_keeps_v1_bytes_and_custody_tracks_pairs_not_order() {
    let (server, _account, cloud) = cloud_server().await;
    let old = to_value(cloud.context().await.expect("v1"));
    families(&server, both());
    let legacy = cloud.context().await.expect("v1 with rich server");
    assert_eq!(to_value(&legacy), old, "v1 IPC is unchanged");
    let offered = cloud.context_v2().await.expect("v2");
    assert_eq!(to_value(&offered)["protocol"], 2);
    assert_eq!(
        offered.context.as_ref().expect("location").families.len(),
        2
    );
    let context = legacy.context.expect("location");
    let fence = NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
    };
    let first = cloud
        .admit_family(&fence, "conversations", 2)
        .expect("rich admitted");
    families(
        &server,
        json!([
            {"id":"conversations","version":2},
            {"id":"future","version":55},
            {"id":"conversations","version":1}
        ]),
    );
    cloud
        .context_v2()
        .await
        .expect("reordered, unknown ignored");
    assert!(
        cloud.holds(&first),
        "order and unimplemented declarations do not revoke"
    );

    families(&server, json!([{"id":"conversations","version":1}]));
    cloud.context_v2().await.expect("rich removed");
    assert!(!cloud.holds(&first));
    let requests = cloud_calls(&server).len();
    let error = cloud
        .rich_policy_v1(fenced(&fence))
        .await
        .expect_err("removed family");
    assert_eq!(error.code, NanoCloudErrorCodeV1::FeatureUnavailable.into());
    assert_eq!(
        cloud_calls(&server).len(),
        requests,
        "refusal before network"
    );

    families(&server, both());
    cloud.context_v2().await.expect("rich restored");
    assert!(
        !cloud.holds(&first),
        "A-B-A cannot restore an old admission"
    );
    assert!(cloud.admit_family(&fence, "conversations", 2).is_ok());
}

#[tokio::test]
async fn an_inflight_response_is_not_delivered_after_the_family_set_changed() {
    let (server, _account, cloud) = cloud_server().await;
    families(&server, both());
    let fence = open_location(&cloud).await;
    let held = custody::hold(&server, "sessions");
    let pending = {
        let cloud = cloud.clone();
        let request = fenced(&fence);
        tokio::spawn(async move { cloud.conversations(request).await })
    };
    held.arrived.notified().await;
    families(&server, json!([{"id":"conversations","version":1}]));
    cloud.context_v2().await.expect("new family set");
    held.release.notify_one();
    assert_eq!(
        pending
            .await
            .expect("task")
            .expect_err("ended admission")
            .code,
        NanoCloudErrorCodeV1::StaleFence
    );
}
