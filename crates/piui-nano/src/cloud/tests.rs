//! Tests of the cloud module. All evidence is synthetic: the fixture
//! vectors shared with `apps/desktop/src/host-api/nanoCloudWire.test.ts`,
//! the pull reader over scripted bodies, and the client against the fake
//! server of `testing.rs`. No real Nano server serves these routes.

use std::collections::VecDeque;
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use bytes::Bytes;
use futures_util::FutureExt as _;
use http::Method;
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::{Notify, mpsc};

use super::cursor::{CursorStep, TurnCursor};
use super::sse::{SseDecoder, SseFrame};
use super::stream::{Binding, ChunkSource, Reader};
use super::wire::{Operation, Refusal};
use super::*;
use crate::net::{API_TIMEOUT, MAX_API_BODY};
use crate::status::NanoAccountStateV1;
use crate::testing::{CloudCall, CloudStream, FakeCloud, FakeNano, wait_for};
use crate::wire::tests::{server_fixture, ts_union};

mod case_actions;
mod cases;
mod catalog_lists;
mod custody;
mod dotnet;
mod family_context;
mod readers;
mod request_rules;

const FIXTURE: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/fixtures/unified-shell/nano-cloud-conversations-v1.json"
));
const LOCATION_FIXTURE: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/fixtures/unified-shell/work-location-v1.json"
));
const CONTRACT: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/nano-cloud-v1.ts"
));

const TURN: &str = "5f0c2a9e7b1d4c3a8e6f9b0a1c2d3e4f";
const SESSION: &str = "sess_synthetic01";

fn fixture() -> Value {
    serde_json::from_str(FIXTURE).expect("fixture json")
}

fn at<'a>(value: &'a Value, key: &str) -> &'a Value {
    value
        .get(key)
        .unwrap_or_else(|| panic!("fixture key {key}"))
}

fn text(value: &Value) -> &str {
    value.as_str().expect("fixture string")
}

fn list(value: &Value) -> &Vec<Value> {
    value.as_array().expect("fixture array")
}

fn number(value: &Value) -> u64 {
    value.as_u64().expect("fixture number")
}

fn to_value<T: Serialize>(value: T) -> Value {
    serde_json::to_value(value).expect("serializes")
}

/// Every transcript, the protocol errors included.
fn transcripts(f: &Value) -> Vec<&Value> {
    list(at(f, "transcripts"))
        .iter()
        .chain(list(at(f, "protocolErrors")))
        .collect()
}

fn transcript<'a>(f: &'a Value, name: &str) -> &'a Value {
    transcripts(f)
        .into_iter()
        .find(|t| text(at(t, "name")) == name)
        .unwrap_or_else(|| panic!("transcript {name}"))
}

/// The turn a transcript's request expects and its cursor.
fn request_of(t: &Value) -> (Option<String>, u64) {
    let request = at(t, "request");
    match text(at(request, "kind")) {
        "send" => (None, 0),
        _ => (
            Some(text(at(request, "turnId")).to_owned()),
            number(at(request, "after")),
        ),
    }
}

fn raw(t: &Value) -> Bytes {
    Bytes::from(text(at(t, "raw")).to_owned())
}

/// The blank-line separated blocks of an LF-framed transcript.
fn blocks(t: &Value) -> Vec<Bytes> {
    text(at(t, "raw"))
        .split_inclusive("\n\n")
        .map(|block| Bytes::from(block.to_owned()))
        .collect()
}

/// A future that must complete without waiting: scripted bodies are ready.
fn ready<F: Future>(future: F) -> F::Output {
    future.now_or_never().expect("ready without waiting")
}

// ---------------------------------------------------------------------------
// Scripted bodies and bindings
// ---------------------------------------------------------------------------

/// What a scripted body does after its chunks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tail {
    /// The clean end of the body.
    End,
    /// A transport failure (a reset or truncated body).
    Fail,
    /// Silence: the server holds the response open.
    Hang,
}

struct Script {
    chunks: VecDeque<Bytes>,
    tail: Tail,
    reads: Arc<AtomicUsize>,
    dropped: Arc<AtomicBool>,
}

