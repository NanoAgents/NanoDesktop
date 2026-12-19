//! The consumer-driven stream transport (ADR-084 decision 10,
//! `contracts/nano-cloud-v2.ts`): the v2 answers against the shared fixture,
//! the readers over scripted bodies (what an idle or a slow reader reads,
//! counted exactly), and the readers and the account check of an unexpected
//! end against the fake server. Synthetic evidence only.
//!
//! The scripted tests run on the single-threaded test runtime, where
//! [`settle`] lets every spawned task run until it waits: a scheduling
//! barrier, not a sleep.

use super::super::readers::{Opened, Read, Readers};
use super::custody::{ROUND_TRIPS, hold, round_trip, switch_workspace};
use super::*;
use crate::testing::CloudHold;

const STREAMS_FIXTURE: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/fixtures/unified-shell/nano-cloud-streams-v2.json"
));
const CONTRACT_V2: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/nano-cloud-v2.ts"
));

fn streams_fixture() -> Value {
    serde_json::from_str(STREAMS_FIXTURE).expect("fixture json")
}

/// Lets every task of the single-threaded test runtime run until it waits.
async fn settle() {
    for _ in 0..16 {
        tokio::task::yield_now().await;
    }
}

// ---------------------------------------------------------------------------
// The wire against the shared fixture
// ---------------------------------------------------------------------------

#[test]
fn v2_answers_serialize_exactly_as_the_fixture_lists_in_order() {
    let f = streams_fixture();
    let identity = at(&f, "identity");
    let fence: NanoCloudHostFenceV1 =
        serde_json::from_value(at(&f, "fence").clone()).expect("fence");
    let stream_id = text(at(identity, "streamId"));
    let turn_id = text(at(identity, "turnId"));
    let session_id = text(at(identity, "sessionId"));
    let protocol = NanoCloudStreamProtocolV2;
    let send = |outcome| {
        let answer = NanoCloudSendAnswerV2 {
            protocol,
            fence: fence.clone(),
            outcome,
        };
        ("send", to_value(answer))
    };
    let events = |outcome| {
        let answer = NanoCloudTurnEventsAnswerV2 {
            protocol,
            fence: fence.clone(),
            outcome,
        };
        ("turnEvents", to_value(answer))
    };
    let read = |outcome| {
        let answer = NanoCloudReadStreamAnswerV2 {
            protocol,
            fence: fence.clone(),
            stream_id: stream_id.to_owned(),
            outcome,
        };
        ("readStream", to_value(answer))
    };
    let frame = |frame| {
        read(NanoCloudReadOutcomeV2::Frame {
            turn_id: turn_id.to_owned(),
            frame: Box::new(frame),
        })
    };
    let end = |end, cursor| frame(StreamFrame::End { end, cursor });
    let close = |closed| {
        let answer = NanoCloudCloseStreamAnswerV2 {
            protocol,
            fence: fence.clone(),
            closed,
        };
        ("closeStream", to_value(answer))
    };
    let ours = vec![
        send(NanoCloudSendOutcomeV1::Streaming {
            stream_id: stream_id.to_owned(),
            turn_id: turn_id.to_owned(),
            session_id: None,
        }),
        send(NanoCloudSendOutcomeV1::Answered {
            session_id: Some(session_id.to_owned()),
        }),
        send(NanoCloudSendOutcomeV1::Busy),
        send(NanoCloudSendOutcomeV1::Interrupted),
        events(NanoCloudTurnEventsOutcomeV1::Streaming {
            stream_id: stream_id.to_owned(),
            turn_id: turn_id.to_owned(),
            session_id: Some(session_id.to_owned()),
        }),
        events(NanoCloudTurnEventsOutcomeV1::TurnLost),
        events(NanoCloudTurnEventsOutcomeV1::Interrupted),
        frame(StreamFrame::Event {
            event: JournalEvent::Message {
                seq: 1,
                message: CloudMessage::Text {
                    session_id: Some(session_id.to_owned()),
                    text: Some("Привет".to_owned()),
                },
            },
        }),
        frame(StreamFrame::Event {
            event: JournalEvent::Complete { seq: 3 },
        }),
        end(StreamEnd::Complete, 3),
        end(StreamEnd::Ended, 2),
        end(StreamEnd::Interrupted, 2),
        end(StreamEnd::Revoked, 1),
        end(StreamEnd::Closed, 1),
        end(
            StreamEnd::ProtocolError {
                problem: ProtocolProblem::Gap,
            },
            1,
        ),
        read(NanoCloudReadOutcomeV2::NotOpen),
        close(true),
        close(false),
    ];
    let wanted: Vec<(&str, Value)> = list(at(at(&f, "hostAnswers"), "valid"))
        .iter()
        .map(|vector| (text(at(vector, "command")), at(vector, "value").clone()))
        .collect();
    assert_eq!(ours, wanted);
}

