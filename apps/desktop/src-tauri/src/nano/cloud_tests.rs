//! Focused checks of the cloud conversations commands, their v1 stream
//! registry and the v2 stream commands. All evidence here is synthetic:
//! scripted streams, a loopback listener that counts connections, and the
//! synthetic development server of `tools/nano-dev-server` (started with
//! `node`). No real Nano server, model, provider, account or installed
//! application is involved.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use base64::Engine as _;
use piui_nano::cloud::{
    CloudMessage, JournalEvent, NanoCloudErrorCodeV1, NanoCloudErrorCodeV2, NanoCloudErrorV1,
    NanoCloudErrorV2, NanoCloudHostFenceV1, NanoCloudProtocolV1, NanoCloudReadOutcomeV2,
    NanoCloudSendOutcomeV1, NanoCloudStreamEventV1, NanoCloudTurnEventsOutcomeV1,
    NanoCloudTurnOutcomeV1, StreamEnd, StreamFrame,
};
use piui_nano::status::NanoAccountStateV1;
use piui_nano::{CredentialStore, MemoryStore, NanoAccount, NanoConfig, SecretString};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::webview::PageLoadEvent;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

use super::NanoHost;
use super::cloud_commands::{CloudHost, releases_readers};
use super::cloud_streams::{CloudFrames, CloudStreams};
use super::tests::test_dir;

const TURN: &str = "5f0c2a9e7b1d4c3a8e6f9b0a1c2d3e4f";
const LOCATION: &str = r#"["cloud","usr_synthetic01","ws_synthetic01","prf_101"]"#;
const WAIT: Duration = Duration::from_secs(10);

fn fence(generation: u64) -> NanoCloudHostFenceV1 {
    NanoCloudHostFenceV1 {
        location: LOCATION.to_owned(),
        account_generation: Some(generation),
        custody_stamp: Some("AAAAAAAAAAAAAAAAAAAAAA".to_owned()),
    }
}

async fn received<T>(events: &mut mpsc::UnboundedReceiver<T>) -> T {
    tokio::time::timeout(WAIT, events.recv())
        .await
        .expect("an event in time")
        .expect("the channel is open")
}

// ---------------------------------------------------------------------------
// A scripted stream for the registry
// ---------------------------------------------------------------------------

/// A stream whose frames the test feeds; one that is not fed waits like a
/// silent turn.
struct Scripted {
    id: String,
    fence: NanoCloudHostFenceV1,
    frames: mpsc::UnboundedReceiver<StreamFrame>,
    cursor: u64,
    ended: bool,
    detached: Arc<AtomicBool>,
}

const fn seq(event: &JournalEvent) -> u64 {
    match event {
        JournalEvent::Message { seq, .. }
        | JournalEvent::Complete { seq }
        | JournalEvent::Unknown { seq } => *seq,
    }
}

impl Scripted {
    fn event(&self, frame: StreamFrame) -> NanoCloudStreamEventV1 {
        NanoCloudStreamEventV1 {
            protocol: NanoCloudProtocolV1,
            fence: self.fence.clone(),
            stream_id: self.id.clone(),
            turn_id: TURN.to_owned(),
            frame,
        }
    }
}

impl CloudFrames for Scripted {
    fn id(&self) -> &str {
        &self.id
    }

    fn fence(&self) -> &NanoCloudHostFenceV1 {
        &self.fence
    }

    async fn next(&mut self) -> Option<NanoCloudStreamEventV1> {
        if self.ended {
            return None;
        }
        let frame = match self.frames.recv().await {
            Some(frame) => frame,
            None => std::future::pending::<StreamFrame>().await,
        };
        match &frame {
            StreamFrame::Event { event } => self.cursor = seq(event),
            StreamFrame::End { .. } => self.ended = true,
        }
        Some(self.event(frame))
    }

    fn close(self) -> Option<NanoCloudStreamEventV1> {
        self.detached.store(true, Ordering::SeqCst);
        (!self.ended).then(|| {
            self.event(StreamFrame::End {
                end: StreamEnd::Closed,
                cursor: self.cursor,
            })
        })
    }
}

fn scripted(
    id: &str,
    generation: u64,
) -> (
    Scripted,
    mpsc::UnboundedSender<StreamFrame>,
    Arc<AtomicBool>,
) {
    let (feed, frames) = mpsc::unbounded_channel();
    let detached = Arc::new(AtomicBool::new(false));
    let stream = Scripted {
        id: id.to_owned(),
        fence: fence(generation),
        frames,
        cursor: 0,
        ended: false,
        detached: Arc::clone(&detached),
    };
    (stream, feed, detached)
}

/// Records every emitted event and whether its stream was still registered
/// when it was emitted.
fn recorder(
    streams: &CloudStreams,
) -> (
    impl Fn(&NanoCloudStreamEventV1) + Send + 'static,
    mpsc::UnboundedReceiver<(NanoCloudStreamEventV1, bool)>,
) {
    let (sender, events) = mpsc::unbounded_channel();
    let streams = streams.clone();
    let emit = move |event: &NanoCloudStreamEventV1| {
        let _ = sender.send((event.clone(), streams.is_open(&event.stream_id)));
    };
    (emit, events)
}

fn text(seq: u64) -> StreamFrame {
    StreamFrame::Event {
        event: JournalEvent::Message {
            seq,
            message: CloudMessage::Text {
                session_id: Some("sess_synthetic01".to_owned()),
                text: Some(format!("part {seq}")),
            },
        },
    }
}

fn end(end: StreamEnd, cursor: u64) -> StreamFrame {
    StreamFrame::End { end, cursor }
}

/// Waits until the pump dropped the stream (its script receiver is gone).
async fn released(feed: &mpsc::UnboundedSender<StreamFrame>) {
    tokio::time::timeout(WAIT, feed.closed())
        .await
        .expect("the pump released the stream");
}