impl Script {
    fn new(chunks: impl IntoIterator<Item = Bytes>, tail: Tail) -> Self {
        Self {
            chunks: chunks.into_iter().collect(),
            tail,
            reads: Arc::new(AtomicUsize::new(0)),
            dropped: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl Drop for Script {
    fn drop(&mut self) {
        self.dropped.store(true, Ordering::SeqCst);
    }
}

impl ChunkSource for Script {
    async fn next_chunk(&mut self) -> Result<Option<Bytes>, ()> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        if let Some(chunk) = self.chunks.pop_front() {
            return Ok(Some(chunk));
        }
        match self.tail {
            Tail::End => Ok(None),
            Tail::Fail => Err(()),
            Tail::Hang => std::future::pending().await,
        }
    }
}

/// A binding that never changes.
struct Always;

impl Binding for Always {
    fn current(&self) -> bool {
        true
    }

    async fn changed(&mut self) {
        std::future::pending::<()>().await;
    }
}

/// A binding the test revokes.
#[derive(Clone)]
struct Switch {
    on: Arc<AtomicBool>,
    changed: Arc<Notify>,
}

impl Switch {
    fn new() -> Self {
        Self {
            on: Arc::new(AtomicBool::new(true)),
            changed: Arc::new(Notify::new()),
        }
    }

    fn revoke(&self) {
        self.on.store(false, Ordering::SeqCst);
        self.changed.notify_one();
    }
}

impl Binding for Switch {
    fn current(&self) -> bool {
        self.on.load(Ordering::SeqCst)
    }

    async fn changed(&mut self) {
        self.changed.notified().await;
    }
}

/// What one reader delivered.
#[derive(Debug)]
struct Outcome {
    start: Value,
    events: Vec<JournalEvent>,
    end: StreamEnd,
    cursor: u64,
}

impl Outcome {
    fn delivered(&self) -> Value {
        to_value(&self.events)
    }
}

/// Reads a scripted stream to its end, without waiting.
fn read_all<S: ChunkSource, B: Binding>(mut reader: Reader<S, B>) -> Outcome {
    let start = match ready(reader.start()) {
        Ok(start) => json!({ "turnId": start.turn_id, "sessionId": start.session_id }),
        Err(end) => {
            assert!(ready(reader.pull()).is_none(), "nothing after an early end");
            return Outcome {
                start: Value::Null,
                events: Vec::new(),
                end,
                cursor: reader.cursor(),
            };
        }
    };
    let mut events = Vec::new();
    loop {
        match ready(reader.pull()).expect("a frame before the end") {
            StreamFrame::Event { event } => events.push(event),
            StreamFrame::End { end, cursor } => {
                assert!(ready(reader.pull()).is_none(), "nothing after the end");
                assert!(reader.ended());
                return Outcome {
                    start,
                    events,
                    end,
                    cursor,
                };
            }
        }
    }
}

fn reader_of(t: &Value, chunks: Vec<Bytes>, tail: Tail) -> Reader<Script, Always> {
    let (expected, after) = request_of(t);
    Reader::new(
        Script::new(chunks, tail),
        Always,
        MAX_API_BODY,
        expected,
        after,
    )
}

fn check(t: &Value, outcome: &Outcome, how: &str) {
    let name = text(at(t, "name"));
    assert_eq!(outcome.start, *at(t, "start"), "{name} {how}: turn frame");
    assert_eq!(
        outcome.delivered(),
        *at(t, "delivered"),
        "{name} {how}: delivered"
    );
    assert_eq!(to_value(outcome.end), *at(t, "end"), "{name} {how}: end");
    assert_eq!(
        outcome.cursor,
        number(at(t, "cursor")),
        "{name} {how}: cursor"
    );
}

// ---------------------------------------------------------------------------
// Fixture vectors
// ---------------------------------------------------------------------------

#[test]
fn fixture_frames_decode_and_step_as_listed() {
    let f = fixture();
    for t in transcripts(&f) {
        let name = text(at(t, "name"));
        let (expected, after) = request_of(t);
        let mut decoder = SseDecoder::new(MAX_API_BODY);
        let mut frames = VecDeque::new();
        decoder
            .feed(text(at(t, "raw")).as_bytes(), &mut frames)
            .expect("decodes");
        let mut cursor = TurnCursor::new(expected, after);
        for (index, listed) in list(at(t, "frames")).iter().enumerate() {
            let frame = frames
                .pop_front()
                .unwrap_or_else(|| panic!("{name}: frame {index} missing"));
            let wanted = match text(at(listed, "kind")) {
                "comment" => SseFrame::Comment,
                _ => SseFrame::Event {
                    id: at(listed, "id").as_str().map(str::to_owned),
                    event: text(at(listed, "event")).to_owned(),
                    data: text(at(listed, "data")).to_owned(),
                },
            };
            assert_eq!(frame, wanted, "{name}: frame {index}");
            let (verdict, problem) = match cursor.step(frame) {
                CursorStep::Ignore => ("ignore", None),
                CursorStep::Start(_) => ("start", None),
                CursorStep::Drop => ("drop", None),
                CursorStep::Accept(_) => ("accept", None),
                CursorStep::Problem(problem) => ("problem", Some(to_value(problem))),
            };
            assert_eq!(
                verdict,
                text(at(listed, "verdict")),
                "{name}: frame {index}"
            );
            if let Some(problem) = problem {
                assert_eq!(problem, *at(listed, "problem"), "{name}: frame {index}");
            }
            assert_eq!(
                cursor.last(),
                number(at(listed, "cursor")),
                "{name}: frame {index}"
            );
        }
    }
}

#[test]
fn fixture_transcripts_read_alike_at_every_chunk_boundary() {
    let f = fixture();
    let multibyte = raw(transcript(&f, "start-raw-utf8"));
    assert!(
        multibyte.iter().any(|byte| *byte >= 0x80),
        "the split vectors cut inside multi-byte characters"
    );
    for t in transcripts(&f) {
        let whole = raw(t);
        check(
            t,
            &read_all(reader_of(t, vec![whole.clone()], Tail::End)),
            "whole",
        );
        let bytes = (0..whole.len()).map(|i| whole.slice(i..=i)).collect();
        check(t, &read_all(reader_of(t, bytes, Tail::End)), "byte by byte");
        for split in 1..whole.len() {
            let chunks = vec![whole.slice(..split), whole.slice(split..)];
            check(
                t,
                &read_all(reader_of(t, chunks, Tail::End)),
                &format!("split at {split}"),
            );
        }
    }
}

#[test]
fn a_resent_send_is_deduplicated_by_the_cursor() {
    let f = fixture();
    let t = transcript(&f, "resend-replays-from-start");
    let webview = number(at(t, "webViewCursor"));
    let mut cursor = webview;
    let mut accepted = Vec::new();
    for seq in list(at(t, "delivered"))
        .iter()
        .map(|event| number(at(event, "seq")))
    {
        match cursor_verdict(cursor, seq) {
            CursorVerdict::Accept => {
                accepted.push(seq);
                cursor = seq;
            }
            CursorVerdict::Drop => {}
            CursorVerdict::Gap => panic!("a gap at {seq}"),
        }
    }
    let wanted: Vec<u64> = list(at(t, "webViewAccepted")).iter().map(number).collect();
    assert_eq!(accepted, wanted);
    // The host cursor of a reconnect drops the same events before delivery.
    let reader = Reader::new(
        Script::new([raw(t)], Tail::End),
        Always,
        MAX_API_BODY,
        Some(TURN.to_owned()),
        webview,
    );
    let outcome = read_all(reader);
    let seqs: Vec<u64> = list(&outcome.delivered())
        .iter()
        .map(|event| number(at(event, "seq")))
        .collect();
    assert_eq!(seqs, wanted);
    assert_eq!(outcome.end, StreamEnd::Complete);
}

#[test]
fn cursor_vectors_hold() {
    let f = fixture();
    for vector in list(at(&f, "cursorVectors")) {
        let verdict = match cursor_verdict(number(at(vector, "cursor")), number(at(vector, "seq")))
        {
            CursorVerdict::Accept => "accept",
            CursorVerdict::Drop => "drop",
            CursorVerdict::Gap => "gap",
        };
        assert_eq!(verdict, text(at(vector, "verdict")), "{vector}");
    }
}

#[test]
fn refused_answers_map_as_the_fixture_lists() {
    let f = fixture();
    for case in list(at(&f, "failures")) {
        let operation = match text(at(case, "operation")) {
            "context" => Operation::Context,
            "conversations" => Operation::Conversations,
            "history" => Operation::History,
            "send" => Operation::Send,
            "turnEvents" => Operation::TurnEvents,
            "turns" => Operation::Turns,
            "stop" => Operation::Stop,
            "approval" => Operation::Approval,
            other => panic!("operation {other}"),
        };
        let body = match at(case, "body") {
            Value::Null => Vec::new(),
            body => body.to_string().into_bytes(),
        };
        let status = u16::try_from(number(at(case, "status"))).expect("status");
        let wanted = case
            .get("outcome")
            .cloned()
            .unwrap_or_else(|| json!({ "error": at(case, "error") }));
        assert_eq!(
            refusal_value(wire::refusal(operation, status, &body)),
            wanted,
            "{}",
            at(case, "case")
        );
    }
}

/// A refusal as the fixture writes it: an outcome or `{ error }`.
fn refusal_value(refusal: Refusal) -> Value {
    match refusal {
        Refusal::Answered(session_id) => {
            json!({ "outcome": "answered", "sessionId": session_id })
        }
        Refusal::Busy => json!({ "outcome": "busy" }),
        Refusal::TurnLost => json!({ "outcome": "turn-lost" }),
        Refusal::Ambiguous => json!({ "outcome": "interrupted" }),
        Refusal::Error(code) => json!({ "error": code }),
    }
}

#[test]
fn refused_sends_establish_non_acceptance_only_as_the_fixture_lists() {
    let f = fixture();
    let cases = list(at(at(&f, "sendAcceptance"), "cases"));
    let mut definite = 0;
    for case in cases {
        let status = u16::try_from(number(at(case, "status"))).expect("status");
        let body = match case.get("rawBody") {
            Some(raw) => text(raw).as_bytes().to_vec(),
            None => match at(case, "body") {
                Value::Null => Vec::new(),
                body => body.to_string().into_bytes(),
            },
        };
        let answered = refusal_value(wire::send_refusal(status, &body));
        assert_eq!(&answered, at(case, "answer"), "{}", at(case, "case"));
        if answered != json!({ "outcome": "interrupted" }) {
            definite += 1;
            // A definite answer is the classification of the refusal itself.
            assert_eq!(
                answered,
                refusal_value(wire::refusal(Operation::Send, status, &body)),
                "{}",
                at(case, "case")
            );
        }
    }
    // Every (status, code) pair the facade answers before accepting a send.
    assert_eq!(definite, 16);
}

#[test]
fn server_records_pass_their_known_fields_only() {
    let f = fixture();
    let records = at(&f, "serverRecords");
    let pair = |key: &str| {
        (
            at(at(records, key), "wire").clone(),
            at(at(records, key), "host").clone(),
        )
    };
    let (wire_value, host) = pair("conversations");
    assert_eq!(
        to_value(wire::conversations(wire_value).expect("conversations")),
        host
    );
    let (wire_value, host) = pair("history");
    assert_eq!(
        to_value(wire::history_page(wire_value).expect("history")),
        host
    );
    let (wire_value, host) = pair("turns");
    assert_eq!(
        to_value(wire::turn_states(wire_value).expect("turns")),
        host
    );
    let (wire_value, host) = pair("stop");
    assert_eq!(to_value(wire::turn_state(wire_value).expect("stop")), host);
    for case in list(at(records, "invalid")) {
        let value = at(case, "wire").clone();
        let refused = match text(at(case, "kind")) {
            "conversations" => wire::conversations(value).is_none(),
            "history" => wire::history_page(value).is_none(),
            "turns" => wire::turn_states(value).is_none(),
            "stop" => wire::turn_state(value).is_none(),
            other => panic!("kind {other}"),
        };
        assert!(refused, "{}", at(case, "case"));
    }
    let blank = at(records, "blankSessions");
    let conversations = at(blank, "conversations");
    assert_eq!(
        to_value(wire::conversations(at(conversations, "wire").clone()).expect("blank")),
        *at(conversations, "host")
    );
    let turns = at(blank, "turns");
    assert_eq!(
        to_value(wire::turn_states(at(turns, "wire").clone()).expect("blank")),
        *at(turns, "host")
    );
}

#[test]
fn a_context_names_one_canonical_owner() {
    let f = fixture();
    let context = at(&f, "context");
    let workspace = text(at(context, "selectedWorkspaceId"));
    let generation = number(at(context, "accountGeneration"));
    let read = |value: &Value| wire::context(value.clone(), workspace, generation);
    let host = read(at(context, "wire"))
        .expect("valid")
        .expect("supported");
    assert_eq!(to_value(&host), *at(context, "host"));
    assert_eq!(host.location.key(), text(at(context, "locationKey")));
    let extra = read(at(context, "extraFieldsWire"))
        .expect("unknown fields are ignored")
        .expect("supported");
    assert_eq!(extra, host);
    for case in list(at(context, "invalidWire")) {
        assert!(read(at(case, "wire")).is_err(), "{}", at(case, "case"));
    }
    for case in list(at(context, "unsupportedWire")) {
        assert_eq!(read(at(case, "wire")), Ok(None), "{}", at(case, "case"));
    }
    let profiles = at(&f, "profileIds");
    for valid in list(at(profiles, "valid")) {
        assert!(is_profile_id(text(valid)), "{valid}");
    }
    for invalid in list(at(profiles, "invalid")) {
        assert!(!is_profile_id(text(invalid)), "{invalid}");
    }
}

#[test]
fn the_meta_capability_is_read_forward_compatibly() {
    let f = fixture();
    let offer =
        |meta: &Value| CloudConversationsOffer::of(&serde_json::to_vec(meta).expect("meta"));
    for case in list(at(at(&f, "meta"), "cases")) {
        let mut meta = server_fixture("meta");
        meta["capabilities"] = at(case, "capabilities").clone();
        let offered = match offer(&meta) {
            CloudConversationsOffer::Offered => Value::Bool(true),
            CloudConversationsOffer::NotOffered => Value::Bool(false),
            CloudConversationsOffer::Malformed => Value::Null,
        };
        assert_eq!(offered, *at(case, "offered"), "{}", at(case, "case"));
    }
    assert_eq!(
        offer(&json!({ "apiVersion": 1 })),
        CloudConversationsOffer::NotOffered
    );
}

#[test]
fn the_location_key_matches_the_frozen_key_vectors() {
    let vectors: Value = serde_json::from_str(LOCATION_FIXTURE).expect("location fixture");
    let mut cloud = 0;
    for vector in list(at(&vectors, "keyVectors")) {
        let location = at(vector, "location");
        if text(at(location, "kind")) != "cloud" {
            continue;
        }
        cloud += 1;
        let ours = NanoCloudLocationV1 {
            kind: NanoCloudKindV1::Cloud,
            account_id: text(at(location, "accountId")).to_owned(),
            workspace_id: text(at(location, "workspaceId")).to_owned(),
            profile_id: text(at(location, "profileId")).to_owned(),
        };
        assert_eq!(ours.key(), text(at(vector, "key")), "{vector}");
        assert_eq!(to_value(&ours), *location);
    }
    assert!(cloud > 0);
}

#[test]
fn host_events_and_answers_have_the_fixture_shape() {
    let f = fixture();
    let current = at(at(&f, "fenceCases"), "current");
    let fence = NanoCloudHostFenceV1 {
        location: text(at(current, "location")).to_owned(),
        account_generation: Some(number(at(current, "accountGeneration"))),
        custody_stamp: None,
    };
    let event = |frame: StreamFrame| {
        to_value(NanoCloudStreamEventV1 {
            protocol: NanoCloudProtocolV1,
            fence: fence.clone(),
            stream_id: "str_synthetic01".to_owned(),
            turn_id: TURN.to_owned(),
            frame,
        })
    };
    let mut events = Vec::new();
    for name in ["start", "journal-kinds"] {
        let t = transcript(&f, name);
        for journal in read_all(reader_of(t, vec![raw(t)], Tail::End)).events {
            events.push(event(StreamFrame::Event { event: journal }));
        }
    }
    for end in [
        StreamEnd::Complete,
        StreamEnd::Failed,
        StreamEnd::Ended,
        StreamEnd::Interrupted,
        StreamEnd::Revoked,
        StreamEnd::Closed,
        StreamEnd::ProtocolError {
            problem: ProtocolProblem::Gap,
        },
    ] {
        events.push(event(StreamFrame::End { end, cursor: 5 }));
    }
    assert_eq!(Value::from(events), *at(&f, "hostEvents"));

    let records = at(&f, "serverRecords");
    let streaming = |session_id: Option<&str>| NanoCloudSendOutcomeV1::Streaming {
        stream_id: "str_synthetic01".to_owned(),
        turn_id: TURN.to_owned(),
        session_id: session_id.map(str::to_owned),
    };
    let send = |outcome| {
        to_value(NanoCloudSendAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: fence.clone(),
            outcome,
        })
    };
    let events_answer = |outcome| {
        to_value(NanoCloudTurnEventsAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: fence.clone(),
            outcome,
        })
    };
    let turn = |value: &Value| wire::turn_state(value.clone()).expect("turn");
    let context = at(&f, "context");
    let host_context = wire::context(
        at(context, "wire").clone(),
        text(at(context, "selectedWorkspaceId")),
        number(at(context, "accountGeneration")),
    )
    .expect("context")
    .expect("supported");
    let answers = vec![
        ("send", send(streaming(None))),
        (
            "send",
            send(NanoCloudSendOutcomeV1::Answered {
                session_id: Some(SESSION.to_owned()),
            }),
        ),
        ("send", send(NanoCloudSendOutcomeV1::Busy)),
        ("send", send(NanoCloudSendOutcomeV1::Interrupted)),
        (
            "turnEvents",
            events_answer(NanoCloudTurnEventsOutcomeV1::Streaming {
                stream_id: "str_synthetic01".to_owned(),
                turn_id: TURN.to_owned(),
                session_id: Some(SESSION.to_owned()),
            }),
        ),
        (
            "turnEvents",
            events_answer(NanoCloudTurnEventsOutcomeV1::TurnLost),
        ),
        (
            "turnEvents",
            events_answer(NanoCloudTurnEventsOutcomeV1::Interrupted),
        ),
        (
            "conversations",
            to_value(NanoCloudConversationsAnswerV1 {
                protocol: NanoCloudProtocolV1,
                fence: fence.clone(),
                conversations: wire::conversations(
                    at(at(records, "conversations"), "wire").clone(),
                )
                .expect("conversations"),
            }),
        ),
        (
            "history",
            to_value(NanoCloudHistoryAnswerV1 {
                protocol: NanoCloudProtocolV1,
                fence: fence.clone(),
                page: wire::history_page(at(at(records, "history"), "wire").clone())
                    .expect("history"),
            }),
        ),
        (
            "turns",
            to_value(NanoCloudTurnsAnswerV1 {
                protocol: NanoCloudProtocolV1,
                fence: fence.clone(),
                turns: wire::turn_states(at(at(records, "turns"), "wire").clone()).expect("turns"),
            }),
        ),
        (
            "stop",
            to_value(NanoCloudTurnAnswerV1 {
                protocol: NanoCloudProtocolV1,
                fence: fence.clone(),
                turn: turn(at(at(records, "stop"), "wire")),
            }),
        ),
        (
            "approval",
            to_value(NanoCloudTurnAnswerV1 {
                protocol: NanoCloudProtocolV1,
                fence: fence.clone(),
                turn: turn(&list(at(at(records, "turns"), "wire"))[0]),
            }),
        ),
        (
            "closeStream",
            to_value(NanoCloudCloseStreamAnswerV1 {
                protocol: NanoCloudProtocolV1,
                fence: fence.clone(),
                closed: true,
            }),
        ),
        (
            "context",
            to_value(NanoCloudContextAnswerV1 {
                protocol: NanoCloudContextProtocolV3,
                context: Some(host_context),
            }),
        ),
        (
            "context",
            to_value(NanoCloudContextAnswerV1 {
                protocol: NanoCloudContextProtocolV3,
                context: None,
            }),
        ),
    ];
    let valid = list(at(at(&f, "hostAnswers"), "valid"));
    assert_eq!(answers.len(), valid.len());
    for ((command, ours), listed) in answers.iter().zip(valid) {
        assert_eq!(*command, text(at(listed, "command")));
        assert_eq!(ours, at(listed, "value"), "{command}");
    }
}