#[test]
fn the_contract_adds_read_pending_and_keeps_every_v1_code() {
    assert_eq!(
        ts_union(CONTRACT_V2, "NanoCloudErrorCodeV2"),
        vec![NanoCloudErrorCodeV2::READ_PENDING]
    );
    assert_eq!(
        to_value(NanoCloudErrorV2::from(NanoCloudErrorCodeV2::ReadPending)),
        json!({ "code": "read-pending" })
    );
    for code in NanoCloudErrorCodeV1::ALL {
        assert_eq!(
            to_value(NanoCloudErrorV2::from(code)),
            to_value(NanoCloudErrorV1::from(code)),
            "{code:?}"
        );
    }
    let f = streams_fixture();
    for code in list(at(at(&f, "errors"), "valid")) {
        let ours = NanoCloudErrorCodeV1::ALL
            .into_iter()
            .map(NanoCloudErrorCodeV2::V1)
            .chain([NanoCloudErrorCodeV2::ReadPending])
            .any(|ours| to_value(ours) == *code);
        assert!(ours, "{code}");
    }
    assert_eq!(to_value(NanoCloudStreamProtocolV2), json!(2));
}

#[tokio::test]
async fn read_and_close_requests_outside_the_contract_are_refused_before_anything_else() {
    let f = streams_fixture();
    let rules = at(at(&f, "requests"), "readStream");
    for valid in list(at(rules, "valid")) {
        let request: NanoCloudReadStreamRequestV2 =
            serde_json::from_value(valid.clone()).expect("a valid read request");
        assert_eq!(to_value(&request.fence), valid["fence"]);
        serde_json::from_value::<NanoCloudCloseStreamRequestV1>(valid.clone())
            .expect("a valid close request");
    }
    let (server, _account, cloud) = cloud_server().await;
    open_location(&cloud).await;
    let before = requests(&server);
    let invalid = || Err::<(), _>(NanoCloudErrorCodeV1::Invalid);
    for case in list(at(rules, "invalid")) {
        let value = at(case, "value");
        // Refused when decoded, or by the command before its fence is checked.
        if let Ok(request) = serde_json::from_value::<NanoCloudReadStreamRequestV2>(value.clone()) {
            let refused = cloud.read_stream_v2(request).await.map(|_| ());
            assert_eq!(
                refused,
                invalid().map_err(NanoCloudErrorV2::from),
                "{}",
                at(case, "case")
            );
        }
        if let Ok(request) = serde_json::from_value::<NanoCloudCloseStreamRequestV1>(value.clone())
        {
            let refused = cloud.close_stream_v2(request).map(|_| ());
            assert_eq!(
                refused,
                invalid().map_err(NanoCloudErrorV1::from),
                "{}",
                at(case, "case")
            );
        }
    }
    assert_eq!(requests(&server), before);
}

// ---------------------------------------------------------------------------
// Readers over scripted bodies
// ---------------------------------------------------------------------------

const SCRIPTED: &str = "str_scripted";

fn scripted_fence() -> NanoCloudHostFenceV1 {
    NanoCloudHostFenceV1 {
        location: r#"["cloud","usr_synthetic01","ws_synthetic01","prf_101"]"#.to_owned(),
        account_generation: Some(1),
        custody_stamp: Some("AAAAAAAAAAAAAAAAAAAAAA".to_owned()),
    }
}

/// Opens a reader of `script` past its turn frame.
fn open_scripted<B: Binding + 'static>(readers: &Readers, script: Script, binding: B) -> bool {
    let mut reader = Reader::new(script, binding, MAX_API_BODY, None, 0);
    ready(reader.start()).expect("turn frame");
    readers.open(
        Opened {
            id: SCRIPTED.to_owned(),
            fence: scripted_fence(),
            turn_id: TURN.to_owned(),
            reader,
        },
        readers.document(),
    )
}

async fn read_scripted(readers: &Readers) -> Read {
    readers.read(SCRIPTED, &scripted_fence()).await
}

fn frame_of(read: Read) -> StreamFrame {
    match read {
        Read::Frame { turn_id, frame } => {
            assert_eq!(turn_id, TURN);
            *frame
        }
        Read::NotOpen => panic!("not open"),
        Read::Pending => panic!("read pending"),
    }
}

fn is_not_open(read: &Read) -> bool {
    matches!(read, Read::NotOpen)
}