#[tokio::test]
async fn frames_reach_the_emitter_in_order_and_the_end_frame_leaves_the_registry() {
    let streams = CloudStreams::default();
    let (stream, feed, detached) = scripted("str_order", 7);
    let (emit, mut events) = recorder(&streams);
    streams.start(stream, emit);
    // Registered before any frame: a close works as soon as the answer is known.
    assert!(streams.is_open("str_order"));

    // A journal event and a message this version does not know pass through
    // unchanged for the WebView's generic presentation.
    let script = [
        text(1),
        StreamFrame::Event {
            event: JournalEvent::Unknown { seq: 2 },
        },
        StreamFrame::Event {
            event: JournalEvent::Message {
                seq: 3,
                message: CloudMessage::Unknown { session_id: None },
            },
        },
        end(StreamEnd::Complete, 3),
    ];
    for frame in script.clone() {
        feed.send(frame).expect("fed");
    }
    let mut seen = Vec::new();
    for _ in 0..script.len() {
        seen.push(received(&mut events).await);
    }
    assert_eq!(
        seen.iter()
            .map(|(event, _)| event.frame.clone())
            .collect::<Vec<_>>(),
        script
    );
    // Each frame before the end was emitted while the stream was open; the
    // stream left the registry before its end frame was visible.
    assert_eq!(
        seen.iter().map(|(_, open)| *open).collect::<Vec<_>>(),
        [true, true, true, false]
    );
    for (event, _) in &seen {
        assert_eq!(event.fence, fence(7));
        assert_eq!(event.stream_id, "str_order");
        assert_eq!(event.turn_id, TURN);
    }
    released(&feed).await;
    assert!(feed.send(text(4)).is_err(), "nothing reads after the end");
    assert!(events.try_recv().is_err(), "exactly one end frame");
    assert!(!streams.close("str_order", &fence(7)), "nothing to close");
    assert!(!detached.load(Ordering::SeqCst));
    assert_eq!(streams.len(), 0);
}

#[tokio::test]
async fn closing_detaches_the_reader_without_a_request_and_ends_with_one_closed_frame() {
    let streams = CloudStreams::default();
    let (stream, feed, detached) = scripted("str_close", 7);
    let (other, other_feed, other_detached) = scripted("str_other", 7);
    let (emit, mut events) = recorder(&streams);
    let (emit_other, mut other_events) = recorder(&streams);
    streams.start(stream, emit);
    streams.start(other, emit_other);
    feed.send(text(1)).expect("fed");
    assert_eq!(received(&mut events).await.0.frame, text(1));

    // Another fence or another id closes nothing.
    assert!(!streams.close("str_close", &fence(8)));
    assert!(!streams.close("str_missing", &fence(7)));
    assert!(streams.is_open("str_close"));

    assert!(streams.close("str_close", &fence(7)));
    let (closed, open) = received(&mut events).await;
    assert_eq!(closed.frame, end(StreamEnd::Closed, 1));
    assert!(!open);
    // The scripted close stands for `TurnStream::close`, which drops the
    // upstream response without a request; nothing reads the stream again.
    assert!(detached.load(Ordering::SeqCst));
    released(&feed).await;
    assert!(feed.send(text(2)).is_err());
    assert!(!streams.close("str_close", &fence(7)), "already closed");
    assert!(events.try_recv().is_err(), "exactly one end frame");

    // The other stream is untouched.
    assert!(streams.is_open("str_other"));
    other_feed.send(text(1)).expect("fed");
    assert_eq!(received(&mut other_events).await.0.frame, text(1));
    assert!(!other_detached.load(Ordering::SeqCst));
    assert_eq!(streams.len(), 1);
}

#[tokio::test]
async fn replacing_the_document_closes_v1_and_refuses_a_late_open_on_the_same_account() {
    let streams = CloudStreams::default();
    let previous = streams.document();
    let (stream, feed, _) = scripted("str_active", 7);
    let (emit, mut events) = recorder(&streams);
    streams.start(stream, emit);
    feed.send(text(1)).expect("fed");
    assert_eq!(received(&mut events).await.0.frame, text(1));
    assert_eq!(streams.release_document(), 1);
    released(&feed).await;
    assert!(events.try_recv().is_err());

    let (late, late_feed, _) = scripted("str_late", 7);
    streams.start_for(previous, late, |_| panic!("delivered to a new document"));
    assert_eq!(streams.len(), 0);
    released(&late_feed).await;
    let (new, new_feed, _) = scripted("str_new", 7);
    let (emit, mut next) = recorder(&streams);
    streams.start(new, emit);
    new_feed.send(text(1)).expect("fed");
    assert_eq!(received(&mut next).await.0.frame, text(1));
    assert_eq!(streams.release_document(), 1);
    assert_eq!(streams.release_document(), 0);
}

#[tokio::test]
async fn a_revoked_stream_leaves_the_registry_and_delivers_nothing_after_its_end() {
    let streams = CloudStreams::default();
    let (stream, feed, detached) = scripted("str_revoked", 7);
    let (emit, mut events) = recorder(&streams);
    streams.start(stream, emit);
    for frame in [text(1), end(StreamEnd::Revoked, 1), text(2)] {
        feed.send(frame).expect("fed");
    }
    assert_eq!(
        received(&mut events).await,
        (fence_event("str_revoked", text(1)), true)
    );
    assert_eq!(
        received(&mut events).await,
        (
            fence_event("str_revoked", end(StreamEnd::Revoked, 1)),
            false
        )
    );
    released(&feed).await;
    assert!(events.try_recv().is_err(), "nothing after the end frame");
    assert!(!detached.load(Ordering::SeqCst));
    assert_eq!(streams.len(), 0);
}

fn fence_event(id: &str, frame: StreamFrame) -> NanoCloudStreamEventV1 {
    NanoCloudStreamEventV1 {
        protocol: NanoCloudProtocolV1,
        fence: fence(7),
        stream_id: id.to_owned(),
        turn_id: TURN.to_owned(),
        frame,
    }
}

// ---------------------------------------------------------------------------
// Commands without a reachable server
// ---------------------------------------------------------------------------

/// A loopback listener that only counts connections: any Nano request would
/// show up here.
async fn counting_listener() -> (String, Arc<AtomicUsize>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let origin = format!("http://{}", listener.local_addr().expect("address"));
    let connections = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&connections);
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            counted.fetch_add(1, Ordering::SeqCst);
            drop(socket);
        }
    });
    (origin, connections)
}

/// A host whose account talks to `origin` and keeps no credential.
fn host_at(origin: &str, safe_mode: bool) -> (NanoHost, PathBuf) {
    let directory = test_dir("cloud");
    let account = NanoConfig::from_parts(Some(origin), "0.3.1")
        .and_then(|config| NanoAccount::with_store(config, None, None));
    let cloud = account
        .as_ref()
        .ok()
        .map(|account| CloudHost::new(account.clone(), safe_mode));
    let host = NanoHost {
        safe_mode,
        account,
        cloud,
        ..NanoHost::for_tests(&directory, safe_mode)
    };
    (host, directory)
}

fn ignore() -> impl Fn(&NanoCloudStreamEventV1) + Send + 'static {
    |_: &NanoCloudStreamEventV1| {}
}

/// The v1 code of a refused v2 read; `read-pending` is never expected here.
fn v1_code(error: NanoCloudErrorV2) -> NanoCloudErrorCodeV1 {
    match error.code {
        NanoCloudErrorCodeV2::V1(code) => code,
        NanoCloudErrorCodeV2::ReadPending => panic!("read-pending"),
    }
}