#[test]
fn contract_unions_match_the_rust_types() {
    let names = |values: Vec<Value>| -> Vec<String> {
        values.iter().map(|value| text(value).to_owned()).collect()
    };
    assert_eq!(
        ts_union(CONTRACT, "NanoCloudErrorCodeV1"),
        names(NanoCloudErrorCodeV1::ALL.iter().map(to_value).collect())
    );
    assert_eq!(
        ts_union(CONTRACT, "NanoCloudProtocolProblemV1"),
        names(ProtocolProblem::ALL.iter().map(to_value).collect())
    );
    assert_eq!(
        ts_union(CONTRACT, "NanoCloudApprovalChoiceV1"),
        names(
            [
                NanoCloudApprovalChoiceV1::Once,
                NanoCloudApprovalChoiceV1::Deny
            ]
            .iter()
            .map(to_value)
            .collect()
        )
    );
    assert_eq!(
        ts_union(CONTRACT, "NanoCloudCursorVerdictV1"),
        ["accept", "drop", "gap"]
    );
    // Every family code of the facade has its own meaning in the host.
    let envelope =
        |code: &str| json!({ "error": { "code": code, "message": "x", "retryable": false } });
    let family: Vec<(&str, Operation, u16, Refusal)> = vec![
        (
            "message_answered",
            Operation::Send,
            409,
            Refusal::Answered(None),
        ),
        ("turn_busy", Operation::Send, 409, Refusal::Busy),
        (
            "turn_not_found",
            Operation::TurnEvents,
            404,
            Refusal::TurnLost,
        ),
        (
            "turn_not_running",
            Operation::Approval,
            409,
            Refusal::Error(NanoCloudErrorCodeV1::TurnNotRunning),
        ),
        (
            "approval_not_pending",
            Operation::Approval,
            409,
            Refusal::Error(NanoCloudErrorCodeV1::ApprovalNotPending),
        ),
        (
            "session_not_found",
            Operation::History,
            404,
            Refusal::Error(NanoCloudErrorCodeV1::NotFound),
        ),
        (
            "agent_not_found",
            Operation::Send,
            404,
            Refusal::Error(NanoCloudErrorCodeV1::NotFound),
        ),
        (
            "profile_unavailable",
            Operation::Context,
            400,
            Refusal::Error(NanoCloudErrorCodeV1::ProfileUnavailable),
        ),
        (
            "profile_changed",
            Operation::Conversations,
            409,
            Refusal::Error(NanoCloudErrorCodeV1::StaleFence),
        ),
    ];
    assert_eq!(
        ts_union(CONTRACT, "NanoCloudServerErrorCodeV1"),
        family
            .iter()
            .map(|(code, ..)| (*code).to_owned())
            .collect::<Vec<_>>()
    );
    for (code, operation, status, wanted) in family {
        let body = envelope(code).to_string();
        assert_eq!(
            wire::refusal(operation, status, body.as_bytes()),
            wanted,
            "{code}"
        );
    }
    assert!(CONTRACT.contains(&format!(
        "export const NANO_CLOUD_EVENT_V1 = '{NANO_CLOUD_EVENT_V1}' as const;"
    )));
    assert!(CONTRACT.contains(&format!(
        "export const NANO_CLOUD_HISTORY_PAGE_MAX = {NANO_CLOUD_HISTORY_PAGE_MAX} as const;"
    )));
    assert!(CONTRACT.contains(&format!(
        "export const NANO_CLOUD_PROFILE_HEADER = '{PROFILE_HEADER}' as const;"
    )));
}