#[tokio::test]
async fn an_idle_reader_reads_nothing_and_a_read_takes_one_chunk_only_when_none_waits() {
    let first = [turn_block(), Bytes::from(text_block(1) + &text_block(2))].concat();
    let script = Script::new(
        [
            Bytes::from(first),
            Bytes::from(text_block(3)),
            Bytes::from(complete_block(4)),
        ],
        Tail::Hang,
    );
    let (reads, dropped) = (script.reads.clone(), script.dropped.clone());
    let readers = Readers::default();
    assert!(open_scripted(&readers, script, Always));
    // Nobody reads: however long the consumer waits, nothing more is read.
    settle().await;
    assert_eq!(reads.load(Ordering::SeqCst), 1);
    assert_eq!(seq_of(Some(frame_of(read_scripted(&readers).await))), 1);
    settle().await;
    assert_eq!(reads.load(Ordering::SeqCst), 1, "a decoded frame waited");
    assert_eq!(seq_of(Some(frame_of(read_scripted(&readers).await))), 2);
    assert_eq!(reads.load(Ordering::SeqCst), 1);
    assert_eq!(seq_of(Some(frame_of(read_scripted(&readers).await))), 3);
    settle().await;
    assert_eq!(reads.load(Ordering::SeqCst), 2, "one chunk for one read");
    assert_eq!(seq_of(Some(frame_of(read_scripted(&readers).await))), 4);
    assert!(
        dropped.load(Ordering::SeqCst),
        "nothing is read after complete"
    );
    assert_eq!(
        frame_of(read_scripted(&readers).await),
        StreamFrame::End {
            end: StreamEnd::Complete,
            cursor: 4
        }
    );
    // The silent tail was never asked for, and the reader left with its end.
    assert_eq!(reads.load(Ordering::SeqCst), 3);
    assert_eq!(readers.len(), 0);
    assert!(is_not_open(&read_scripted(&readers).await));
}

#[tokio::test]
async fn an_idle_reader_leaves_and_drops_its_body_when_its_custody_ends() {
    let chunk = [turn_block(), Bytes::from(text_block(1) + &text_block(2))].concat();
    let script = Script::new([Bytes::from(chunk)], Tail::Hang);
    let (reads, dropped) = (script.reads.clone(), script.dropped.clone());
    let switch = Switch::new();
    let readers = Readers::default();
    assert!(open_scripted(&readers, script, switch.clone()));
    settle().await;
    assert_eq!(readers.len(), 1);
    switch.revoke();
    settle().await;
    assert_eq!(readers.len(), 0, "no read was outstanding");
    assert!(
        dropped.load(Ordering::SeqCst),
        "the upstream body was dropped"
    );
    assert_eq!(reads.load(Ordering::SeqCst), 1);
    // The frames it held are not delivered: the reader left without a record.
    assert!(is_not_open(&read_scripted(&readers).await));
}

#[tokio::test]
async fn an_outstanding_read_is_woken_by_a_custody_change_and_answers_revoked() {
    let script = Script::new([turn_block()], Tail::Hang);
    let dropped = script.dropped.clone();
    let switch = Switch::new();
    let readers = Readers::default();
    assert!(open_scripted(&readers, script, switch.clone()));
    let mut read = Box::pin(read_scripted(&readers));
    assert!((&mut read).now_or_never().is_none(), "the body is silent");
    settle().await;
    switch.revoke();
    assert_eq!(
        frame_of(read.await),
        StreamFrame::End {
            end: StreamEnd::Revoked,
            cursor: 0
        }
    );
    assert!(dropped.load(Ordering::SeqCst));
    assert_eq!(readers.len(), 0);
}

#[tokio::test]
async fn one_read_at_a_time_and_a_close_answers_the_outstanding_one() {
    let script = Script::new([turn_block()], Tail::Hang);
    let (reads, dropped) = (script.reads.clone(), script.dropped.clone());
    let readers = Readers::default();
    assert!(open_scripted(&readers, script, Always));
    let mut first = Box::pin(read_scripted(&readers));
    assert!((&mut first).now_or_never().is_none());
    settle().await;
    let read_before = reads.load(Ordering::SeqCst);
    assert!(matches!(read_scripted(&readers).await, Read::Pending));
    assert!(matches!(read_scripted(&readers).await, Read::Pending));
    settle().await;
    assert_eq!(
        reads.load(Ordering::SeqCst),
        read_before,
        "nothing was read"
    );
    // Only the fence that opened the reader closes it.
    let other = NanoCloudHostFenceV1 {
        account_generation: Some(2),
        ..scripted_fence()
    };
    assert!(!readers.close(SCRIPTED, &other));
    assert!(readers.close(SCRIPTED, &scripted_fence()));
    assert_eq!(
        frame_of(first.await),
        StreamFrame::End {
            end: StreamEnd::Closed,
            cursor: 0
        }
    );
    settle().await;
    assert!(dropped.load(Ordering::SeqCst));
    assert!(!readers.close(SCRIPTED, &scripted_fence()), "closed once");
    assert!(is_not_open(&read_scripted(&readers).await));
    assert_eq!(readers.len(), 0);
}

