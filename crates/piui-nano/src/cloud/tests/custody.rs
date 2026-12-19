//! Custody of cloud commands and streams against the fake server: the
//! profile fence, the cloud entitlement, and round trips of the workspace,
//! the profile and the location that a watch wakeup alone cannot see
//! (updates coalesce). Synthetic evidence only.

use super::*;
use crate::NanoError;
use crate::testing::CloudHold;

/// Opens a send stream whose first chunk holds the turn frame and `events`
/// text events. The first event is pulled; the others stay buffered.
async fn open_buffered(
    server: &FakeNano,
    cloud: &NanoCloud,
    fence: &NanoCloudHostFenceV1,
    events: u64,
) -> (TurnStream, mpsc::UnboundedSender<Bytes>) {
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(server, CloudStream::Body(receiver));
    let journal: String = (1..=events).map(text_block).collect();
    sender
        .send(Bytes::from([turn_block(), Bytes::from(journal)].concat()))
        .expect("chunk");
    let mut stream = cloud
        .send(send_request(fence))
        .await
        .expect("send")
        .stream
        .expect("streaming");
    assert_eq!(seq_of(stream.next().await.map(|event| event.frame)), 1);
    (stream, sender)
}

fn cloud_state<T>(server: &FakeNano, read: impl FnOnce(&FakeCloud) -> T) -> T {
    read(server.state().cloud.as_ref().expect("cloud facade"))
}

fn served(server: &FakeNano) -> Vec<(String, &'static str)> {
    cloud_state(server, |cloud| cloud.served.clone())
}

fn queued(server: &FakeNano) -> usize {
    cloud_state(server, |cloud| cloud.streams.len())
}

pub(super) fn set_profile(server: &FakeNano, profile: &str) {
    server.state().cloud.as_mut().expect("cloud facade").context["profileId"] =
        Value::from(profile);
}

pub(super) fn hold(server: &FakeNano, route: &'static str) -> CloudHold {
    let hold = CloudHold::new();
    server
        .state()
        .cloud
        .as_mut()
        .expect("cloud facade")
        .holds
        .insert(route, hold.clone());
    hold
}

/// Selects `workspace` and waits for its entitlements.
pub(super) async fn switch_workspace(account: &NanoAccount, workspace: &str) {
    account
        .select_workspace(workspace)
        .await
        .expect("workspace");
    wait_for(account, |status| {
        status
            .entitlements
            .as_ref()
            .is_some_and(|entitlements| entitlements.workspace_id == workspace)
    })
    .await;
}

/// A custody break that ends where it started, so the account status, the
/// location key and the fence look as before.
#[derive(Debug, Clone, Copy)]
pub(super) enum RoundTrip {
    /// Workspace A -> B -> A.
    Workspace,
    /// The server's profile A -> B -> A, each read by a context read.
    Profile,
    /// The location A -> none -> A.
    Location,
}

pub(super) const ROUND_TRIPS: [RoundTrip; 3] = [
    RoundTrip::Workspace,
    RoundTrip::Profile,
    RoundTrip::Location,
];

pub(super) async fn round_trip(
    kind: RoundTrip,
    server: &FakeNano,
    account: &NanoAccount,
    cloud: &NanoCloud,
    fence: &NanoCloudHostFenceV1,
) {
    match kind {
        RoundTrip::Workspace => {
            switch_workspace(account, "ws_synthetic02").await;
            switch_workspace(account, "ws_synthetic01").await;
        }
        RoundTrip::Profile => {
            set_profile(server, "prf_102");
            assert_ne!(&open_location(cloud).await, fence);
            set_profile(server, "prf_101");
            let fresh = open_location(cloud).await;
            assert_ne!(&fresh, fence);
            assert_eq!(
                (&fresh.location, fresh.account_generation),
                (&fence.location, fence.account_generation)
            );
        }
        RoundTrip::Location => {
            let f = fixture();
            let unsupported = at(&list(at(at(&f, "context"), "unsupportedWire"))[0], "wire");
            answer(server, "context", 200, unsupported.clone());
            assert_eq!(cloud.context().await.expect("context").context, None);
            server
                .state()
                .cloud
                .as_mut()
                .expect("cloud facade")
                .answers
                .remove("context");
            let fresh = open_location(cloud).await;
            assert_ne!(&fresh, fence);
            assert_eq!(
                (&fresh.location, fresh.account_generation),
                (&fence.location, fence.account_generation)
            );
        }
    }
}