#[test]
fn request_rules_match_the_fixture() {
    let f = fixture();
    let requests = at(&f, "requests");
    let strings = |key: &str, valid: bool| -> Vec<String> {
        list(at(
            at(requests, key),
            if valid { "valid" } else { "invalid" },
        ))
        .iter()
        .map(|value| text(value).to_owned())
        .collect()
    };
    for (key, rule) in [
        ("clientMessageIds", is_client_message_id as fn(&str) -> bool),
        ("turnIds", is_turn_id),
        ("sessionIds", is_session_id),
    ] {
        for value in strings(key, true) {
            assert!(rule(&value), "{key} {value:?}");
        }
        for value in strings(key, false) {
            assert!(!rule(&value), "{key} {value:?}");
        }
    }
}

// ---------------------------------------------------------------------------
// The pull reader
// ---------------------------------------------------------------------------

fn turn_block() -> Bytes {
    Bytes::from(format!(
        "event: message\ndata: {}\n\n",
        json!({ "type": "turn", "turnId": TURN, "sessionId": SESSION })
    ))
}

fn text_block(seq: u64) -> String {
    format!(
        "id: {seq}\nevent: message\ndata: {}\n\n",
        json!({ "type": "text", "text": format!("часть {seq}"), "sessionId": SESSION })
    )
}

fn complete_block(seq: u64) -> String {
    format!("id: {seq}\nevent: complete\ndata: {{}}\n\n")
}

fn seq_of(frame: Option<StreamFrame>) -> u64 {
    match frame {
        Some(StreamFrame::Event {
            event:
                JournalEvent::Message { seq, .. }
                | JournalEvent::Complete { seq }
                | JournalEvent::Unknown { seq },
        }) => seq,
        other => panic!("not an event: {other:?}"),
    }
}

#[test]
fn a_slow_consumer_reads_one_chunk_at_a_time() {
    let first = [turn_block(), Bytes::from(text_block(1) + &text_block(2))].concat();
    let second = text_block(3) + &complete_block(4);
    let script = Script::new([Bytes::from(first), Bytes::from(second)], Tail::Hang);
    let reads = script.reads.clone();
    let mut reader = Reader::new(script, Always, MAX_API_BODY, None, 0);
    ready(reader.start()).expect("turn frame");
    assert_eq!((reads.load(Ordering::SeqCst), reader.buffered()), (1, 2));
    assert_eq!(seq_of(ready(reader.pull())), 1);
    assert_eq!((reads.load(Ordering::SeqCst), reader.buffered()), (1, 1));
    assert_eq!(seq_of(ready(reader.pull())), 2);
    assert_eq!((reads.load(Ordering::SeqCst), reader.buffered()), (1, 0));
    assert_eq!(seq_of(ready(reader.pull())), 3);
    assert_eq!((reads.load(Ordering::SeqCst), reader.buffered()), (2, 1));
    assert_eq!(seq_of(ready(reader.pull())), 4);
    assert!(!reader.reading(), "nothing is read after complete");
    assert_eq!(
        ready(reader.pull()),
        Some(StreamFrame::End {
            end: StreamEnd::Complete,
            cursor: 4
        })
    );
    // The silent tail was never asked for.
    assert_eq!(reads.load(Ordering::SeqCst), 2);
}

#[test]
fn revocation_ends_the_stream_before_buffered_frames_and_drops_the_body() {
    let chunk = [
        turn_block(),
        Bytes::from(text_block(1) + &text_block(2) + &text_block(3)),
    ]
    .concat();
    let script = Script::new([Bytes::from(chunk)], Tail::Hang);
    let dropped = script.dropped.clone();
    let switch = Switch::new();
    let mut reader = Reader::new(script, switch.clone(), MAX_API_BODY, None, 0);
    ready(reader.start()).expect("turn frame");
    assert_eq!(seq_of(ready(reader.pull())), 1);
    assert_eq!(reader.buffered(), 2);
    switch.revoke();
    assert_eq!(
        ready(reader.pull()),
        Some(StreamFrame::End {
            end: StreamEnd::Revoked,
            cursor: 1
        })
    );
    assert!(dropped.load(Ordering::SeqCst), "the body was dropped");
    assert_eq!(reader.buffered(), 0);
    assert!(ready(reader.pull()).is_none());
    assert!(
        reader.close().is_none(),
        "an ended stream does not close again"
    );
}

#[tokio::test]
async fn revocation_wakes_a_reader_waiting_on_a_silent_body() {
    let chunk = [turn_block(), Bytes::from(text_block(1))].concat();
    let script = Script::new([Bytes::from(chunk)], Tail::Hang);
    let dropped = script.dropped.clone();
    let switch = Switch::new();
    let mut reader = Reader::new(script, switch.clone(), MAX_API_BODY, None, 0);
    reader.start().await.expect("turn frame");
    assert_eq!(seq_of(reader.pull().await), 1);
    // API_TIMEOUT is the existing account-request bound, not a new policy.
    let (frame, ()) = tokio::time::timeout(API_TIMEOUT, async {
        tokio::join!(reader.pull(), async {
            tokio::task::yield_now().await;
            switch.revoke();
        })
    })
    .await
    .expect("the change woke the reader");
    assert_eq!(
        frame,
        Some(StreamFrame::End {
            end: StreamEnd::Revoked,
            cursor: 1
        })
    );
    assert!(dropped.load(Ordering::SeqCst));
}

#[test]
fn a_closed_reader_drops_its_body_without_reading() {
    let script = Script::new([turn_block()], Tail::Hang);
    let (reads, dropped) = (script.reads.clone(), script.dropped.clone());
    let mut reader = Reader::new(script, Always, MAX_API_BODY, None, 0);
    ready(reader.start()).expect("turn frame");
    assert_eq!(
        reader.close(),
        Some(StreamFrame::End {
            end: StreamEnd::Closed,
            cursor: 0
        })
    );
    assert!(dropped.load(Ordering::SeqCst));
    assert_eq!(reads.load(Ordering::SeqCst), 1);
    assert!(ready(reader.pull()).is_none());
}

#[test]
fn a_cut_resumes_from_the_cursor_without_loss_or_duplicates() {
    let f = fixture();
    for name in ["start", "start-raw-utf8"] {
        let t = transcript(&f, name);
        let whole = raw(t);
        let turn = blocks(t).remove(0);
        let wanted = at(t, "delivered").clone();
        let numbered: Vec<(u64, String)> = list(at(t, "frames"))
            .iter()
            .filter_map(|frame| {
                let id = at(frame, "id").as_str()?;
                Some((
                    id.parse().expect("seq"),
                    format!(
                        "id: {id}\nevent: {}\ndata: {}\n\n",
                        text(at(frame, "event")),
                        text(at(frame, "data"))
                    ),
                ))
            })
            .collect();
        let mut resumed = 0;
        for cut in 0..=whole.len() {
            let first = read_all(Reader::new(
                Script::new([whole.slice(..cut)], Tail::Fail),
                Always,
                MAX_API_BODY,
                None,
                0,
            ));
            if first.start.is_null() {
                // Cut before the turn frame was whole: no turn id, the outcome
                // is unknown and nothing can be resumed or resent.
                assert_eq!(first.end, StreamEnd::Interrupted, "{name} cut at {cut}");
                continue;
            }
            if first.end == StreamEnd::Complete {
                assert_eq!(first.delivered(), wanted, "{name} cut at {cut}");
                continue;
            }
            assert_eq!(first.end, StreamEnd::Interrupted, "{name} cut at {cut}");
            resumed += 1;
            // The server replays the journal after the cursor (`HermesChatTurn.Read`) ...
            let replay: String = numbered
                .iter()
                .filter(|(seq, _)| *seq > first.cursor)
                .map(|(_, block)| block.as_str())
                .collect();
            let after = read_all(Reader::new(
                Script::new([turn.clone(), Bytes::from(replay)], Tail::End),
                Always,
                MAX_API_BODY,
                Some(TURN.to_owned()),
                first.cursor,
            ));
            // ... and a resumed send replays it from seq 1; the cursor drops the rest.
            let from_start = read_all(Reader::new(
                Script::new([whole.clone()], Tail::End),
                Always,
                MAX_API_BODY,
                Some(TURN.to_owned()),
                first.cursor,
            ));
            for second in [after, from_start] {
                let mut joined = first.events.clone();
                joined.extend(second.events);
                assert_eq!(to_value(&joined), wanted, "{name} cut at {cut}");
                assert_eq!(second.end, StreamEnd::Complete, "{name} cut at {cut}");
            }
        }
        assert!(resumed > 0, "{name}: some cuts fell inside the journal");
    }
}