#[tokio::test]
async fn a_read_handed_over_just_before_a_close_answers_the_closed_end() {
    let chunk = [turn_block(), Bytes::from(text_block(1))].concat();
    let script = Script::new([Bytes::from(chunk)], Tail::Hang);
    let readers = Readers::default();
    assert!(open_scripted(&readers, script, Always));
    settle().await;
    // The reader's task has not taken the read yet when the close arrives.
    let mut read = Box::pin(read_scripted(&readers));
    assert!((&mut read).now_or_never().is_none());
    assert!(readers.close(SCRIPTED, &scripted_fence()));
    assert_eq!(
        frame_of(read.await),
        StreamFrame::End {
            end: StreamEnd::Closed,
            cursor: 0
        },
        "not the buffered frame, and not dropped"
    );
    assert_eq!(readers.len(), 0);
}

#[tokio::test]
async fn a_cancelled_read_ends_its_reader_without_a_record() {
    let chunk = [turn_block(), Bytes::from(text_block(1))].concat();
    let script = Script::new([Bytes::from(chunk)], Tail::Hang);
    let dropped = script.dropped.clone();
    let readers = Readers::default();
    assert!(open_scripted(&readers, script, Always));
    {
        // The read is asked for and dropped before its answer was taken.
        let mut read = Box::pin(read_scripted(&readers));
        assert!((&mut read).now_or_never().is_none());
    }
    settle().await;
    assert_eq!(readers.len(), 0);
    assert!(dropped.load(Ordering::SeqCst));
    assert!(is_not_open(&read_scripted(&readers).await));
}

/// Counts the wakes of the future it polls: an outstanding read is woken
/// exactly when its reader's task handed the answer over (or left).
#[derive(Default)]
struct Wakes(AtomicUsize);

