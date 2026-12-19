//! The live boundary of ADR-084 decision 10: the real `.NET` facade read by
//! the real account and readers of this crate.
//!
//! `NanoDesktopCloudLoopbackHost` (a test of the server repository) serves on
//! 127.0.0.1 the facade controller, the device scheme and its filter over the
//! real authorization service, the stream guard, the turn hub and the
//! revocation registry; only its database (in memory), its workspace lookup
//! and its runtime (one chunk of a reply, then waiting) are synthetic.
//! FakeNano only signs in here: discovery, a grant that issues the device
//! token the `.NET` host minted, and the `/me` document. It passes every
//! cloud request on to the `.NET` host and, once signed in, every `/me` read
//! too; the `.NET` host then decides whether the token still holds.
//!
//! Ignored: it needs that host running, named by `PIUI_NANO_DOTNET_LOOPBACK`
//! (the handoff file, holding the host's origin and no secret). The token
//! comes over loopback and is kept in memory only. Synthetic evidence only.

use super::*;
use crate::testing::{Forward, test_client};

/// The variable naming the handoff file of the `.NET` loopback host.
const HANDOFF: &str = "PIUI_NANO_DOTNET_LOOPBACK";

/// The `.NET` loopback host and its control routes (`/__loopback/*`).
struct DotnetHost {
    origin: String,
    http: reqwest::Client,
}

impl DotnetHost {
    fn from_handoff() -> Self {
        let path = std::env::var(HANDOFF).unwrap_or_else(|_| panic!("{HANDOFF} names no file"));
        let handoff: Value =
            serde_json::from_str(&std::fs::read_to_string(path).expect("handoff file"))
                .expect("handoff json");
        let origin = text(at(&handoff, "origin")).to_owned();
        assert!(origin.starts_with("http://127.0.0.1:"), "loopback only");
        Self {
            origin,
            http: test_client(),
        }
    }

    async fn control(&self, method: Method, route: &str) -> Value {
        let response = self
            .http
            .request(method, format!("{}/__loopback/{route}", self.origin))
            .send()
            .await
            .expect("the loopback host answers");
        assert!(
            response.status().is_success(),
            "{route}: {}",
            response.status()
        );
        response.json().await.expect("control json")
    }
}

/// Every request FakeNano passed on whose path ends with `suffix`.
fn forwarded(server: &FakeNano, method: &Method, suffix: &str) -> usize {
    server
        .state()
        .forwarded
        .iter()
        .filter(|(sent, path)| sent == method && path.ends_with(suffix))
        .count()
}

fn read_request(fence: &NanoCloudHostFenceV1, id: &str) -> NanoCloudReadStreamRequestV2 {
    NanoCloudReadStreamRequestV2 {
        fence: fence.clone(),
        stream_id: id.to_owned(),
    }
}

/// One read of `id`: the frame it answers, of the turn `turn`.
async fn read_frame(
    cloud: &NanoCloud,
    fence: &NanoCloudHostFenceV1,
    id: &str,
    turn: &str,
) -> StreamFrame {
    let answer = cloud
        .read_stream_v2(read_request(fence, id))
        .await
        .expect("read");
    assert_eq!((&answer.fence, answer.stream_id.as_str()), (fence, id));
    match answer.outcome {
        NanoCloudReadOutcomeV2::Frame { turn_id, frame } => {
            assert_eq!(turn_id, turn);
            *frame
        }
        NanoCloudReadOutcomeV2::NotOpen => panic!("not open"),
    }
}