#[test]
fn oversized_frames_and_invalid_utf8_are_protocol_errors() {
    let problem = |problem| StreamFrame::End {
        end: StreamEnd::ProtocolError { problem },
        cursor: 0,
    };
    let turn = turn_block();
    let large = Bytes::from(format!(
        "id: 1\nevent: message\ndata: {}\n\n",
        json!({ "type": "text", "text": "x".repeat(256), "sessionId": null })
    ));
    let mut reader = Reader::new(
        Script::new([turn.clone(), large], Tail::Hang),
        Always,
        turn.len() + 16,
        None,
        0,
    );
    ready(reader.start()).expect("the turn frame fits");
    assert_eq!(
        ready(reader.pull()),
        Some(problem(ProtocolProblem::FrameTooLarge))
    );
    assert!(!reader.reading());

    let broken = Bytes::from_static(b"id: 1\nevent: message\ndata: \xff\n\n");
    let mut reader = Reader::new(
        Script::new([turn.clone(), broken], Tail::Hang),
        Always,
        MAX_API_BODY,
        None,
        0,
    );
    ready(reader.start()).expect("turn frame");
    assert_eq!(
        ready(reader.pull()),
        Some(problem(ProtocolProblem::InvalidUtf8))
    );

    // Frames decoded before a decoding failure are delivered first.
    let mixed = [
        turn,
        Bytes::from(text_block(1)),
        Bytes::from_static(b"data: \xc3\n"),
    ]
    .concat();
    let mut reader = Reader::new(
        Script::new([Bytes::from(mixed)], Tail::Hang),
        Always,
        MAX_API_BODY,
        None,
        0,
    );
    ready(reader.start()).expect("turn frame");
    assert_eq!(seq_of(ready(reader.pull())), 1);
    assert_eq!(
        ready(reader.pull()),
        Some(StreamFrame::End {
            end: StreamEnd::ProtocolError {
                problem: ProtocolProblem::InvalidUtf8
            },
            cursor: 1
        })
    );
}

// ---------------------------------------------------------------------------
// The client against the fake server
// ---------------------------------------------------------------------------

async fn cloud_server() -> (FakeNano, NanoAccount, NanoCloud) {
    let f = fixture();
    let server = FakeNano::start().await;
    server.state().cloud = Some(FakeCloud::new(at(at(&f, "context"), "wire").clone()));
    let (account, _store) = server.signed_in().await;
    wait_for(&account, |status| status.entitlements.is_some()).await;
    let cloud = NanoCloud::new(account.clone(), false);
    (server, account, cloud)
}

async fn open_location(cloud: &NanoCloud) -> NanoCloudHostFenceV1 {
    let context = cloud
        .context()
        .await
        .expect("context")
        .context
        .expect("a cloud location");
    assert!(
        context
            .custody_stamp
            .as_deref()
            .is_some_and(crate::pkce::is_custody_stamp),
        "host context always carries a valid opaque custody stamp"
    );
    NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp,
    }
}

fn cloud_calls(server: &FakeNano) -> Vec<CloudCall> {
    server
        .state()
        .cloud
        .as_ref()
        .expect("cloud facade")
        .calls
        .clone()
}

fn calls_to(server: &FakeNano, suffix: &str) -> Vec<CloudCall> {
    cloud_calls(server)
        .into_iter()
        .filter(|call| {
            call.uri
                .split('?')
                .next()
                .is_some_and(|path| path.ends_with(suffix))
        })
        .collect()
}

/// Every request the fake server received, cloud or not.
fn requests(server: &FakeNano) -> usize {
    server.state().clients.len()
}

fn push_stream(server: &FakeNano, stream: CloudStream) {
    server
        .state()
        .cloud
        .as_mut()
        .expect("cloud facade")
        .streams
        .push_back(stream);
}

fn answer(server: &FakeNano, route: &'static str, status: u16, body: Value) {
    server
        .state()
        .cloud
        .as_mut()
        .expect("cloud facade")
        .answers
        .insert(route, (status, body));
}

fn fenced(fence: &NanoCloudHostFenceV1) -> NanoCloudFencedRequestV1 {
    NanoCloudFencedRequestV1 {
        fence: fence.clone(),
    }
}

fn send_request(fence: &NanoCloudHostFenceV1) -> NanoCloudSendRequestV1 {
    NanoCloudSendRequestV1 {
        fence: fence.clone(),
        client_message_id: "msg-synthetic_01".to_owned(),
        session_id: None,
        message: "Привет".to_owned(),
        model: None,
    }
}

fn history_request(fence: &NanoCloudHostFenceV1, session: &str) -> NanoCloudHistoryRequestV1 {
    NanoCloudHistoryRequestV1 {
        fence: fence.clone(),
        session_id: session.to_owned(),
        offset: None,
        limit: None,
    }
}

fn events_request(fence: &NanoCloudHostFenceV1, after: u64) -> NanoCloudTurnEventsRequestV1 {
    NanoCloudTurnEventsRequestV1 {
        fence: fence.clone(),
        turn_id: TURN.to_owned(),
        after,
    }
}

fn stop_request(fence: &NanoCloudHostFenceV1) -> NanoCloudStopRequestV1 {
    NanoCloudStopRequestV1 {
        fence: fence.clone(),
        turn_id: TURN.to_owned(),
    }
}

fn approval_request(fence: &NanoCloudHostFenceV1) -> NanoCloudApprovalRequestV1 {
    NanoCloudApprovalRequestV1 {
        fence: fence.clone(),
        turn_id: TURN.to_owned(),
        request_id: "apr_synthetic01".to_owned(),
        choice: NanoCloudApprovalChoiceV1::Once,
    }
}

/// The refusal codes of every fenced command under `fence`.
async fn refusals(cloud: &NanoCloud, fence: &NanoCloudHostFenceV1) -> Vec<NanoCloudErrorCodeV1> {
    vec![
        cloud
            .conversations(fenced(fence))
            .await
            .expect_err("conversations")
            .code,
        cloud
            .history(history_request(fence, SESSION))
            .await
            .expect_err("history")
            .code,
        cloud
            .send(send_request(fence))
            .await
            .expect_err("send")
            .code,
        cloud
            .turn_events(events_request(fence, 0))
            .await
            .expect_err("events")
            .code,
        cloud.turns(fenced(fence)).await.expect_err("turns").code,
        cloud
            .stop(stop_request(fence))
            .await
            .expect_err("stop")
            .code,
        cloud
            .approval(approval_request(fence))
            .await
            .expect_err("approval")
            .code,
    ]
}

/// Opens a send stream whose body the test feeds; the turn frame and the
/// first `events` text events are sent before the send.
async fn open_send(
    server: &FakeNano,
    cloud: &NanoCloud,
    fence: &NanoCloudHostFenceV1,
    events: u64,
) -> (TurnStream, mpsc::UnboundedSender<Bytes>) {
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(server, CloudStream::Body(receiver));
    sender.send(turn_block()).expect("turn frame");
    for seq in 1..=events {
        sender.send(Bytes::from(text_block(seq))).expect("event");
    }
    let result = cloud.send(send_request(fence)).await.expect("send");
    let mut stream = result.stream.expect("streaming");
    for seq in 1..=events {
        assert_eq!(seq_of(stream.next().await.map(|event| event.frame)), seq);
    }
    (stream, sender)
}

async fn upstream_released(sender: &mpsc::UnboundedSender<Bytes>) {
    // API_TIMEOUT is the existing account-request bound, not a new policy.
    tokio::time::timeout(API_TIMEOUT, sender.closed())
        .await
        .expect("the upstream body was dropped");
}

fn revoked_at(cursor: u64) -> StreamFrame {
    StreamFrame::End {
        end: StreamEnd::Revoked,
        cursor,
    }
}

