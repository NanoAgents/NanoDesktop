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
    let old = cloud.context().await.expect("v1");
    let old_ctx = old.context.clone().expect("old location");
    let old_fence = NanoCloudHostFenceV1 {
        location: old_ctx.location.key(),
        account_generation: Some(old_ctx.account_generation),
        custody_stamp: old_ctx.custody_stamp.clone(),
    };
    assert_eq!(
        to_value(&old)["protocol"],
        3,
        "context v1 answers context protocol 3"
    );
    // A WebView before context protocol 3 sends its fence without a stamp. It
    // still decodes (no `invalid`) and is refused like any stale fence, before
    // admission and any request; the current fence is admitted.
    let legacy = json!({
        "location": old_ctx.location.key(),
        "accountGeneration": old_ctx.account_generation,
    });
    let legacy_fence: NanoCloudHostFenceV1 =
        serde_json::from_value(legacy).expect("a fence without a stamp decodes");
    assert_eq!(legacy_fence.custody_stamp, None);
    assert_eq!(
        cloud.admit_family(&legacy_fence, "conversations", 1).err(),
        Some(NanoCloudErrorCodeV1::StaleFence.into())
    );
    assert!(cloud.admit_family(&old_fence, "conversations", 1).is_ok());
    families(&server, both());
    let legacy = cloud.context().await.expect("v1 with rich server");
    let context = legacy.context.clone().expect("location");
    assert_eq!(context.location, old_ctx.location, "v1 location unchanged");
    assert_eq!(context.account_generation, old_ctx.account_generation);
    assert_eq!(context.families, old_ctx.families, "v1 families unchanged");
    assert_ne!(
        context.custody_stamp, old_ctx.custody_stamp,
        "widened families mint a fresh custody stamp"
    );
    assert_eq!(
        cloud.admit_family(&old_fence, "conversations", 2).err(),
        Some(NanoCloudErrorCodeV1::StaleFence.into()),
        "prior UI fence cannot silently gain widened families"
    );
    let offered = cloud.context_v2().await.expect("v2");
    assert_eq!(to_value(&offered)["protocol"], 3);
    let offered_ctx = offered.context.as_ref().expect("location");
    assert_eq!(offered_ctx.families.len(), 2);
    assert_eq!(offered_ctx.custody_stamp, context.custody_stamp);
    let fence = NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp,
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
    let reordered = cloud
        .context_v2()
        .await
        .expect("reordered, unknown ignored")
        .context
        .expect("location");
    assert_eq!(reordered.custody_stamp, fence.custody_stamp);
    assert!(
        cloud.holds(&first),
        "order and unimplemented declarations do not revoke"
    );

    families(&server, json!([{"id":"conversations","version":1}]));
    let narrowed = cloud
        .context_v2()
        .await
        .expect("rich removed")
        .context
        .expect("location");
    assert!(!cloud.holds(&first));
    let requests = cloud_calls(&server).len();
    let stale = cloud
        .rich_policy_v1(fenced(&fence))
        .await
        .expect_err("stale fence after family change");
    assert_eq!(stale.code, NanoCloudErrorCodeV1::StaleFence.into());
    let narrowed_fence = NanoCloudHostFenceV1 {
        location: narrowed.location.key(),
        account_generation: Some(narrowed.account_generation),
        custody_stamp: narrowed.custody_stamp,
    };
    let error = cloud
        .rich_policy_v1(fenced(&narrowed_fence))
        .await
        .expect_err("removed family");
    assert_eq!(error.code, NanoCloudErrorCodeV1::FeatureUnavailable.into());
    assert_eq!(
        cloud_calls(&server).len(),
        requests,
        "refusal before network"
    );

    families(&server, both());
    let restored = cloud
        .context_v2()
        .await
        .expect("rich restored")
        .context
        .expect("location");
    assert!(
        !cloud.holds(&first),
        "A-B-A cannot restore an old admission"
    );
    assert_eq!(
        cloud.admit_family(&fence, "conversations", 2).err(),
        Some(NanoCloudErrorCodeV1::StaleFence.into()),
        "A-B-A cannot revive the old fence"
    );
    let restored_fence = NanoCloudHostFenceV1 {
        location: restored.location.key(),
        account_generation: Some(restored.account_generation),
        custody_stamp: restored.custody_stamp,
    };
    assert!(
        cloud
            .admit_family(&restored_fence, "conversations", 2)
            .is_ok()
    );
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