/// The outcome of one fenced command: `Ok` with its answer as JSON, or the code.
async fn command(
    cloud: &NanoCloud,
    fence: &NanoCloudHostFenceV1,
    operation: Operation,
) -> Result<Value, NanoCloudErrorCodeV1> {
    let code = |error: NanoCloudErrorV1| error.code;
    match operation {
        Operation::Conversations => cloud
            .conversations(fenced(fence))
            .await
            .map(to_value)
            .map_err(code),
        Operation::History => cloud
            .history(history_request(fence, SESSION))
            .await
            .map(to_value)
            .map_err(code),
        Operation::Send => cloud
            .send(send_request(fence))
            .await
            .map(|result| to_value(result.answer))
            .map_err(code),
        Operation::TurnEvents => cloud
            .turn_events(events_request(fence, 0))
            .await
            .map(|result| to_value(result.answer))
            .map_err(code),
        Operation::Turns => cloud.turns(fenced(fence)).await.map(to_value).map_err(code),
        Operation::Stop => cloud
            .stop(stop_request(fence))
            .await
            .map(to_value)
            .map_err(code),
        Operation::Approval => cloud
            .approval(approval_request(fence))
            .await
            .map(to_value)
            .map_err(code),
        Operation::Context => unreachable!("the context read takes no fence"),
        Operation::Catalog => cloud.tasks(fenced(fence)).await.map(to_value).map_err(code),
        Operation::Business | Operation::Launch => {
            unreachable!("covered by business cases with a company profile")
        }
    }
}

const FENCED: [Operation; 8] = [
    Operation::Catalog,
    Operation::Conversations,
    Operation::History,
    Operation::Send,
    Operation::TurnEvents,
    Operation::Turns,
    Operation::Stop,
    Operation::Approval,
];

/// Answers every fenced route successfully; a send and a reconnect each get
/// a stream that opens.
fn serve_everything(server: &FakeNano) -> Vec<mpsc::UnboundedSender<Bytes>> {
    answer(server, "tasks", 200, json!({"tasks":[]}));
    let f = fixture();
    let records = at(&f, "serverRecords");
    answer(
        server,
        "messages",
        200,
        at(at(records, "history"), "wire").clone(),
    );
    answer(server, "stop", 202, at(at(records, "stop"), "wire").clone());
    answer(
        server,
        "approval",
        200,
        list(at(at(records, "turns"), "wire"))[0].clone(),
    );
    (0..2)
        .map(|_| {
            let (sender, receiver) = mpsc::unbounded_channel();
            sender.send(turn_block()).expect("turn frame");
            push_stream(server, CloudStream::Body(receiver));
            sender
        })
        .collect()
}

// ---------------------------------------------------------------------------
// 1. The profile fence
// ---------------------------------------------------------------------------

#[tokio::test]
async fn every_fenced_request_names_the_profile_of_the_admitted_location() {
    let (server, _account, cloud) = cloud_server().await;
    super::catalog_lists::catalogs(&server);
    let fence = open_location(&cloud).await;
    let _senders = serve_everything(&server);
    for operation in FENCED {
        command(&cloud, &fence, operation)
            .await
            .unwrap_or_else(|code| panic!("{operation:?}: {code:?}"));
    }
    let calls = cloud_calls(&server);
    assert_eq!(calls.len(), 1 + FENCED.len());
    for call in &calls {
        let wanted = if call.uri.ends_with("/cloud/context") {
            ""
        } else {
            "prf_101"
        };
        assert_eq!(call.profile, wanted, "{}", call.uri);
    }
    // The header is the host's: a WebView fence naming another profile is
    // not admitted, so it cannot choose what the header says.
    let other = NanoCloudHostFenceV1 {
        location: fence.location.replace("prf_101", "prf_102"),
        account_generation: fence.account_generation,
        custody_stamp: fence.custody_stamp.clone(),
    };
    let before = requests(&server);
    assert_eq!(
        refusals(&cloud, &other).await,
        vec![NanoCloudErrorCodeV1::StaleFence; 7]
    );
    assert_eq!(requests(&server), before);
}

#[tokio::test]
async fn a_request_for_a_changed_profile_reads_and_changes_nothing() {
    let (server, _account, cloud) = cloud_server().await;
    super::catalog_lists::catalogs(&server);
    for operation in FENCED {
        set_profile(&server, "prf_101");
        let fence = open_location(&cloud).await;
        let _senders = serve_everything(&server);
        // The server's profile of the account changes; the host has not
        // read the context since.
        set_profile(&server, "prf_102");
        let (served_before, queued_before) = (served(&server), queued(&server));
        assert_eq!(
            command(&cloud, &fence, operation).await,
            Err(NanoCloudErrorCodeV1::StaleFence),
            "{operation:?}"
        );
        // Nothing ran under either profile: no read, no accepted send, no
        // consumed stream, no effect.
        assert_eq!(served(&server), served_before, "{operation:?}");
        assert_eq!(queued(&server), queued_before, "{operation:?}");
        assert!(cloud_state(&server, |cloud| cloud.accepted.is_empty()));
        // The old location is over: nothing more is sent under its fence.
        let before = requests(&server);
        assert_eq!(
            refusals(&cloud, &fence).await,
            vec![NanoCloudErrorCodeV1::StaleFence; 7],
            "{operation:?}"
        );
        assert_eq!(requests(&server), before, "{operation:?}");
    }
    // The location the context names now is served under the new profile.
    let fence = open_location(&cloud).await;
    cloud
        .conversations(fenced(&fence))
        .await
        .expect("the new profile");
    assert_eq!(
        served(&server).last(),
        Some(&("prf_102".to_owned(), "sessions"))
    );
}