#[tokio::test]
async fn the_context_needs_the_capability_of_the_discovered_meta_document() {
    let f = fixture();
    let (server, account, cloud) = cloud_server().await;
    // The account's own discovery read the meta document, once; the cloud
    // module reads its capability from there and makes no meta request.
    let meta_reads = || server.state().cloud.as_ref().expect("cloud").meta_reads;
    let discovered = meta_reads();
    assert_eq!(discovered, 1);
    let fence = open_location(&cloud).await;
    assert_eq!(meta_reads(), discovered, "no meta request of its own");
    let wanted = at(&f, "context");
    assert_eq!(fence.location, text(at(wanted, "locationKey")));
    assert_eq!(fence.account_generation, Some(account.generation().value()));
    let calls = cloud_calls(&server);
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].method, Method::GET);
    assert_eq!(
        calls[0].uri,
        "/api/desktop/v1/workspaces/ws_synthetic01/cloud/context"
    );
    assert_eq!(calls[0].authorization, "Bearer access-1");
    assert_eq!(calls[0].accept, "application/json");
    assert_eq!(open_location(&cloud).await, fence);
    assert_eq!(meta_reads(), discovered, "no meta request of its own");

    // A context without a supported family ends the cloud location.
    answer(
        &server,
        "context",
        200,
        at(&list(at(wanted, "unsupportedWire"))[0], "wire").clone(),
    );
    assert_eq!(cloud.context().await.expect("context").context, None);
    assert_eq!(
        cloud.conversations(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    // Answers outside the contract and refusals leave nothing behind.
    answer(
        &server,
        "context",
        200,
        at(&list(at(wanted, "invalidWire"))[0], "wire").clone(),
    );
    assert_eq!(
        cloud.context().await,
        Err(NanoCloudErrorCodeV1::UnsupportedServer.into())
    );
    answer(
        &server,
        "context",
        400,
        json!({ "error": { "code": "profile_unavailable", "message": "x", "retryable": false } }),
    );
    assert_eq!(
        cloud.context().await,
        Err(NanoCloudErrorCodeV1::ProfileUnavailable.into())
    );
}

#[tokio::test]
async fn a_server_without_the_capability_or_a_plan_without_cloud_gets_no_cloud_request() {
    let server = FakeNano::start().await;
    let (account, _store) = server.signed_in().await;
    wait_for(&account, |status| status.entitlements.is_some()).await;
    let cloud = NanoCloud::new(account, false);
    let before = requests(&server);
    assert_eq!(cloud.context().await.expect("context").context, None);
    // The capability is the one of the meta document the account's
    // discovery read: not offered, so not even a meta request.
    assert_eq!(requests(&server), before, "no request at all");
    assert_eq!(cloud.context().await.expect("context").context, None);
    assert_eq!(requests(&server), before, "no request at all");

    let f = fixture();
    let server = FakeNano::start().await;
    server.state().cloud = Some(FakeCloud::new(at(at(&f, "context"), "wire").clone()));
    server.state().entitlements["features"]["cloud"] = Value::Bool(false);
    let (account, _store) = server.signed_in().await;
    wait_for(&account, |status| status.entitlements.is_some()).await;
    let cloud = NanoCloud::new(account, false);
    let before = requests(&server);
    assert_eq!(cloud.context().await.expect("context").context, None);
    assert_eq!(requests(&server), before);
}

#[tokio::test]
async fn safe_mode_signed_out_and_stale_fences_make_no_nano_request() {
    let f = fixture();
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let generation = fence.account_generation.expect("generation");

    let safe = NanoCloud::new(account.clone(), true);
    let before = requests(&server);
    assert_eq!(safe.context().await.expect("context").context, None);
    assert_eq!(
        refusals(&safe, &fence).await,
        vec![NanoCloudErrorCodeV1::SafeMode; 7]
    );
    assert_eq!(requests(&server), before);

    // The fixture's fence cases against the live location (the fake server
    // has the fixture's identity; generations are shifted to the live one).
    let cases = at(&f, "fenceCases");
    let fixture_generation = number(at(at(cases, "current"), "accountGeneration"));
    for case in list(at(cases, "cases")) {
        let listed = at(case, "fence");
        let candidate = NanoCloudHostFenceV1 {
            location: text(at(listed, "location")).to_owned(),
            // Any value but the live generation is stale; wrapping keeps an
            // "older" generation representable when the live one is 0.
            account_generation: at(listed, "accountGeneration").as_u64().map(|listed| {
                generation
                    .wrapping_add(listed)
                    .wrapping_sub(fixture_generation)
            }),
            custody_stamp: fence.custody_stamp.clone(),
        };
        let before = requests(&server);
        let answered = cloud.conversations(fenced(&candidate)).await;
        match text(at(case, "verdict")) {
            "accept" => {
                assert!(answered.is_ok(), "{}", at(case, "case"));
                assert_eq!(requests(&server), before + 1);
            }
            _ => {
                assert_eq!(
                    answered,
                    Err(NanoCloudErrorCodeV1::StaleFence.into()),
                    "{}",
                    at(case, "case")
                );
                assert_eq!(
                    refusals(&cloud, &candidate).await,
                    vec![NanoCloudErrorCodeV1::StaleFence; 7]
                );
                assert_eq!(requests(&server), before, "{}", at(case, "case"));
            }
        }
    }

    // Missing or mismatched custody stamp is refused before any network call.
    for bad_stamp in [
        None,
        Some("AAAAAAAAAAAAAAAAAAAAAA".to_owned()),
        Some(String::new()),
    ] {
        let candidate = NanoCloudHostFenceV1 {
            custody_stamp: bad_stamp,
            ..fence.clone()
        };
        let before = requests(&server);
        assert_eq!(
            refusals(&cloud, &candidate).await,
            vec![NanoCloudErrorCodeV1::StaleFence; 7]
        );
        assert_eq!(requests(&server), before);
    }

    account.sign_out(false).await.expect("signed out");
    let before = requests(&server);
    assert_eq!(cloud.context().await.expect("context").context, None);
    assert_eq!(
        refusals(&cloud, &fence).await,
        vec![NanoCloudErrorCodeV1::StaleFence; 7]
    );
    assert_eq!(requests(&server), before);
}

#[tokio::test]
async fn reads_pass_known_fields_and_repeat_the_fence() {
    let f = fixture();
    let records = at(&f, "serverRecords");
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let record = |key: &str, side: &str| at(at(records, key), side).clone();
    answer(&server, "sessions", 200, record("conversations", "wire"));
    answer(&server, "messages", 200, record("history", "wire"));
    answer(&server, "turns", 200, record("turns", "wire"));
    answer(&server, "stop", 202, record("stop", "wire"));
    answer(
        &server,
        "approval",
        200,
        list(&record("turns", "wire"))[0].clone(),
    );

    let conversations = cloud
        .conversations(fenced(&fence))
        .await
        .expect("conversations");
    assert_eq!(
        to_value(&conversations),
        json!({ "protocol": 1, "fence": fence, "conversations": record("conversations", "host") })
    );
    let mut paged = history_request(&fence, SESSION);
    paged.offset = Some(0);
    paged.limit = Some(50);
    let history = cloud.history(paged).await.expect("history");
    assert_eq!(
        to_value(&history),
        json!({ "protocol": 1, "fence": fence, "page": record("history", "host") })
    );
    cloud
        .history(history_request(&fence, SESSION))
        .await
        .expect("latest page");
    let turns = cloud.turns(fenced(&fence)).await.expect("turns");
    assert_eq!(to_value(&turns)["turns"], record("turns", "host"));
    let stopped = cloud.stop(stop_request(&fence)).await.expect("stop");
    assert_eq!(to_value(&stopped)["turn"], record("stop", "host"));
    let decided = cloud
        .approval(approval_request(&fence))
        .await
        .expect("approval");
    assert_eq!(
        to_value(&decided)["turn"],
        list(&record("turns", "host"))[0]
    );
    for echoed in [
        &conversations.fence,
        &history.fence,
        &turns.fence,
        &stopped.fence,
        &decided.fence,
    ] {
        assert_eq!(echoed, &fence);
    }

    let base = "/api/desktop/v1/workspaces/ws_synthetic01/cloud";
    let calls = cloud_calls(&server);
    let uris: Vec<(Method, String)> = calls
        .iter()
        .map(|call| (call.method.clone(), call.uri.clone()))
        .collect();
    assert_eq!(
        uris,
        vec![
            (Method::GET, format!("{base}/context")),
            (Method::GET, format!("{base}/sessions")),
            (
                Method::GET,
                format!("{base}/sessions/{SESSION}/messages?offset=0&limit=50")
            ),
            (Method::GET, format!("{base}/sessions/{SESSION}/messages")),
            (Method::GET, format!("{base}/chat/turns")),
            (Method::POST, format!("{base}/chat/turns/{TURN}/stop")),
            (Method::POST, format!("{base}/chat/turns/{TURN}/approval")),
        ]
    );
    for call in &calls {
        assert_eq!(call.authorization, "Bearer access-1");
        assert_eq!(call.accept, "application/json");
    }
    let approval: Value = serde_json::from_slice(&calls[6].body).expect("approval body");
    assert_eq!(
        approval,
        json!({ "requestId": "apr_synthetic01", "choice": "once" })
    );
}

#[tokio::test]
async fn requests_outside_their_rules_make_no_request() {
    let f = fixture();
    let rules = at(&f, "requests");
    let invalid = |key: &str| list(at(at(rules, key), "invalid")).clone();
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let before = requests(&server);
    let refused = Err(NanoCloudErrorV1::from(NanoCloudErrorCodeV1::Invalid));
    for id in invalid("clientMessageIds") {
        let mut request = send_request(&fence);
        request.client_message_id = text(&id).to_owned();
        assert_eq!(cloud.send(request).await.map(|_| ()), refused, "{id}");
    }
    for message in invalid("messages") {
        let mut request = send_request(&fence);
        request.message = text(&message).to_owned();
        assert_eq!(cloud.send(request).await.map(|_| ()), refused, "{message}");
    }
    for session in invalid("sessionIds") {
        let session = text(&session);
        assert_eq!(
            cloud
                .history(history_request(&fence, session))
                .await
                .map(|_| ()),
            refused
        );
        let mut request = send_request(&fence);
        request.session_id = Some(session.to_owned());
        assert_eq!(
            cloud.send(request).await.map(|_| ()),
            refused,
            "{session:?}"
        );
    }
    for turn in invalid("turnIds") {
        let turn = text(&turn).to_owned();
        let mut events = events_request(&fence, 0);
        events.turn_id.clone_from(&turn);
        assert_eq!(cloud.turn_events(events).await.map(|_| ()), refused);
        let mut stop = stop_request(&fence);
        stop.turn_id.clone_from(&turn);
        assert_eq!(cloud.stop(stop).await.map(|_| ()), refused);
        let mut approval = approval_request(&fence);
        approval.turn_id = turn;
        assert_eq!(cloud.approval(approval).await.map(|_| ()), refused);
    }
    for request_id in invalid("approvalRequestIds") {
        let mut approval = approval_request(&fence);
        approval.request_id = text(&request_id).to_owned();
        assert_eq!(cloud.approval(approval).await.map(|_| ()), refused);
    }
    for limit in invalid("historyLimits") {
        let mut history = history_request(&fence, SESSION);
        history.limit = Some(u32::try_from(number(&limit)).expect("limit"));
        assert_eq!(cloud.history(history).await.map(|_| ()), refused, "{limit}");
    }
    // Numbers a request cannot carry are refused when decoding the request;
    // representable ones outside the server's rule by the client.
    for offset in invalid("historyOffsets") {
        let request = json!({ "fence": fence, "sessionId": SESSION, "offset": offset });
        match serde_json::from_value::<NanoCloudHistoryRequestV1>(request) {
            Err(_) => {}
            Ok(request) => assert_eq!(
                cloud.history(request).await.map(|_| ()),
                refused,
                "{offset}"
            ),
        }
    }
    for after in invalid("afters") {
        let request = json!({ "fence": fence, "turnId": TURN, "after": after });
        match serde_json::from_value::<NanoCloudTurnEventsRequestV1>(request) {
            Err(_) => {}
            Ok(request) => assert_eq!(
                cloud.turn_events(request).await.map(|_| ()),
                refused,
                "{after}"
            ),
        }
    }
    assert_eq!(
        requests(&server),
        before,
        "no request for an invalid command"
    );
    // Unknown request fields are refused when decoding.
    let extra = json!({ "fence": fence, "turnId": TURN, "after": 0, "replay": true });
    assert!(serde_json::from_value::<NanoCloudTurnEventsRequestV1>(extra).is_err());
    let owner = json!({ "fence": { "location": fence.location, "accountGeneration": 1, "ownerGeneration": 2 } });
    assert!(serde_json::from_value::<NanoCloudFencedRequestV1>(owner).is_err());

    // A valid session id is one percent-encoded path segment.
    let segments = [
        ("20261115_100000_a1b2c3", "20261115_100000_a1b2c3"),
        ("a.b", "a.b"),
        ("...", "..."),
        ("сессия", "%D1%81%D0%B5%D1%81%D1%81%D0%B8%D1%8F"),
        ("a b", "a%20b"),
        ("a?b#c", "a%3Fb%23c"),
    ];
    for (session, segment) in segments {
        assert_eq!(
            cloud
                .history(history_request(&fence, session))
                .await
                .map(|_| ()),
            Err(NanoCloudErrorCodeV1::NotFound.into())
        );
        let last = cloud_calls(&server).pop().expect("history call");
        assert_eq!(
            last.uri,
            format!("/api/desktop/v1/workspaces/ws_synthetic01/cloud/sessions/{segment}/messages")
        );
    }
}

#[tokio::test]
async fn a_send_streams_its_turn_once_and_releases_the_body_at_complete() {
    let f = fixture();
    let t = transcript(&f, "start");
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Body(receiver));
    for block in blocks(t) {
        sender.send(block).expect("chunk");
    }
    let result = cloud.send(send_request(&fence)).await.expect("send");
    let mut stream = result.stream.expect("streaming");
    assert_eq!(
        to_value(&result.answer),
        json!({
            "protocol": 1,
            "fence": fence,
            "outcome": "streaming",
            "streamId": stream.id(),
            "turnId": TURN,
            "sessionId": null,
        })
    );
    assert_eq!(
        (stream.turn_id(), stream.session_id(), stream.fence()),
        (TURN, None, &fence)
    );
    let mut events = Vec::new();
    let end = loop {
        let event = stream.next().await.expect("frame");
        assert_eq!(
            (
                &event.fence,
                event.turn_id.as_str(),
                event.stream_id.as_str()
            ),
            (&fence, TURN, stream.id())
        );
        match event.frame {
            StreamFrame::Event { event } => events.push(event),
            StreamFrame::End { end, cursor } => break (end, cursor),
        }
    };
    assert_eq!(to_value(&events), *at(t, "delivered"));
    assert_eq!(end, (StreamEnd::Complete, 5));
    assert!(stream.next().await.is_none());
    upstream_released(&sender).await;
    let sends = calls_to(&server, "/cloud/chat/stream");
    assert_eq!(sends.len(), 1, "the message is sent once");
    assert_eq!(sends[0].method, Method::POST);
    assert_eq!(sends[0].accept, "text/event-stream");
    assert_eq!(sends[0].authorization, "Bearer access-1");
    let body: Value = serde_json::from_slice(&sends[0].body).expect("send body");
    assert_eq!(
        body,
        json!({ "message": "Привет", "model": null, "sessionId": null, "clientMessageId": "msg-synthetic_01" })
    );
}