/// The refusal code of one command, `None` when it answered.
async fn refusal(
    host: &NanoHost,
    command: &str,
    request: Option<Value>,
) -> Option<NanoCloudErrorCodeV1> {
    let answer = match command {
        "conversations" => host.cloud_conversations(request).await.err(),
        "history" => host.cloud_history(request).await.err(),
        "send" => host.cloud_send(request, ignore()).await.err(),
        "turnEvents" => host.cloud_turn_events(request, ignore()).await.err(),
        "turns" => host.cloud_turns(request).await.err(),
        "stop" => host.cloud_stop(request).await.err(),
        "approval" => host.cloud_approval(request).await.err(),
        "closeStream" => host.cloud_close_stream(request).err(),
        "sendV2" => host.cloud_send_v2(request).await.err(),
        "turnEventsV2" => host.cloud_turn_events_v2(request).await.err(),
        "readStreamV2" => return host.cloud_read_stream_v2(request).await.err().map(v1_code),
        "closeStreamV2" => host.cloud_close_stream_v2(request).err(),
        other => panic!("unknown command {other}"),
    };
    answer.map(|error| error.code)
}

/// One request of each fenced command, valid in shape.
fn valid_requests(fence: &Value) -> Vec<(&'static str, Value)> {
    vec![
        ("conversations", json!({ "fence": fence })),
        (
            "history",
            json!({ "fence": fence, "sessionId": "sess_synthetic01", "limit": 50 }),
        ),
        (
            "send",
            json!({ "fence": fence, "clientMessageId": "cm_1", "sessionId": null, "message": "Hi", "model": null }),
        ),
        (
            "turnEvents",
            json!({ "fence": fence, "turnId": TURN, "after": 0 }),
        ),
        ("turns", json!({ "fence": fence })),
        ("stop", json!({ "fence": fence, "turnId": TURN })),
        (
            "approval",
            json!({ "fence": fence, "turnId": TURN, "requestId": "req_1", "choice": "once" }),
        ),
        (
            "closeStream",
            json!({ "fence": fence, "streamId": "str_1" }),
        ),
        (
            "sendV2",
            json!({ "fence": fence, "clientMessageId": "cm_1", "sessionId": null, "message": "Hi", "model": null }),
        ),
        (
            "turnEventsV2",
            json!({ "fence": fence, "turnId": TURN, "after": 0 }),
        ),
        (
            "readStreamV2",
            json!({ "fence": fence, "streamId": "str_1" }),
        ),
        (
            "closeStreamV2",
            json!({ "fence": fence, "streamId": "str_1" }),
        ),
    ]
}