impl std::task::Wake for Wakes {
    fn wake(self: Arc<Self>) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

impl Wakes {
    fn count(&self) -> usize {
        self.0.load(Ordering::SeqCst)
    }
}

/// Polls `read` once, with a waker that counts its wakes.
fn poll_counted<F: Future + Unpin>(read: &mut F) -> Arc<Wakes> {
    let wakes = Arc::new(Wakes::default());
    let waker = std::task::Waker::from(wakes.clone());
    let mut context = std::task::Context::from_waker(&waker);
    assert!(
        std::pin::Pin::new(read).poll(&mut context).is_pending(),
        "the read waits for its reader"
    );
    wakes
}

#[tokio::test]
async fn a_read_cancelled_after_its_frame_was_handed_over_ends_its_reader_without_a_record() {
    let chunk = [turn_block(), Bytes::from(text_block(1) + &text_block(2))].concat();
    let script = Script::new([Bytes::from(chunk)], Tail::Hang);
    let (reads, dropped) = (script.reads.clone(), script.dropped.clone());
    let readers = Readers::default();
    assert!(open_scripted(&readers, script, Always));
    {
        let mut read = Box::pin(read_scripted(&readers));
        let wakes = poll_counted(&mut read);
        settle().await;
        // The task handed the frame over and waits for the next read; the
        // read is dropped before it resumed to take that frame.
        assert_eq!(wakes.count(), 1, "the frame was handed over");
        assert_eq!(readers.len(), 1);
        assert!(!dropped.load(Ordering::SeqCst));
    }
    settle().await;
    assert_eq!(readers.len(), 0, "the reader left with the lost frame");
    assert!(
        dropped.load(Ordering::SeqCst),
        "the upstream body was dropped"
    );
    assert!(
        is_not_open(&read_scripted(&readers).await),
        "no read stays pending"
    );
    assert_eq!(reads.load(Ordering::SeqCst), 1, "nothing more was read");
}

#[tokio::test]
async fn a_release_ends_every_reader_and_a_reader_opened_before_it_is_refused() {
    let readers = Readers::default();
    let idle = Script::new([turn_block()], Tail::Hang);
    let idle_dropped = idle.dropped.clone();
    assert!(open_scripted(&readers, idle, Always));
    let busy = Script::new([turn_block()], Tail::Hang);
    let busy_dropped = busy.dropped.clone();
    let mut reader = Reader::new(busy, Always, MAX_API_BODY, None, 0);
    ready(reader.start()).expect("turn frame");
    let document = readers.document();
    assert!(readers.open(
        Opened {
            id: "str_busy".to_owned(),
            fence: scripted_fence(),
            turn_id: TURN.to_owned(),
            reader,
        },
        document,
    ));
    let fence = scripted_fence();
    let mut read = Box::pin(readers.read("str_busy", &fence));
    assert!((&mut read).now_or_never().is_none());
    settle().await;
    assert_eq!(readers.release(), 2);
    assert!(is_not_open(&read.await), "the replaced document's read");
    settle().await;
    assert!(idle_dropped.load(Ordering::SeqCst));
    assert!(busy_dropped.load(Ordering::SeqCst));
    assert_eq!(readers.len(), 0);
    // A command that started before the release registers nothing.
    let late = Script::new([turn_block()], Tail::Hang);
    let late_dropped = late.dropped.clone();
    let mut reader = Reader::new(late, Always, MAX_API_BODY, None, 0);
    ready(reader.start()).expect("turn frame");
    assert!(!readers.open(
        Opened {
            id: "str_late".to_owned(),
            fence: scripted_fence(),
            turn_id: TURN.to_owned(),
            reader,
        },
        document,
    ));
    assert!(late_dropped.load(Ordering::SeqCst));
    assert_eq!(readers.len(), 0);
}

#[tokio::test]
async fn dropping_the_registry_ends_its_readers() {
    let readers = Readers::default();
    let script = Script::new([turn_block()], Tail::Hang);
    let dropped = script.dropped.clone();
    assert!(open_scripted(&readers, script, Always));
    settle().await;
    drop(readers);
    settle().await;
    assert!(
        dropped.load(Ordering::SeqCst),
        "the task held the registry weakly"
    );
}

// ---------------------------------------------------------------------------
// Readers and the account against the fake server
// ---------------------------------------------------------------------------

fn read_request(fence: &NanoCloudHostFenceV1, id: &str) -> NanoCloudReadStreamRequestV2 {
    NanoCloudReadStreamRequestV2 {
        fence: fence.clone(),
        stream_id: id.to_owned(),
    }
}

fn close_request(fence: &NanoCloudHostFenceV1, id: &str) -> NanoCloudCloseStreamRequestV1 {
    NanoCloudCloseStreamRequestV1 {
        fence: fence.clone(),
        stream_id: id.to_owned(),
    }
}

fn stream_id_of(outcome: &NanoCloudSendOutcomeV1) -> String {
    match outcome {
        NanoCloudSendOutcomeV1::Streaming { stream_id, .. } => stream_id.clone(),
        other => panic!("not streaming: {other:?}"),
    }
}

/// Sends with a fed body whose first chunk holds the turn frame and
/// `events` text events; nothing is read.
async fn open_v2(
    server: &FakeNano,
    cloud: &NanoCloud,
    fence: &NanoCloudHostFenceV1,
    events: u64,
    truncated: bool,
) -> (String, mpsc::UnboundedSender<Bytes>) {
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(
        server,
        if truncated {
            CloudStream::Truncated(1 << 20, receiver)
        } else {
            CloudStream::Body(receiver)
        },
    );
    let journal: String = (1..=events).map(text_block).collect();
    sender
        .send(Bytes::from([turn_block(), Bytes::from(journal)].concat()))
        .expect("chunk");
    let answer = cloud.send_v2(send_request(fence)).await.expect("send");
    (stream_id_of(&answer.outcome), sender)
}

async fn read_v2(
    cloud: &NanoCloud,
    fence: &NanoCloudHostFenceV1,
    id: &str,
) -> NanoCloudReadOutcomeV2 {
    let answer = cloud
        .read_stream_v2(read_request(fence, id))
        .await
        .expect("read");
    assert_eq!((&answer.fence, answer.stream_id.as_str()), (fence, id));
    answer.outcome
}

fn frame_v2(outcome: NanoCloudReadOutcomeV2) -> StreamFrame {
    match outcome {
        NanoCloudReadOutcomeV2::Frame { turn_id, frame } => {
            assert_eq!(turn_id, TURN);
            *frame
        }
        NanoCloudReadOutcomeV2::NotOpen => panic!("not open"),
    }
}

fn me_reads(server: &FakeNano) -> u32 {
    server
        .state()
        .cloud
        .as_ref()
        .expect("cloud facade")
        .me_reads
}

fn fake_cloud(server: &FakeNano) -> std::sync::MutexGuard<'_, crate::testing::FakeState> {
    server.state()
}

#[tokio::test]
async fn frames_the_server_wrote_before_the_answer_wait_for_their_reads_in_order() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Body(receiver));
    // The whole turn is written before the send is even answered.
    let journal = text_block(1) + &text_block(2) + &complete_block(3);
    sender
        .send(Bytes::from([turn_block(), Bytes::from(journal)].concat()))
        .expect("chunk");
    let answer = cloud.send_v2(send_request(&fence)).await.expect("send");
    let id = stream_id_of(&answer.outcome);
    assert_eq!(
        to_value(&answer),
        json!({
            "protocol": 2,
            "fence": fence,
            "outcome": "streaming",
            "streamId": id,
            "turnId": TURN,
            "sessionId": SESSION,
        })
    );
    assert_eq!(cloud.open_readers(), 1, "registered before the answer");
    for seq in 1..=3 {
        assert_eq!(
            seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
            seq
        );
    }
    assert_eq!(
        frame_v2(read_v2(&cloud, &fence, &id).await),
        StreamFrame::End {
            end: StreamEnd::Complete,
            cursor: 3
        }
    );
    assert_eq!(cloud.open_readers(), 0);
    assert_eq!(
        read_v2(&cloud, &fence, &id).await,
        NanoCloudReadOutcomeV2::NotOpen
    );
    upstream_released(&sender).await;
    assert_eq!(
        calls_to(&server, "/cloud/chat/stream").len(),
        1,
        "sent once"
    );
}