#[tokio::test]
async fn sign_out_during_a_stream_revokes_it_and_cuts_the_upstream_body() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (mut stream, sender) = open_send(&server, &cloud, &fence, 1).await;
    let before = requests(&server);
    let signer = account.clone();
    let (frame, signed_out) = tokio::time::timeout(API_TIMEOUT, async {
        tokio::join!(stream.next(), async {
            tokio::task::yield_now().await;
            signer.sign_out(false).await
        })
    })
    .await
    .expect("the sign-out woke the stream");
    signed_out.expect("signed out");
    assert_eq!(frame.map(|event| event.frame), Some(revoked_at(1)));
    upstream_released(&sender).await;
    assert!(stream.next().await.is_none());
    assert_eq!(requests(&server), before, "no request after the sign-out");
    assert_eq!(
        cloud.turns(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
}

#[tokio::test]
async fn frames_already_read_are_not_delivered_after_a_sign_out() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Body(receiver));
    let chunk = [
        turn_block(),
        Bytes::from(text_block(1) + &text_block(2) + &text_block(3)),
    ]
    .concat();
    sender.send(Bytes::from(chunk)).expect("chunk");
    let mut stream = cloud
        .send(send_request(&fence))
        .await
        .expect("send")
        .stream
        .expect("streaming");
    assert_eq!(seq_of(stream.next().await.map(|event| event.frame)), 1);
    account.sign_out(false).await.expect("signed out");
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(revoked_at(1))
    );
    upstream_released(&sender).await;
}

#[tokio::test]
async fn device_revocation_during_a_stream_revokes_it() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (mut stream, sender) = open_send(&server, &cloud, &fence, 1).await;
    server.state().cloud.as_mut().expect("cloud").refuse_auth = Some("device_revoked");
    assert_eq!(
        cloud.turns(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::DeviceRevoked.into())
    );
    assert_eq!(account.status().state, NanoAccountStateV1::Expired);
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(revoked_at(1))
    );
    upstream_released(&sender).await;
}