#[tokio::test]
async fn requests_outside_the_contract_are_refused_as_invalid_before_anything_else() {
    let (origin, connections) = counting_listener().await;
    let (host, directory) = host_at(&origin, false);
    let fence = json!({ "location": LOCATION, "accountGeneration": 0 });
    let invalid = Some(NanoCloudErrorCodeV1::Invalid);

    // The context read takes nothing but an empty request.
    assert!(host.cloud_context(None).await.is_ok());
    assert!(host.cloud_context(Some(json!({}))).await.is_ok());
    for bad in [json!([]), json!("x"), json!({ "fence": fence })] {
        assert_eq!(
            host.cloud_context(Some(bad.clone())).await.err(),
            Some(NanoCloudErrorV1::from(NanoCloudErrorCodeV1::Invalid)),
            "{bad}"
        );
    }

    // Shapes every fenced command refuses.
    let commands = valid_requests(&fence)
        .into_iter()
        .map(|(command, _)| command)
        .collect::<Vec<_>>();
    for command in &commands {
        for bad in [
            None,
            Some(json!(null)),
            Some(json!({})),
            Some(json!({ "fence": { "location": LOCATION, "accountGeneration": "0" } })),
            Some(json!({ "fence": { "location": LOCATION, "accountGeneration": -1 } })),
            // The owner generation never leaves the WebView.
            Some(
                json!({ "fence": { "location": LOCATION, "accountGeneration": 0, "ownerGeneration": 1 } }),
            ),
        ] {
            assert_eq!(
                refusal(&host, command, bad.clone()).await,
                invalid,
                "{command} {bad:?}"
            );
        }
    }
    // Unknown fields and each command's own rules.
    for (command, mut request) in valid_requests(&fence) {
        request["extra"] = json!(1);
        assert_eq!(
            refusal(&host, command, Some(request)).await,
            invalid,
            "{command}"
        );
    }
    for (command, request) in [
        (
            "history",
            json!({ "fence": fence, "sessionId": "../other" }),
        ),
        (
            "history",
            json!({ "fence": fence, "sessionId": "s", "limit": 501 }),
        ),
        (
            "send",
            json!({ "fence": fence, "clientMessageId": "not valid", "sessionId": null, "message": "Hi", "model": null }),
        ),
        (
            "send",
            json!({ "fence": fence, "clientMessageId": "cm_1", "sessionId": null, "message": "  ", "model": null }),
        ),
        (
            "send",
            json!({ "fence": fence, "clientMessageId": "cm_1", "sessionId": null, "message": "Hi", "model": "gpt" }),
        ),
        (
            "turnEvents",
            json!({ "fence": fence, "turnId": "TURN", "after": 0 }),
        ),
        (
            "turnEvents",
            json!({ "fence": fence, "turnId": TURN, "after": 9_007_199_254_740_992_u64 }),
        ),
        ("stop", json!({ "fence": fence, "turnId": "" })),
        (
            "approval",
            json!({ "fence": fence, "turnId": TURN, "requestId": "req_1", "choice": "always" }),
        ),
        (
            "approval",
            json!({ "fence": fence, "turnId": TURN, "requestId": " ", "choice": "deny" }),
        ),
        ("closeStream", json!({ "fence": fence, "streamId": "  " })),
        ("closeStream", json!({ "fence": fence })),
        (
            "sendV2",
            json!({ "fence": fence, "clientMessageId": "cm_1", "sessionId": null, "message": "Hi" }),
        ),
        (
            "turnEventsV2",
            json!({ "fence": fence, "turnId": TURN, "after": -1 }),
        ),
        ("readStreamV2", json!({ "fence": fence, "streamId": "  " })),
        ("readStreamV2", json!({ "fence": fence, "streamId": "" })),
        ("readStreamV2", json!({ "fence": fence, "streamId": 7 })),
        ("readStreamV2", json!({ "fence": fence })),
        ("closeStreamV2", json!({ "fence": fence, "streamId": "  " })),
    ] {
        assert_eq!(
            refusal(&host, command, Some(request.clone())).await,
            invalid,
            "{request}"
        );
    }

    // A refusal is the code alone: nothing of the request comes back.
    assert_eq!(
        serde_json::to_value(NanoCloudErrorV1::from(NanoCloudErrorCodeV1::Invalid)).expect("json"),
        json!({ "code": "invalid" })
    );
    assert_eq!(connections.load(Ordering::SeqCst), 0, "no request was made");
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn safe_mode_offers_no_location_and_refuses_every_command_without_a_request() {
    let (origin, connections) = counting_listener().await;
    let (host, directory) = host_at(&origin, true);
    for request in [None, Some(json!({}))] {
        let answer = host.cloud_context(request.clone()).await.expect("context");
        assert_eq!(answer.context, None);
        // Both context commands answer context protocol 3, also without a location.
        assert_eq!(
            serde_json::to_value(&answer).expect("json"),
            json!({ "protocol": 3, "context": null })
        );
        let answer = host.cloud_context_v2(request).await.expect("context v2");
        assert_eq!(
            serde_json::to_value(&answer).expect("json"),
            json!({ "protocol": 3, "context": null })
        );
    }
    let fence = json!({ "location": LOCATION, "accountGeneration": 0 });
    for (command, request) in valid_requests(&fence) {
        assert_eq!(
            refusal(&host, command, Some(request)).await,
            Some(NanoCloudErrorCodeV1::SafeMode),
            "{command}"
        );
    }
    assert_eq!(
        connections.load(Ordering::SeqCst),
        0,
        "safe mode made no request"
    );
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn a_signed_out_host_offers_no_location_and_refuses_every_fence_without_a_request() {
    let (origin, connections) = counting_listener().await;
    let (host, directory) = host_at(&origin, false);
    assert_eq!(host.status().state, NanoAccountStateV1::SignedOut);
    assert_eq!(
        host.cloud_context(None).await.expect("context").context,
        None
    );
    for generation in [0, 1] {
        let fence = json!({ "location": LOCATION, "accountGeneration": generation });
        for (command, request) in valid_requests(&fence) {
            assert_eq!(
                refusal(&host, command, Some(request)).await,
                Some(NanoCloudErrorCodeV1::StaleFence),
                "{command}"
            );
        }
    }
    // The local location's fence is never a cloud fence.
    let local = json!({ "location": "[\"local\"]", "accountGeneration": null });
    for (command, request) in valid_requests(&local) {
        assert_eq!(
            refusal(&host, command, Some(request)).await,
            Some(NanoCloudErrorCodeV1::StaleFence),
            "{command}"
        );
    }
    assert_eq!(
        connections.load(Ordering::SeqCst),
        0,
        "signed out made no request"
    );
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn an_account_that_could_not_be_built_has_no_cloud_location() {
    let directory = test_dir("cloud-unbuilt");
    let host = NanoHost {
        account: NanoConfig::from_parts(Some("http://example.com"), "0.3.1")
            .and_then(|config| NanoAccount::with_store(config, None, None)),
        cloud: None,
        ..NanoHost::for_tests(&directory, false)
    };
    assert_eq!(
        host.cloud_context(None).await.expect("context").context,
        None
    );
    let fence = json!({ "location": LOCATION, "accountGeneration": 0 });
    for (command, request) in valid_requests(&fence) {
        assert_eq!(
            refusal(&host, command, Some(request)).await,
            Some(NanoCloudErrorCodeV1::StaleFence),
            "{command}"
        );
    }
    assert_eq!(
        refusal(&host, "turns", None).await,
        Some(NanoCloudErrorCodeV1::Invalid)
    );
    let _ = std::fs::remove_dir_all(directory);
}

// ---------------------------------------------------------------------------
// Against the synthetic development server
// ---------------------------------------------------------------------------

/// `tools/nano-dev-server` in its own `node` process, killed on drop.
struct DevServer {
    child: Child,
    origin: String,
}

impl Drop for DevServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn dev_server(arguments: &[&str]) -> DevServer {
    let script =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tools/nano-dev-server/server.mjs");
    let mut child = Command::new("node")
        .arg(script)
        .args(["--port", "0", "--plan", "paid"])
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("node starts the synthetic development server");
    let stdout = child.stdout.take();
    // Owned first, so a failure below still ends the process.
    let mut server = DevServer {
        child,
        origin: String::new(),
    };
    let stdout = stdout.expect("stdout");
    let (announced, origin) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        // Keep draining: the server writes one line per request.
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(start) = line.find("http://127.0.0.1:") {
                let origin = line[start..]
                    .split_whitespace()
                    .next()
                    .unwrap_or_default()
                    .to_owned();
                let _ = announced.send(origin);
            }
        }
    });
    server.origin = origin
        .recv_timeout(Duration::from_secs(30))
        .expect("the server announces its origin");
    server
}

/// One HTTP/1.1 exchange with `Connection: close`: status, `Location`, body.
async fn exchange(
    origin: &str,
    method: &str,
    target: &str,
    form: Option<&str>,
) -> (u16, Option<String>, String) {
    let authority = origin.strip_prefix("http://").expect("http origin");
    let mut socket = tokio::net::TcpStream::connect(authority)
        .await
        .expect("connect");
    let body = form.unwrap_or_default();
    let mut request = format!(
        "{method} {target} HTTP/1.1\r\nHost: {authority}\r\nConnection: close\r\nContent-Length: {}\r\n",
        body.len()
    );
    if form.is_some() {
        request.push_str("Content-Type: application/x-www-form-urlencoded\r\n");
    }
    request.push_str("\r\n");
    request.push_str(body);
    socket.write_all(request.as_bytes()).await.expect("write");
    let mut response = Vec::new();
    socket.read_to_end(&mut response).await.expect("read");
    let response = String::from_utf8(response).expect("utf-8");
    let (head, body) = response.split_once("\r\n\r\n").expect("a head");
    let status = head
        .split(' ')
        .nth(1)
        .and_then(|status| status.parse().ok())
        .expect("a status");
    let location = head.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("location")
            .then(|| value.trim().to_owned())
    });
    (status, location, body.to_owned())
}

fn form(pairs: &[(&str, &str)]) -> String {
    let mut url = tauri::Url::parse("http://form.invalid/").expect("url");
    url.query_pairs_mut().extend_pairs(pairs);
    url.query().unwrap_or_default().to_owned()
}