#[tokio::test]
async fn a_second_read_is_refused_while_one_is_outstanding_and_reads_nothing() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 0, false).await;
    let mut first = Box::pin(cloud.read_stream_v2(read_request(&fence, &id)));
    assert!((&mut first).now_or_never().is_none(), "the body is silent");
    let before = requests(&server);
    assert_eq!(
        cloud.read_stream_v2(read_request(&fence, &id)).await,
        Err(NanoCloudErrorCodeV2::ReadPending.into())
    );
    assert_eq!(requests(&server), before);
    sender.send(Bytes::from(text_block(1))).expect("event");
    let answer = first.await.expect("the outstanding read still answers");
    assert_eq!(seq_of(Some(frame_v2(answer.outcome))), 1);
    // Answered: the next read is taken.
    let mut second = Box::pin(cloud.read_stream_v2(read_request(&fence, &id)));
    assert!((&mut second).now_or_never().is_none());
    sender.send(Bytes::from(text_block(2))).expect("event");
    let answer = second.await.expect("read");
    assert_eq!(seq_of(Some(frame_v2(answer.outcome))), 2);
}

#[tokio::test]
async fn close_drops_the_reader_without_a_request_and_answers_the_outstanding_read() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 1, false).await;
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
        1
    );
    let mut outstanding = Box::pin(cloud.read_stream_v2(read_request(&fence, &id)));
    assert!((&mut outstanding).now_or_never().is_none());
    let before = requests(&server);
    let closed = cloud
        .close_stream_v2(close_request(&fence, &id))
        .expect("close");
    assert_eq!(
        to_value(&closed),
        json!({ "protocol": 2, "fence": fence, "closed": true })
    );
    assert_eq!(
        frame_v2(outstanding.await.expect("read").outcome),
        StreamFrame::End {
            end: StreamEnd::Closed,
            cursor: 1
        }
    );
    upstream_released(&sender).await;
    assert_eq!(
        read_v2(&cloud, &fence, &id).await,
        NanoCloudReadOutcomeV2::NotOpen
    );
    assert!(
        !cloud
            .close_stream_v2(close_request(&fence, &id))
            .expect("close")
            .closed
    );
    assert_eq!(requests(&server), before, "no stop, no reconnect");
    assert!(calls_to(&server, "/stop").is_empty());
    assert_eq!(cloud.open_readers(), 0);
}

#[tokio::test]
async fn a_read_cancelled_after_its_frame_was_handed_over_releases_the_upstream_response() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 2, false).await;
    let before = requests(&server);
    {
        let mut read = Box::pin(cloud.read_stream_v2(read_request(&fence, &id)));
        let wakes = poll_counted(&mut read);
        settle().await;
        assert_eq!(wakes.count(), 1, "the frame was handed over");
        assert_eq!(cloud.open_readers(), 1);
    }
    assert_eq!(
        cloud
            .read_stream_v2(read_request(&fence, &id))
            .await
            .map(|answer| answer.outcome),
        Ok(NanoCloudReadOutcomeV2::NotOpen),
        "never read-pending: the reader left with the lost frame"
    );
    upstream_released(&sender).await;
    assert_eq!(cloud.open_readers(), 0);
    assert_eq!(requests(&server), before, "no stop, reconnect or resend");
}

#[tokio::test]
async fn v1_streams_and_v2_readers_never_cross() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (stream, _sender) = open_send(&server, &cloud, &fence, 1).await;
    let v1 = stream.id().to_owned();
    assert_eq!(
        read_v2(&cloud, &fence, &v1).await,
        NanoCloudReadOutcomeV2::NotOpen
    );
    assert!(
        !cloud
            .close_stream_v2(close_request(&fence, &v1))
            .expect("close")
            .closed
    );
    let (v2, _sender) = open_v2(&server, &cloud, &fence, 1, false).await;
    assert_ne!(v1, v2, "one id space");
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &v2).await))),
        1
    );
    // The v1 stream is untouched by both.
    assert!(stream.close().is_some());
}