#[tokio::test]
async fn a_workspace_switch_or_a_new_location_revokes_the_stream() {
    let (server, account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (mut stream, sender) = open_send(&server, &cloud, &fence, 1).await;
    account
        .select_workspace("ws_synthetic02")
        .await
        .expect("workspace");
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(revoked_at(1))
    );
    upstream_released(&sender).await;
    assert_eq!(
        cloud.conversations(fenced(&fence)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );

    wait_for(&account, |status| {
        status
            .entitlements
            .as_ref()
            .is_some_and(|entitlements| entitlements.workspace_id == "ws_synthetic02")
    })
    .await;
    let second = open_location(&cloud).await;
    assert_ne!(second, fence);
    let (mut stream, sender) = open_send(&server, &cloud, &second, 1).await;
    // The server now names another profile for the account in this workspace.
    server.state().cloud.as_mut().expect("cloud").context["profileId"] = Value::from("prf_102");
    let third = open_location(&cloud).await;
    assert_ne!(third, second);
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(revoked_at(1))
    );
    upstream_released(&sender).await;
    assert_eq!(
        cloud.turns(fenced(&second)).await,
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    cloud
        .turns(fenced(&third))
        .await
        .expect("the new location is current");
}

#[tokio::test]
async fn a_cut_stream_resumes_only_by_an_explicit_reconnect_after_the_cursor() {
    let f = fixture();
    let t = transcript(&f, "start");
    let parts = blocks(t);
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (sender, receiver) = mpsc::unbounded_channel();
    let declared = u64::try_from(raw(t).len()).expect("length");
    push_stream(&server, CloudStream::Truncated(declared, receiver));
    for block in &parts[..3] {
        sender.send(block.clone()).expect("chunk");
    }
    sender
        .send(parts[3].slice(..parts[3].len() / 2))
        .expect("half a frame");
    let mut stream = cloud
        .send(send_request(&fence))
        .await
        .expect("send")
        .stream
        .expect("streaming");
    assert_eq!(seq_of(stream.next().await.map(|event| event.frame)), 1);
    assert_eq!(seq_of(stream.next().await.map(|event| event.frame)), 2);
    drop(sender);
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(StreamFrame::End {
            end: StreamEnd::Interrupted,
            cursor: 2
        })
    );
    assert_eq!(stream.cursor(), 2);
    assert_eq!(
        calls_to(&server, "/cloud/chat/stream").len(),
        1,
        "nothing is resent"
    );

    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Body(receiver));
    sender.send(parts[0].clone()).expect("turn frame");
    for block in &parts[3..] {
        sender.send(block.clone()).expect("chunk");
    }
    let resumed = cloud
        .turn_events(events_request(&fence, stream.cursor()))
        .await
        .expect("reconnect");
    let mut resumed_stream = resumed.stream.expect("streaming");
    assert_eq!(to_value(&resumed.answer)["outcome"], json!("streaming"));
    let mut seqs = Vec::new();
    let end = loop {
        match resumed_stream.next().await.expect("frame").frame {
            StreamFrame::Event { event } => seqs.push(to_value(&event)["seq"].clone()),
            StreamFrame::End { end, cursor } => break (end, cursor),
        }
    };
    assert_eq!(seqs, vec![json!(3), json!(4), json!(5)]);
    assert_eq!(end, (StreamEnd::Complete, 5));
    let reconnects = calls_to(&server, "/events");
    assert_eq!(reconnects.len(), 1);
    assert_eq!(
        reconnects[0].uri,
        format!("/api/desktop/v1/workspaces/ws_synthetic01/cloud/chat/turns/{TURN}/events?after=2")
    );
    assert_eq!(reconnects[0].accept, "text/event-stream");
    assert_eq!(
        calls_to(&server, "/cloud/chat/stream").len(),
        1,
        "nothing is resent"
    );
}

#[tokio::test]
async fn a_turn_lost_to_a_server_restart_is_reported_and_never_resent() {
    let f = fixture();
    let records = at(&f, "serverRecords");
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Truncated(1 << 20, receiver));
    sender.send(turn_block()).expect("turn frame");
    sender.send(Bytes::from(text_block(1))).expect("event");
    let mut stream = cloud
        .send(send_request(&fence))
        .await
        .expect("send")
        .stream
        .expect("streaming");
    assert_eq!(seq_of(stream.next().await.map(|event| event.frame)), 1);
    // The server process restarts: the connection breaks and the turn is gone.
    drop(sender);
    assert_eq!(
        stream.next().await.map(|event| event.frame),
        Some(StreamFrame::End {
            end: StreamEnd::Interrupted,
            cursor: 1
        })
    );
    let lost = cloud
        .turn_events(events_request(&fence, 1))
        .await
        .expect("reconnect");
    assert!(lost.stream.is_none());
    assert_eq!(
        to_value(&lost.answer),
        json!({ "protocol": 1, "fence": fence, "outcome": "turn-lost" })
    );
    // The history is the record of what the server kept.
    answer(
        &server,
        "messages",
        200,
        at(at(records, "history"), "wire").clone(),
    );
    cloud
        .history(history_request(&fence, SESSION))
        .await
        .expect("history");
    let calls: Vec<(Method, String)> = cloud_calls(&server)
        .into_iter()
        .map(|call| {
            (
                call.method,
                call.uri.split('?').next().unwrap_or_default().to_owned(),
            )
        })
        .collect();
    let base = "/api/desktop/v1/workspaces/ws_synthetic01/cloud";
    assert_eq!(
        calls,
        vec![
            (Method::GET, format!("{base}/context")),
            (Method::POST, format!("{base}/chat/stream")),
            (Method::GET, format!("{base}/chat/turns/{TURN}/events")),
            (Method::GET, format!("{base}/sessions/{SESSION}/messages")),
        ]
    );
}

#[tokio::test]
async fn send_outcomes_without_a_stream_are_answered_once_each() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let envelope =
        |code: &str| json!({ "error": { "code": code, "message": "x", "retryable": false } });
    let outcome = |result: Answer<NanoCloudSendResult>| {
        let result = result.expect("an outcome");
        assert!(result.stream.is_none());
        let value = to_value(&result.answer);
        assert_eq!(value["fence"], to_value(&fence));
        value
    };
    let mut answered = envelope("message_answered");
    answered["sessionId"] = Value::from(SESSION);
    push_stream(&server, CloudStream::Refuse(409, answered));
    assert_eq!(
        outcome(cloud.send(send_request(&fence)).await)["sessionId"],
        json!(SESSION)
    );
    push_stream(&server, CloudStream::Refuse(409, envelope("turn_busy")));
    assert_eq!(
        outcome(cloud.send(send_request(&fence)).await)["outcome"],
        json!("busy")
    );
    // A 2xx answer that is not the turn's stream: the server may have accepted it.
    push_stream(&server, CloudStream::Json(json!({ "ok": true })));
    assert_eq!(
        outcome(cloud.send(send_request(&fence)).await)["outcome"],
        json!("interrupted")
    );
    // A stream that ends before its turn frame.
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Body(receiver));
    sender
        .send(Bytes::from_static(b": keepalive\n\n"))
        .expect("comment");
    drop(sender);
    assert_eq!(
        outcome(cloud.send(send_request(&fence)).await)["outcome"],
        json!("interrupted")
    );
    push_stream(
        &server,
        CloudStream::Refuse(402, envelope("credits_exhausted")),
    );
    assert_eq!(
        cloud.send(send_request(&fence)).await.map(|_| ()),
        Err(NanoCloudErrorCodeV1::CreditsExhausted.into())
    );
    // No stream queued: the fake answers 500 internal, which does not
    // establish that the message was not accepted.
    assert_eq!(
        outcome(cloud.send(send_request(&fence)).await)["outcome"],
        json!("interrupted")
    );
    assert_eq!(
        calls_to(&server, "/cloud/chat/stream").len(),
        6,
        "one request per send"
    );
}

#[tokio::test]
async fn a_reconnect_outside_the_contract_is_refused() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let other = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
    let (sender, receiver) = mpsc::unbounded_channel();
    push_stream(&server, CloudStream::Body(receiver));
    sender
        .send(Bytes::from(format!(
            "event: message\ndata: {}\n\n",
            json!({ "type": "turn", "turnId": other, "sessionId": SESSION })
        )))
        .expect("turn frame");
    assert_eq!(
        cloud
            .turn_events(events_request(&fence, 0))
            .await
            .map(|_| ()),
        Err(NanoCloudErrorCodeV1::UnsupportedServer.into())
    );
    push_stream(&server, CloudStream::Json(json!([])));
    assert_eq!(
        cloud
            .turn_events(events_request(&fence, 0))
            .await
            .map(|_| ()),
        Err(NanoCloudErrorCodeV1::UnsupportedServer.into())
    );
    let (sender, receiver) = mpsc::unbounded_channel::<Bytes>();
    push_stream(&server, CloudStream::Body(receiver));
    drop(sender);
    let ended = cloud
        .turn_events(events_request(&fence, 0))
        .await
        .expect("reconnect");
    assert_eq!(to_value(&ended.answer)["outcome"], json!("interrupted"));
}

#[tokio::test]
async fn closing_or_dropping_a_stream_makes_no_request_and_releases_the_body() {
    let (server, _account, cloud) = cloud_server().await;
    let fence = open_location(&cloud).await;
    let (stream, sender) = open_send(&server, &cloud, &fence, 1).await;
    let before = requests(&server);
    let closed = stream.close().expect("an open stream closes");
    assert_eq!(
        closed.frame,
        StreamFrame::End {
            end: StreamEnd::Closed,
            cursor: 1
        }
    );
    assert_eq!(closed.fence, fence);
    upstream_released(&sender).await;
    let (stream, sender) = open_send(&server, &cloud, &fence, 2).await;
    let before_drop = requests(&server);
    drop(stream);
    upstream_released(&sender).await;
    assert_eq!(requests(&server), before_drop);
    // Only the second send itself was a request: no stop, no reconnect.
    assert_eq!(before_drop, before + 1);
    assert!(calls_to(&server, "/stop").is_empty());
}