#[tokio::test]
async fn a_changed_profile_revokes_the_streams_of_the_old_location() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (mut stream, sender) = open_buffered(&server, &cloud, &fence, 3).await;
    set_profile(&server, "prf_102");
    assert_eq!(
        cloud.turns(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(revoked_at(1))
    );
    upstream_released(&sender).await;
}

// ---------------------------------------------------------------------------
// 2. The cloud entitlement
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_refresh_that_ends_the_cloud_entitlement_revokes_without_a_request() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (mut stream, sender) = open_buffered(&server, &cloud, &fence, 3).await;
    server.state().entitlements["features"]["cloud"] = Value::Bool(false);
    account.refresh().await.expect("refresh");
    assert!(
        !account
            .status()
            .entitlements
            .expect("entitlements")
            .features
            .cloud
    );
    let before = requests(&server);
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(revoked_at(1)),
        "no buffered event after the entitlement ended"
    );
    upstream_released(&sender).await;
    assert!(stream.next().await.is_none());
    assert_eq!(
        refusals(&cloud, &fence).await,
        vec![NanoCloudErrorCodeV1::StaleFence; 7]
    );
    assert_eq!(cloud.context().await.expect("context").context, None);
    assert_eq!(requests(&server), before, "no cloud request");
}

#[tokio::test]
async fn an_entitlement_that_ends_and_returns_does_not_revive_the_old_location() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (mut stream, sender) = open_buffered(&server, &cloud, &fence, 3).await;
    for cloud_feature in [false, true] {
        server.state().entitlements["features"]["cloud"] = Value::Bool(cloud_feature);
        account.refresh().await.expect("refresh");
    }
    let before = requests(&server);
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(revoked_at(1))
    );
    upstream_released(&sender).await;
    assert_eq!(
        refusals(&cloud, &fence).await,
        vec![NanoCloudErrorCodeV1::StaleFence; 7]
    );
    assert_eq!(requests(&server), before);
    // A new context read mints a new custody stamp under the same key:
    // the old fence stays refused, and the fresh fence is admitted.
    let fresh = open_location(&cloud).await;
    assert_ne!(fresh, fence);
    assert_eq!(
        (&fresh.location, fresh.account_generation),
        (&fence.location, fence.account_generation)
    );
    assert_eq!(
        cloud.turns(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    cloud.turns(fenced(&fresh)).await.expect("read again");
}

#[tokio::test]
async fn a_transient_account_failure_is_not_a_custody_change() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    server
        .state()
        .cloud
        .as_mut()
        .expect("cloud facade")
        .account_unreachable = true;
    assert_eq!(account.refresh().await.map(|_| ()), Err(NanoError::Offline));
    assert_eq!(account.status().state, NanoAccountStateV1::Offline);
    // While offline the location is not offered (ADR-084): nothing is sent.
    let before = requests(&server);
    assert_eq!(
        cloud.context_v2().await.expect("local status").context,
        None
    );
    assert_eq!(
        cloud.turns(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    assert_eq!(requests(&server), before);
    server
        .state()
        .cloud
        .as_mut()
        .expect("cloud facade")
        .account_unreachable = false;
    account.refresh().await.expect("reachable again");
    // Unlike a sign-out, the failure did not end the custody: the same fence
    // is admitted without a new context read.
    cloud
        .turns(fenced(&fence))
        .await
        .expect("the custody survived the transient failure");
}

// ---------------------------------------------------------------------------
// 3. Round trips without an intervening pull
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_round_trip_without_a_pull_delivers_no_buffered_frame() {
    for kind in ROUND_TRIPS {
        let (server, account, cloud) = cloud_server().await;
        let fence = open_location(&cloud).await;
        let (mut stream, sender) = open_buffered(&server, &cloud, &fence, 3).await;
        round_trip(kind, &server, &account, &cloud, &fence).await;
        assert_eq!(
            stream.next().await.map(|event| event.frame),
            Some(revoked_at(1)),
            "{kind:?}"
        );
        upstream_released(&sender).await;
        assert!(stream.next().await.is_none(), "{kind:?}");
    }
}

#[tokio::test]
async fn a_workspace_round_trip_ends_the_fence_until_the_context_is_read_again() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    round_trip(RoundTrip::Workspace, &server, &account, &cloud, &fence).await;
    let before = requests(&server);
    assert_eq!(
        refusals(&cloud, &fence).await,
        vec![NanoCloudErrorCodeV1::StaleFence; 7]
    );
    assert_eq!(requests(&server), before);
    let fresh = open_location(&cloud).await;
    assert_ne!(fresh, fence);
    assert_eq!(
        (&fresh.location, fresh.account_generation),
        (&fence.location, fence.account_generation)
    );
    assert_eq!(
        cloud.turns(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    cloud.turns(fenced(&fresh)).await.expect("read again");
}

#[tokio::test]
async fn a_read_pending_across_a_round_trip_is_not_delivered() {
    for kind in ROUND_TRIPS {
        let (server, account, cloud) = cloud_server().await;
        let fence = open_location(&cloud).await;
        let held = hold(&server, "sessions");
        let (answered, ()) = tokio::join!(cloud.conversations(fenced(&fence)), async {
            held.arrived.notified().await;
            round_trip(kind, &server, &account, &cloud, &fence).await;
            held.release.notify_one();
        });
        assert_eq!(
            answered,
            Err(NanoCloudErrorCodeV1::StaleFence.into()),
            "{kind:?}"
        );
    }
}

#[tokio::test]
async fn a_context_read_pending_across_a_workspace_round_trip_is_not_adopted() {
    let f = fixture();
    let (server, account, cloud) = cloud_server().await;
    let held = hold(&server, "context");
    let (answered, ()) = tokio::join!(cloud.context(), async {
        held.arrived.notified().await;
        switch_workspace(&account, "ws_synthetic02").await;
        switch_workspace(&account, "ws_synthetic01").await;
        held.release.notify_one();
    });
    assert_eq!(answered.expect("context").context, None);
    // Nothing was adopted: the fence that answer would have named is refused.
    let would = NanoCloudHostFenceV1 {
        location: text(at(at(&f, "context"), "locationKey")).to_owned(),
        account_generation: Some(account.generation().value()),
        custody_stamp: None,
    };
    let before = requests(&server);
    assert_eq!(
        refusals(&cloud, &would).await,
        vec![NanoCloudErrorCodeV1::StaleFence; 7]
    );
    assert_eq!(requests(&server), before);
}

#[tokio::test]
async fn a_send_pending_across_a_round_trip_opens_no_stream() {
    for kind in ROUND_TRIPS {
        let (server, account, cloud) = cloud_server().await;
        let fence = open_location(&cloud).await;
        let (sender, receiver) = mpsc::unbounded_channel();
        push_stream(&server, CloudStream::Body(receiver));
        sender
            .send(Bytes::from(
                [turn_block(), Bytes::from(text_block(1))].concat(),
            ))
            .expect("chunk");
        let held = hold(&server, "send");
        let (sent, ()) = tokio::join!(cloud.send(send_request(&fence)), async {
            held.arrived.notified().await;
            round_trip(kind, &server, &account, &cloud, &fence).await;
            held.release.notify_one();
        });
        let sent = sent.expect("an outcome");
        // The server accepted it, but the custody ended before the turn frame.
        assert!(sent.stream.is_none(), "{kind:?}");
        assert_eq!(
            to_value(&sent.answer)["outcome"],
            json!("interrupted"),
            "{kind:?}"
        );
        upstream_released(&sender).await;
    }
}

// ---------------------------------------------------------------------------
// 7. Idle ownership
// ---------------------------------------------------------------------------

/// What the pull library does not do: revoke a stream nobody pulls. A
/// pending pull is woken at once (`sign_out_during_a_stream_revokes_it...`);
/// an idle stream holds its response until its owner pulls or drops it,
/// which is the Stage 2 host registry's obligation (ADR-084).
#[tokio::test]
async fn an_idle_stream_keeps_its_response_until_it_is_pulled() {
    for revocation in ["account", "location", "entitlement"] {
        let (server, account, cloud) = cloud_server().await;
        let fence = open_location(&cloud).await;
        let (mut stream, sender) = open_buffered(&server, &cloud, &fence, 3).await;
        match revocation {
            "account" => {
                account.sign_out(false).await.expect("signed out");
            }
            "location" => {
                set_profile(&server, "prf_102");
                assert_ne!(open_location(&cloud).await, fence);
            }
            _ => {
                server.state().entitlements["features"]["cloud"] = Value::Bool(false);
                account.refresh().await.expect("refresh");
            }
        }
        // Nothing runs between pulls: the revoked stream still holds its
        // response, and the server could keep writing into it.
        tokio::task::yield_now().await;
        assert!(!sender.is_closed(), "{revocation}: still held while idle");
        // The next pull drops it before delivering anything already read.
        assert_eq!(
            stream.next().await.map(|event| event.frame),
            Some(revoked_at(1)),
            "{revocation}"
        );
        upstream_released(&sender).await;
    }
}