#[tokio::test]
async fn an_idle_reader_is_dropped_when_its_custody_ends_and_its_frames_are_not_delivered() {
    // A sign-out: the fence is not admitted any more.
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 3, false).await;
    let before = requests(&server);
    account.sign_out(false).await.expect("signed out");
    upstream_released(&sender).await;
    assert_eq!(cloud.open_readers(), 0, "nobody read it");
    assert_eq!(
        cloud.read_stream_v2(read_request(&fence, &id)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    assert_eq!(requests(&server), before);

    // A round trip back to the same fence: admitted again after a context
    // read, but the old reader and its buffered frames are gone.
    for kind in ROUND_TRIPS {
        let (server, account, cloud) = cloud_server().await;
        let fence = open_location(&cloud).await;
        let (id, sender) = open_v2(&server, &cloud, &fence, 3, false).await;
        round_trip(kind, &server, &account, &cloud, &fence).await;
        upstream_released(&sender).await;
        assert_eq!(cloud.open_readers(), 0, "{kind:?}");
        let fresh = open_location(&cloud).await;
        assert_ne!(fresh, fence, "{kind:?}");
        assert_eq!(
            cloud.read_stream_v2(read_request(&fence, &id)).await,
            Err(NanoCloudErrorCodeV1::StaleFence.into()),
            "{kind:?}"
        );
        assert_eq!(
            read_v2(&cloud, &fresh, &id).await,
            NanoCloudReadOutcomeV2::NotOpen,
            "{kind:?}"
        );
    }
}

#[tokio::test]
async fn an_outstanding_read_answers_revoked_at_a_workspace_switch() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 1, false).await;
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
        1
    );
    let (read, ()) = tokio::join!(cloud.read_stream_v2(read_request(&fence, &id)), async {
        tokio::task::yield_now().await;
        switch_workspace(&account, "ws_synthetic02").await;
    });
    assert_eq!(frame_v2(read.expect("read").outcome), revoked_at(1));
    upstream_released(&sender).await;
    assert_eq!(cloud.open_readers(), 0);
}

#[tokio::test]
async fn a_release_ends_every_reader_and_a_send_answered_after_it_registers_none() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (idle, idle_sender) = open_v2(&server, &cloud, &fence, 1, false).await;
    let (busy, busy_sender) = open_v2(&server, &cloud, &fence, 0, false).await;
    let mut outstanding = Box::pin(cloud.read_stream_v2(read_request(&fence, &busy)));
    assert!((&mut outstanding).now_or_never().is_none());
    assert_eq!(cloud.release_readers(), 2);
    assert_eq!(
        outstanding.await.expect("read").outcome,
        NanoCloudReadOutcomeV2::NotOpen
    );
    upstream_released(&idle_sender).await;
    upstream_released(&busy_sender).await;
    assert_eq!(
        read_v2(&cloud, &fence, &idle).await,
        NanoCloudReadOutcomeV2::NotOpen
    );

    // A send that is answered after the release names no reader.
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Body(receiver));
    sender.send(turn_block()).expect("turn frame");
    let held = hold(&server, "send");
    let (answer, ()) = tokio::join!(cloud.send_v2(send_request(&fence)), async {
        held.arrived.notified().await;
        cloud.release_readers();
        held.release.notify_one();
    });
    assert_eq!(
        answer.expect("send").outcome,
        NanoCloudSendOutcomeV1::Interrupted
    );
    upstream_released(&sender).await;
    assert_eq!(cloud.open_readers(), 0);
    assert_eq!(
        calls_to(&server, "/cloud/chat/stream").len(),
        3,
        "nothing resent"
    );
}

// ---------------------------------------------------------------------------
// The account check of an end without the turn's outcome
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_stream_cut_by_a_device_revocation_answers_revoked_and_expires_the_account() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 1, true).await;
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
        1
    );
    // The server revoked the device and aborted the stream's connection.
    fake_cloud(&server)
        .cloud
        .as_mut()
        .expect("cloud")
        .me_refusal = Some((401, "device_revoked"));
    let checks = me_reads(&server);
    drop(sender);
    assert_eq!(frame_v2(read_v2(&cloud, &fence, &id).await), revoked_at(1));
    assert_eq!(me_reads(&server), checks + 1, "checked once");
    let status = account.status();
    assert_eq!(status.state, NanoAccountStateV1::Expired);
    assert_eq!(status.last_error, Some(crate::NanoError::DeviceRevoked));
    assert_eq!(
        cloud.read_stream_v2(read_request(&fence, &id)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    assert_eq!(
        calls_to(&server, "/cloud/chat/stream").len(),
        1,
        "never resent"
    );
    assert!(calls_to(&server, "/events").is_empty(), "never reconnected");
}

#[tokio::test]
async fn a_stream_that_ended_early_with_a_refused_credential_answers_revoked() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 1, false).await;
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
        1
    );
    {
        let mut state = fake_cloud(&server);
        // The access token and the refresh token are refused (an account cut off).
        state.current_access = "access-revoked".to_owned();
        state.valid_refresh = "refresh-revoked".to_owned();
    }
    drop(sender);
    assert_eq!(frame_v2(read_v2(&cloud, &fence, &id).await), revoked_at(1));
    assert_eq!(account.status().state, NanoAccountStateV1::Expired);
}