/// A signed-in account of the synthetic server: the test runs the consent
/// and code exchange like a browser would, and the account restores the
/// refresh token it got.
async fn signed_in(server: &DevServer) -> NanoAccount {
    const REDIRECT: &str = "http://127.0.0.1:53211/callback";
    let verifier = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(Sha256::digest(verifier.as_bytes()));
    let query = form(&[
        ("client_id", "nano-desktop"),
        ("response_type", "code"),
        ("redirect_uri", REDIRECT),
        ("scope", "openid profile offline_access nano.desktop"),
        ("state", "state-1"),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    let (status, _, page) = exchange(
        &server.origin,
        "GET",
        &format!("/connect/authorize?{query}"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    let txn = page
        .split("name=\"txn\" value=\"")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .expect("a consent transaction");
    let consent = form(&[("txn", txn), ("decision", "approve")]);
    let (status, location, _) =
        exchange(&server.origin, "POST", "/connect/authorize", Some(&consent)).await;
    assert_eq!(status, 302);
    let location = tauri::Url::parse(&location.expect("a redirect")).expect("url");
    let code = location
        .query_pairs()
        .find_map(|(name, value)| (name == "code").then(|| value.into_owned()))
        .expect("a code");
    let token = form(&[
        ("client_id", "nano-desktop"),
        ("grant_type", "authorization_code"),
        ("code", &code),
        ("redirect_uri", REDIRECT),
        ("code_verifier", &verifier),
    ]);
    let (status, _, body) = exchange(&server.origin, "POST", "/connect/token", Some(&token)).await;
    assert_eq!(status, 200);
    let tokens: Value = serde_json::from_str(&body).expect("token json");
    let refresh = tokens["refresh_token"].as_str().expect("a refresh token");

    let config = NanoConfig::from_parts(Some(&server.origin), "0.3.1").expect("config");
    let store: Arc<dyn CredentialStore> = Arc::new(MemoryStore::with_token(SecretString::new(
        refresh.to_owned(),
    )));
    let account = NanoAccount::with_store(config, None, Some(store)).expect("account");
    account.restore().await;
    let status = account.status();
    assert_eq!(status.state, NanoAccountStateV1::SignedIn, "{status:?}");
    assert_eq!(
        status.selected_workspace_id.as_deref(),
        Some("ws_synthetic01")
    );
    entitled(&account, "ws_synthetic01").await;
    account
}

/// Waits until the account holds the entitlements of `workspace` (a
/// workspace switch loads them in the background).
async fn entitled(account: &NanoAccount, workspace: &str) {
    for _ in 0..400 {
        let loaded = account
            .status()
            .entitlements
            .is_some_and(|entitlements| entitlements.workspace_id == workspace);
        if loaded {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the entitlements of {workspace} did not load");
}

fn host_of(account: &NanoAccount, directory: &Path) -> NanoHost {
    NanoHost {
        safe_mode: false,
        account: Ok(account.clone()),
        cloud: Some(CloudHost::new(account.clone(), false)),
        ..NanoHost::for_tests(directory, false)
    }
}

fn sink(
    events: &mpsc::UnboundedSender<NanoCloudStreamEventV1>,
) -> impl Fn(&NanoCloudStreamEventV1) + Send + 'static {
    let events = events.clone();
    move |event: &NanoCloudStreamEventV1| {
        let _ = events.send(event.clone());
    }
}

/// The next event of stream `id`.
async fn next_of(
    events: &mut mpsc::UnboundedReceiver<NanoCloudStreamEventV1>,
    id: &str,
) -> NanoCloudStreamEventV1 {
    loop {
        let event = received(events).await;
        if event.stream_id == id {
            return event;
        }
    }
}

/// The events of stream `id` up to and including its end frame.
async fn until_end(
    events: &mut mpsc::UnboundedReceiver<NanoCloudStreamEventV1>,
    id: &str,
) -> Vec<NanoCloudStreamEventV1> {
    let mut seen = Vec::new();
    loop {
        let event = next_of(events, id).await;
        let last = matches!(event.frame, StreamFrame::End { .. });
        seen.push(event);
        if last {
            return seen;
        }
    }
}

fn end_of(events: &[NanoCloudStreamEventV1]) -> (StreamEnd, u64) {
    match events.last().map(|event| &event.frame) {
        Some(StreamFrame::End { end, cursor }) => (*end, *cursor),
        other => panic!("no end frame: {other:?}"),
    }
}

fn seqs(events: &[NanoCloudStreamEventV1]) -> Vec<u64> {
    events
        .iter()
        .filter_map(|event| match &event.frame {
            StreamFrame::Event { event } => Some(seq(event)),
            StreamFrame::End { .. } => None,
        })
        .collect()
}

fn messages(events: &[NanoCloudStreamEventV1]) -> Vec<&CloudMessage> {
    events
        .iter()
        .filter_map(|event| match &event.frame {
            StreamFrame::Event {
                event: JournalEvent::Message { message, .. },
            } => Some(message),
            _ => None,
        })
        .collect()
}

fn send_request(
    fence: &NanoCloudHostFenceV1,
    id: &str,
    session: Option<&str>,
    message: &str,
) -> Value {
    json!({ "fence": fence, "clientMessageId": id, "sessionId": session, "message": message, "model": null })
}

/// A send that answered `streaming`: its stream and turn.
fn streaming(outcome: NanoCloudSendOutcomeV1) -> (String, String) {
    match outcome {
        NanoCloudSendOutcomeV1::Streaming {
            stream_id, turn_id, ..
        } => (stream_id, turn_id),
        other => panic!("not streaming: {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cloud_conversations_reach_the_synthetic_server_through_the_host() {
    let server = dev_server(&["--cloud-keepalive", "50"]);
    let account = signed_in(&server).await;
    let directory = test_dir("cloud-e2e");
    let host = host_of(&account, &directory);
    let cloud = host.cloud.as_ref().expect("cloud host");
    let (sender, mut events) = mpsc::unbounded_channel();

    // The location comes from the server, under the current generation.
    let context = host
        .cloud_context(None)
        .await
        .expect("context")
        .context
        .expect("a cloud location");
    assert_eq!(context.location.key(), LOCATION);
    let fence = NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp.clone(),
    };
    let fenced = json!({ "fence": fence });

    // The personal list and a conversation's history.
    let list = host
        .cloud_conversations(Some(fenced.clone()))
        .await
        .expect("conversations");
    assert_eq!(list.fence, fence);
    assert!(
        list.conversations
            .iter()
            .any(|row| row.id == "sess_synthetic01")
    );
    let page = host
        .cloud_history(Some(
            json!({ "fence": fence, "sessionId": "sess_synthetic01" }),
        ))
        .await
        .expect("history");
    assert_eq!(page.page.messages.len(), 2);

    // A new conversation streams to its end through the registry.
    let request = send_request(&fence, "cm-host-new", None, "Hello cloud");
    let answer = host
        .cloud_send(Some(request.clone()), sink(&sender))
        .await
        .expect("send");
    assert_eq!(answer.fence, fence);
    let (stream_id, turn_id) = streaming(answer.outcome);
    let first = until_end(&mut events, &stream_id).await;
    assert_eq!(end_of(&first).0, StreamEnd::Complete);
    let numbered = seqs(&first);
    assert_eq!(numbered, (1..=numbered.len() as u64).collect::<Vec<_>>());
    assert!(
        first
            .iter()
            .all(|event| event.fence == fence && event.turn_id == turn_id)
    );
    assert_eq!(cloud.streams().len(), 0);
    let session = messages(&first)
        .iter()
        .find_map(|message| match message {
            CloudMessage::Final { session_id, .. } => session_id.clone(),
            _ => None,
        })
        .expect("the final names the conversation");
    let list = host
        .cloud_conversations(Some(fenced.clone()))
        .await
        .expect("conversations");
    assert!(list.conversations.iter().any(|row| row.id == session));

    // An explicit retry of the same send gets the same turn from seq 1.
    let again = host
        .cloud_send(Some(request), sink(&sender))
        .await
        .expect("retry");
    let (again_id, again_turn) = streaming(again.outcome);
    assert_eq!(again_turn, turn_id);
    let replay = until_end(&mut events, &again_id).await;
    assert_eq!(seqs(&replay), numbered);

    // Close detaches: the server turn continues and an explicit reconnect
    // after the cursor delivers the rest.
    let answer = host
        .cloud_send(
            Some(send_request(
                &fence,
                "cm-host-detach",
                None,
                "[hold:400] detach me",
            )),
            sink(&sender),
        )
        .await
        .expect("send");
    let (detached_id, detached_turn) = streaming(answer.outcome);
    let opening = next_of(&mut events, &detached_id).await;
    assert_eq!(seqs(&[opening]), [1]);
    let closed = host
        .cloud_close_stream(Some(json!({ "fence": fence, "streamId": detached_id })))
        .expect("close");
    assert!(closed.closed);
    let closing = until_end(&mut events, &detached_id).await;
    assert_eq!(end_of(&closing), (StreamEnd::Closed, 1));
    assert_eq!(cloud.streams().len(), 0);
    let again = host
        .cloud_close_stream(Some(json!({ "fence": fence, "streamId": detached_id })))
        .expect("close");
    assert!(!again.closed);
    let mut finished = false;
    for _ in 0..100 {
        let turns = host.cloud_turns(Some(fenced.clone())).await.expect("turns");
        let state = turns
            .turns
            .iter()
            .find(|turn| turn.turn_id == detached_turn)
            .expect("the server still keeps the turn");
        if state.outcome == Some(NanoCloudTurnOutcomeV1::Completed) {
            finished = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(finished, "the detached turn ran to its end on the server");
    let resumed = host
        .cloud_turn_events(
            Some(json!({ "fence": fence, "turnId": detached_turn, "after": 1 })),
            sink(&sender),
        )
        .await
        .expect("reconnect");
    let NanoCloudTurnEventsOutcomeV1::Streaming {
        stream_id: resumed_id,
        ..
    } = resumed.outcome
    else {
        panic!("not streaming: {:?}", resumed.outcome);
    };
    let rest = until_end(&mut events, &resumed_id).await;
    assert_eq!(seqs(&rest).first(), Some(&2));
    assert_eq!(end_of(&rest).0, StreamEnd::Complete);

    // Stop is explicit and reaches the server; the stream reports it.
    let answer = host
        .cloud_send(
            Some(send_request(
                &fence,
                "cm-host-stop",
                None,
                "[hold:30000] stop me",
            )),
            sink(&sender),
        )
        .await
        .expect("send");
    let (stop_id, stop_turn) = streaming(answer.outcome);
    next_of(&mut events, &stop_id).await;
    let stopped = host
        .cloud_stop(Some(json!({ "fence": fence, "turnId": stop_turn })))
        .await
        .expect("stop");
    assert_eq!(stopped.turn.outcome, Some(NanoCloudTurnOutcomeV1::Stopped));
    let tail = until_end(&mut events, &stop_id).await;
    assert!(matches!(
        messages(&tail).first(),
        Some(CloudMessage::Stopped { .. })
    ));
    assert_eq!(end_of(&tail).0, StreamEnd::Complete);

    // Approval waits for the user's explicit choice.
    let answer = host
        .cloud_send(
            Some(send_request(
                &fence,
                "cm-host-approval",
                None,
                "[approval] approve me",
            )),
            sink(&sender),
        )
        .await
        .expect("send");
    let (approval_id, approval_turn) = streaming(answer.outcome);
    let request_id = loop {
        let event = next_of(&mut events, &approval_id).await;
        if let StreamFrame::Event {
            event:
                JournalEvent::Message {
                    message: CloudMessage::Approval { approval, .. },
                    ..
                },
        } = event.frame
        {
            assert_eq!(approval.outcome, None);
            break approval.request_id;
        }
    };
    let decided = host
        .cloud_approval(Some(
            json!({ "fence": fence, "turnId": approval_turn, "requestId": request_id, "choice": "once" }),
        ))
        .await
        .expect("approval");
    assert_eq!(decided.turn.turn_id, approval_turn);
    let tail = until_end(&mut events, &approval_id).await;
    assert!(messages(&tail).iter().any(|message| matches!(
        message,
        CloudMessage::Approval { approval, .. } if approval.outcome.as_deref() == Some("approved")
    )));
    assert_eq!(end_of(&tail).0, StreamEnd::Complete);
    assert_eq!(
        host.cloud_approval(Some(
            json!({ "fence": fence, "turnId": approval_turn, "requestId": request_id, "choice": "once" }),
        ))
        .await
        .err()
        .map(|error| error.code),
        Some(NanoCloudErrorCodeV1::TurnNotRunning)
    );

    // A turn the server does not know is lost; nothing is resent.
    let lost = host
        .cloud_turn_events(
            Some(json!({ "fence": fence, "turnId": "0".repeat(32), "after": 0 })),
            sink(&sender),
        )
        .await
        .expect("reconnect");
    assert_eq!(lost.outcome, NanoCloudTurnEventsOutcomeV1::TurnLost);

    // Kinds this version does not know arrive as the generic fallback.
    let answer = host
        .cloud_send(
            Some(send_request(
                &fence,
                "cm-host-unknown",
                None,
                "[unknown] new kinds",
            )),
            sink(&sender),
        )
        .await
        .expect("send");
    let (unknown_id, _) = streaming(answer.outcome);
    let kinds = until_end(&mut events, &unknown_id).await;
    assert!(kinds.iter().any(|event| matches!(
        event.frame,
        StreamFrame::Event {
            event: JournalEvent::Unknown { .. }
        }
    )));
    assert!(
        messages(&kinds)
            .iter()
            .any(|message| matches!(message, CloudMessage::Unknown { .. }))
    );
    assert_eq!(end_of(&kinds).0, StreamEnd::Complete);

    // A conversation with a running turn is busy.
    let answer = host
        .cloud_send(
            Some(send_request(
                &fence,
                "cm-host-busy-1",
                Some("sess_synthetic01"),
                "[hold:30000] first",
            )),
            sink(&sender),
        )
        .await
        .expect("send");
    let (busy_id, busy_turn) = streaming(answer.outcome);
    next_of(&mut events, &busy_id).await;
    let busy = host
        .cloud_send(
            Some(send_request(
                &fence,
                "cm-host-busy-2",
                Some("sess_synthetic01"),
                "second",
            )),
            sink(&sender),
        )
        .await
        .expect("send");
    assert_eq!(busy.outcome, NanoCloudSendOutcomeV1::Busy);
    host.cloud_stop(Some(json!({ "fence": fence, "turnId": busy_turn })))
        .await
        .expect("stop");
    assert_eq!(
        end_of(&until_end(&mut events, &busy_id).await).0,
        StreamEnd::Complete
    );
    assert_eq!(cloud.streams().len(), 0);
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_and_location_changes_end_open_streams_and_refuse_their_fences() {
    let server = dev_server(&["--cloud-keepalive", "50"]);
    let account = signed_in(&server).await;
    let directory = test_dir("cloud-revocation");
    let host = host_of(&account, &directory);
    let cloud = host.cloud.as_ref().expect("cloud host");
    let (sender, mut events) = mpsc::unbounded_channel();
    let fence_of = |context: &piui_nano::cloud::NanoCloudLocationContextV1| NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp.clone(),
    };

    let first = host
        .cloud_context(None)
        .await
        .expect("context")
        .context
        .expect("a location");
    let old = fence_of(&first);

    // A workspace switch ends the open stream of the old location at once,
    // although its turn is silent (keepalive comments only).
    let answer = host
        .cloud_send(
            Some(send_request(&old, "cm-switch", None, "[hold:30000] switch")),
            sink(&sender),
        )
        .await
        .expect("send");
    let (switch_id, _) = streaming(answer.outcome);
    next_of(&mut events, &switch_id).await;
    account
        .select_workspace("ws_synthetic02")
        .await
        .expect("workspace switch");
    let ended = until_end(&mut events, &switch_id).await;
    assert_eq!(end_of(&ended), (StreamEnd::Revoked, 1));
    assert_eq!(seqs(&ended), Vec::<u64>::new(), "nothing after the switch");
    assert_eq!(cloud.streams().len(), 0);
    let old_request = json!({ "fence": old });
    assert_eq!(
        refusal(&host, "conversations", Some(old_request.clone())).await,
        Some(NanoCloudErrorCodeV1::StaleFence)
    );
    assert_eq!(
        refusal(
            &host,
            "closeStream",
            Some(json!({ "fence": old, "streamId": switch_id }))
        )
        .await,
        Some(NanoCloudErrorCodeV1::StaleFence)
    );

    // The other workspace is another location with its own profile (the
    // switch keeps the generation; the location key fences it).
    entitled(&account, "ws_synthetic02").await;
    let second = host
        .cloud_context(None)
        .await
        .expect("context")
        .context
        .expect("a location");
    let new = fence_of(&second);
    assert_eq!(second.location.profile_id, "prf_102");
    assert_ne!(new.location, old.location);
    assert_eq!(new.account_generation, old.account_generation);
    assert_eq!(
        refusal(&host, "conversations", Some(old_request)).await,
        Some(NanoCloudErrorCodeV1::StaleFence)
    );

    // Signing out ends the open stream and every later command of it.
    let answer = host
        .cloud_send(
            Some(send_request(
                &new,
                "cm-sign-out",
                None,
                "[hold:30000] sign out",
            )),
            sink(&sender),
        )
        .await
        .expect("send");
    let (sign_out_id, _) = streaming(answer.outcome);
    next_of(&mut events, &sign_out_id).await;
    account.sign_out(false).await.expect("local sign-out");
    let ended = until_end(&mut events, &sign_out_id).await;
    assert_eq!(end_of(&ended), (StreamEnd::Revoked, 1));
    assert_eq!(cloud.streams().len(), 0);
    assert_eq!(
        host.cloud_context(None).await.expect("context").context,
        None
    );
    for (command, request) in valid_requests(&serde_json::to_value(&new).expect("fence")) {
        assert_eq!(
            refusal(&host, command, Some(request)).await,
            Some(NanoCloudErrorCodeV1::StaleFence),
            "{command}"
        );
    }
    drop(server);
    let _ = std::fs::remove_dir_all(directory);
}

// ---------------------------------------------------------------------------
// The v1 push and the v2 reads (ADR-084 decision 10)
// ---------------------------------------------------------------------------

/// Lets every task of the single-threaded test runtime run until it waits: a
/// scheduling barrier, not a sleep.
async fn settle() {
    for _ in 0..16 {
        tokio::task::yield_now().await;
    }
}

/// The defect v2 removes, shown on the v1 registry. `nano_cloud_send_v1`
/// registers the stream and starts its pump before it returns its answer,
/// and the pump hands each frame to the emitter as soon as the reader yields
/// it. So frames leave the host while the answer that names their stream has
/// not (Tauri delivers the two over different channels, unordered), and
/// nothing the WebView does slows the pump down.
#[tokio::test]
async fn v1_emits_every_frame_before_its_answer_is_out_and_without_waiting_for_the_webview() {
    let streams = CloudStreams::default();
    let (stream, feed, _) = scripted("str_push", 7);
    // The server wrote the journal before the send was answered.
    for seq in 1..=64 {
        feed.send(text(seq)).expect("fed");
    }
    let (emit, mut events) = recorder(&streams);
    streams.start(stream, emit);
    // The command has not returned its answer yet.
    settle().await;
    let mut emitted = Vec::new();
    while let Ok((event, _)) = events.try_recv() {
        emitted.push(event);
    }
    assert_eq!(
        seqs(&emitted),
        (1..=64).collect::<Vec<_>>(),
        "every frame went out unasked, ahead of the answer"
    );
}

#[test]
fn only_a_new_document_of_the_main_window_releases_the_readers() {
    assert!(releases_readers("main", PageLoadEvent::Started));
    assert!(!releases_readers("main", PageLoadEvent::Finished));
    assert!(!releases_readers("nano-cloud", PageLoadEvent::Started));
    assert!(!releases_readers("plugin", PageLoadEvent::Started));
}

/// Polls `future` once: whether it still waits.
fn waits<F: std::future::Future + Unpin>(future: &mut F) -> bool {
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    std::pin::Pin::new(future).poll(&mut context).is_pending()
}

/// Reads stream `id` to its end frame, one read at a time.
async fn read_to_end(host: &NanoHost, fence: &NanoCloudHostFenceV1, id: &str) -> Vec<StreamFrame> {
    let mut frames = Vec::new();
    loop {
        let answer = tokio::time::timeout(
            WAIT,
            host.cloud_read_stream_v2(Some(json!({ "fence": fence, "streamId": id }))),
        )
        .await
        .expect("a frame in time")
        .expect("read");
        assert_eq!(serde_json::to_value(&answer).expect("json")["protocol"], 2);
        assert_eq!((&answer.fence, answer.stream_id.as_str()), (fence, id));
        let NanoCloudReadOutcomeV2::Frame { frame, .. } = answer.outcome else {
            panic!("not open before its end");
        };
        let last = matches!(*frame, StreamFrame::End { .. });
        frames.push(*frame);
        if last {
            return frames;
        }
    }
}

fn frame_seqs(frames: &[StreamFrame]) -> Vec<u64> {
    frames
        .iter()
        .filter_map(|frame| match frame {
            StreamFrame::Event { event } => Some(seq(event)),
            StreamFrame::End { .. } => None,
        })
        .collect()
}

async fn read_outcome(
    host: &NanoHost,
    fence: &NanoCloudHostFenceV1,
    id: &str,
) -> Result<NanoCloudReadOutcomeV2, NanoCloudErrorV2> {
    host.cloud_read_stream_v2(Some(json!({ "fence": fence, "streamId": id })))
        .await
        .map(|answer| answer.outcome)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn v2_streams_reach_the_synthetic_server_through_the_host_one_read_at_a_time() {
    let server = dev_server(&["--cloud-keepalive", "50"]);
    let account = signed_in(&server).await;
    let directory = test_dir("cloud-v2");
    let host = host_of(&account, &directory);
    let context = host
        .cloud_context(None)
        .await
        .expect("context")
        .context
        .expect("a cloud location");
    let fence = NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp.clone(),
    };

    // A new conversation: every frame is the answer of one read, in order.
    let request = send_request(&fence, "cm-v2-new", None, "Hello cloud");
    let answer = host
        .cloud_send_v2(Some(request.clone()))
        .await
        .expect("send");
    assert_eq!(serde_json::to_value(&answer).expect("json")["protocol"], 2);
    assert_eq!(answer.fence, fence);
    let (stream_id, _turn) = streaming(answer.outcome);
    let frames = read_to_end(&host, &fence, &stream_id).await;
    let numbered = frame_seqs(&frames);
    assert!(!numbered.is_empty());
    assert_eq!(numbered, (1..=numbered.len() as u64).collect::<Vec<_>>());
    assert_eq!(
        frames.last(),
        Some(&StreamFrame::End {
            end: StreamEnd::Complete,
            cursor: numbered.len() as u64
        })
    );
    assert_eq!(
        read_outcome(&host, &fence, &stream_id).await,
        Ok(NanoCloudReadOutcomeV2::NotOpen)
    );

    // One read at a time: while the turn holds, a second read is refused
    // and reads nothing; a close answers the outstanding read.
    let answer = host
        .cloud_send_v2(Some(send_request(
            &fence,
            "cm-v2-hold",
            None,
            "[hold:5000] wait for me",
        )))
        .await
        .expect("send");
    let (held, held_turn) = streaming(answer.outcome);
    let first = read_outcome(&host, &fence, &held).await.expect("read");
    assert!(matches!(first, NanoCloudReadOutcomeV2::Frame { .. }));
    let mut outstanding = Box::pin(read_outcome(&host, &fence, &held));
    assert!(waits(&mut outstanding), "the turn holds");
    assert_eq!(
        read_outcome(&host, &fence, &held).await,
        Err(NanoCloudErrorV2::from(NanoCloudErrorCodeV2::ReadPending))
    );
    assert_eq!(
        serde_json::to_value(NanoCloudErrorV2::from(NanoCloudErrorCodeV2::ReadPending))
            .expect("json"),
        json!({ "code": "read-pending" })
    );
    let closed = host
        .cloud_close_stream_v2(Some(json!({ "fence": fence, "streamId": held })))
        .expect("close");
    assert!(closed.closed);
    let NanoCloudReadOutcomeV2::Frame { frame, .. } = outstanding.await.expect("read") else {
        panic!("the outstanding read answers the closed end");
    };
    assert_eq!(
        *frame,
        StreamFrame::End {
            end: StreamEnd::Closed,
            cursor: 1
        }
    );
    // The turn runs on; only an explicit reconnect follows it again.
    let resumed = host
        .cloud_turn_events_v2(Some(
            json!({ "fence": fence, "turnId": held_turn, "after": 1 }),
        ))
        .await
        .expect("reconnect");
    let NanoCloudTurnEventsOutcomeV1::Streaming {
        stream_id: resumed_id,
        ..
    } = resumed.outcome
    else {
        panic!("the turn is still known");
    };
    assert_ne!(resumed_id, held);

    // A replaced document leaves no reader behind, and its read answers.
    let mut waiting = Box::pin(read_outcome(&host, &fence, &resumed_id));
    assert!(waits(&mut waiting), "the turn still holds");
    assert_eq!(host.cloud_release_readers(), 1);
    assert_eq!(waiting.await, Ok(NanoCloudReadOutcomeV2::NotOpen));
    assert_eq!(
        read_outcome(&host, &fence, &resumed_id).await,
        Ok(NanoCloudReadOutcomeV2::NotOpen)
    );
    assert_eq!(host.cloud_release_readers(), 0);

    // v1 and v2 never take each other's streams.
    let (sender, _events) = mpsc::unbounded_channel();
    let v1 = host
        .cloud_send(
            Some(send_request(&fence, "cm-v1-cross", None, "[hold:5000] v1")),
            sink(&sender),
        )
        .await
        .expect("send");
    let (v1_id, _) = streaming(v1.outcome);
    assert_eq!(
        read_outcome(&host, &fence, &v1_id).await,
        Ok(NanoCloudReadOutcomeV2::NotOpen)
    );
    assert!(
        !host
            .cloud_close_stream_v2(Some(json!({ "fence": fence, "streamId": v1_id })))
            .expect("close")
            .closed
    );
    assert!(
        host.cloud_close_stream(Some(json!({ "fence": fence, "streamId": v1_id })))
            .expect("close")
            .closed
    );
    let _ = std::fs::remove_dir_all(directory);
}