#[tokio::test]
#[ignore = "needs the .NET loopback host named by PIUI_NANO_DOTNET_LOOPBACK"]
async fn a_device_revoked_on_the_real_facade_ends_the_outstanding_read_revoked_and_expires_the_account()
 {
    let host = DotnetHost::from_handoff();
    let device = host.control(Method::POST, "device").await;
    let workspace = text(at(&device, "workspaceId")).to_owned();

    let server = FakeNano::start().await;
    {
        let mut state = server.state();
        // The meta document offers the facade; its context comes from the `.NET` host.
        state.cloud = Some(FakeCloud::new(
            at(at(&fixture(), "context"), "wire").clone(),
        ));
        state.access_override = Some(text(at(&device, "accessToken")).to_owned());
        let mut me = server_fixture("me");
        me["workspaces"][0]["id"] = Value::from(workspace.as_str());
        state.me = Some(me);
        state.forward = Some(Forward {
            origin: host.origin.clone(),
            me: false,
        });
    }
    let (account, _store) = server.signed_in().await;
    wait_for(&account, |status| status.entitlements.is_some()).await;
    server.state().forward.as_mut().expect("forward").me = true;
    let cloud = NanoCloud::new(account.clone(), false);

    // The location the facade resolved for the device's owner.
    let context = cloud
        .context()
        .await
        .expect("context")
        .context
        .expect("a cloud location");
    assert_eq!(context.location.workspace_id, workspace);
    assert_eq!(context.location.profile_id, "prf_1");
    let fence = NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp,
    };

    // Every fenced route names that profile, or the facade would refuse it before any effect.
    let sent = cloud.send_v2(send_request(&fence)).await.expect("send");
    let NanoCloudSendOutcomeV1::Streaming {
        stream_id, turn_id, ..
    } = sent.outcome
    else {
        panic!("not streaming: {:?}", sent.outcome);
    };

    // Each frame is the answer of one read, in the order the facade wrote them.
    let mut cursor = 0;
    loop {
        match read_frame(&cloud, &fence, &stream_id, &turn_id).await {
            StreamFrame::Event { event } => {
                let seq = seq_of(Some(StreamFrame::Event {
                    event: event.clone(),
                }));
                assert!(seq > cursor, "ordered: {seq} after {cursor}");
                cursor = seq;
                let written = serde_json::to_string(&event).expect("event json");
                if written.contains("Synthetic part 1.") {
                    break;
                }
            }
            end => panic!("ended before the first chunk: {end:?}"),
        }
    }

    // The runtime waits: the next read stays outstanding, and nothing arrives for it.
    let mut outstanding = Box::pin(cloud.read_stream_v2(read_request(&fence, &stream_id)));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(300), &mut outstanding)
            .await
            .is_err(),
        "nothing arrives while the turn waits"
    );
    let checks = forwarded(&server, &Method::GET, "/me");

    // The device is revoked on the server: the facade ends the open response without a terminal frame.
    let revoked = host.control(Method::POST, "revoke").await;
    assert_eq!(revoked["revoked"], Value::Bool(true));
    let answer = outstanding.await.expect("the outstanding read is answered");
    match answer.outcome {
        NanoCloudReadOutcomeV2::Frame {
            turn_id: read,
            frame,
        } => {
            assert_eq!(read, turn_id);
            assert_eq!(*frame, revoked_at(cursor));
        }
        NanoCloudReadOutcomeV2::NotOpen => panic!("not open"),
    }

    // One trusted account check, answered by the `.NET` host's device scheme.
    assert_eq!(
        forwarded(&server, &Method::GET, "/me"),
        checks + 1,
        "checked once"
    );
    let status = account.status();
    assert_eq!(status.state, NanoAccountStateV1::Expired);
    assert_eq!(status.last_error, Some(crate::NanoError::DeviceRevoked));
    assert_eq!(
        cloud.read_stream_v2(read_request(&fence, &stream_id)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into()),
        "the reader is gone with its custody"
    );

    // Sent once and never resent, stopped or reconnected; the turn itself was never cancelled.
    assert_eq!(forwarded(&server, &Method::POST, "/cloud/chat/stream"), 1);
    assert_eq!(forwarded(&server, &Method::GET, "/events"), 0);
    assert_eq!(forwarded(&server, &Method::POST, "/stop"), 0);
    let runtime = host.control(Method::GET, "runtime").await;
    assert_eq!(runtime["streams"], Value::from(1));
}