#[tokio::test]
async fn an_unreachable_server_leaves_an_interruption_and_the_account_as_they_were() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 1, true).await;
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
        1
    );
    fake_cloud(&server).cloud.as_mut().expect("cloud").me_lost = true;
    let (checks, revision) = (me_reads(&server), account.status().revision);
    drop(sender);
    assert_eq!(
        frame_v2(read_v2(&cloud, &fence, &id).await),
        StreamFrame::End {
            end: StreamEnd::Interrupted,
            cursor: 1
        }
    );
    assert_eq!(me_reads(&server), checks + 1);
    let status = account.status();
    assert_eq!(status.state, NanoAccountStateV1::SignedIn);
    assert_eq!(status.revision, revision, "nothing was published");
    // The location stays: an explicit reconnect under the same fence is admitted.
    fake_cloud(&server).cloud.as_mut().expect("cloud").me_lost = false;
    let (resumed_sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Body(receiver));
    resumed_sender.send(turn_block()).expect("turn frame");
    let resumed = cloud
        .turn_events_v2(events_request(&fence, 1))
        .await
        .expect("reconnect");
    assert!(matches!(
        resumed.outcome,
        NanoCloudTurnEventsOutcomeV1::Streaming { .. }
    ));
}

#[tokio::test]
async fn an_expired_access_token_is_refreshed_once_and_the_end_stays_ended() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 1, false).await;
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
        1
    );
    let grants = fake_cloud(&server).grants.len();
    // The server rotated the access token; the refresh token is still good.
    fake_cloud(&server).current_access = "access-rotated".to_owned();
    drop(sender);
    assert_eq!(
        frame_v2(read_v2(&cloud, &fence, &id).await),
        StreamFrame::End {
            end: StreamEnd::Ended,
            cursor: 1
        }
    );
    let state = fake_cloud(&server);
    assert_eq!(state.grants.len(), grants + 1, "one refresh");
    drop(state);
    assert_eq!(account.status().state, NanoAccountStateV1::SignedIn);
}

#[tokio::test]
async fn a_turn_outcome_needs_no_check_and_a_custody_change_during_one_answers_revoked() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (id, sender) = open_v2(&server, &cloud, &fence, 1, false).await;
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
        1
    );
    let checks = me_reads(&server);
    sender
        .send(Bytes::from(complete_block(2)))
        .expect("complete");
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
        2
    );
    assert_eq!(
        frame_v2(read_v2(&cloud, &fence, &id).await),
        StreamFrame::End {
            end: StreamEnd::Complete,
            cursor: 2
        }
    );
    assert_eq!(me_reads(&server), checks, "the outcome is known");

    // The check is held; a sign-out meanwhile answers at once.
    let (id, sender) = open_v2(&server, &cloud, &fence, 1, true).await;
    assert_eq!(
        seq_of(Some(frame_v2(read_v2(&cloud, &fence, &id).await))),
        1
    );
    let held = CloudHold::new();
    fake_cloud(&server).cloud.as_mut().expect("cloud").me_hold = Some(held.clone());
    drop(sender);
    let (read, ()) = tokio::join!(cloud.read_stream_v2(read_request(&fence, &id)), async {
        held.arrived.notified().await;
        account.sign_out(false).await.expect("signed out");
    });
    assert_eq!(frame_v2(read.expect("read").outcome), revoked_at(1));
    held.release.notify_one();
    assert_eq!(account.status().state, NanoAccountStateV1::SignedOut);
}

#[tokio::test]
async fn a_v1_stream_ends_after_the_same_check() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Truncated(1 << 20, receiver));
    sender.send(turn_block()).expect("turn frame");
    let mut stream = cloud
        .send(send_request(&fence))
        .await
        .expect("send")
        .stream
        .expect("streaming");
    fake_cloud(&server)
        .cloud
        .as_mut()
        .expect("cloud")
        .me_refusal = Some((401, "device_revoked"));
    drop(sender);
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(revoked_at(0))
    );
    assert_eq!(account.status().state, NanoAccountStateV1::Expired);
}

#[tokio::test]
async fn a_malformed_capability_refuses_the_context_without_touching_the_account() {
    let f = fixture();
    let server = FakeNano::start().await;
    let mut facade = FakeCloud::new(at(at(&f, "context"), "wire").clone());
    facade.meta_offer = Value::from("yes");
    server.state().cloud = Some(facade);
    let (account, _store) = server.signed_in().await;
    wait_for(&account, |status| status.entitlements.is_some()).await;
    let cloud = NanoCloud::new(account.clone(), false);
    let before = requests(&server);
    assert_eq!(
        cloud.context().await,
        Err(NanoCloudErrorCodeV1::UnsupportedServer.into())
    );
    assert_eq!(
        requests(&server),
        before,
        "no request: the discovery read it"
    );
    assert_eq!(account.status().state, NanoAccountStateV1::SignedIn);
    assert!(cloud_calls(&server).is_empty());
}
