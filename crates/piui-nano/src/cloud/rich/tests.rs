//! Tests of the rich family. Prepared: they build once the root integration
//! declares `mod rich;`, the `rich` state of `NanoCloud` and
//! `NanoCloud::admit_family`. All evidence is synthetic: the shared fixture
//! (`contracts/fixtures/unified-shell/nano-cloud-rich-v1.json`, the same file
//! the `.NET` tests read), files in temporary directories, and the client
//! against `FakeNano`, which forwards the cloud facade to the scripted rich
//! facade of `fake.rs`.

mod dotnet;
mod fake;

use std::cell::RefCell;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::task::Poll;

use bytes::Bytes;
use serde::Serialize;
use serde_json::{Value, json};

use super::handles::{Registry, Scope, ServerFile, is_handle, new_handle};
use super::transfer::{self, BodyProblem, Custodian, Form, Gate, InlineFile, Partial, Stamp};
use super::upload::{Answered, LocalFile, Resume, Step, Upload};
use super::wire as rich_wire;
use super::wire::{RichRefusal, SendRefusal, UploadSession};
use super::*;
use crate::NanoAccount;
use crate::cloud::Custody;
use crate::testing::{FakeCloud, FakeNano, Forward, wait_for};
use crate::wire::tests::ts_union;
use fake::{RichFake, Scripted, error_body};

const FIXTURE: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/fixtures/unified-shell/nano-cloud-rich-v1.json"
));
const CONTRACT: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/nano-cloud-rich-v1.ts"
));
const STREAMS: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/fixtures/unified-shell/nano-cloud-conversations-v1.json"
));

const TURN: &str = "0123456789abcdef0123456789abcdef";
const UPLOAD_SESSION: &str = "fedcba9876543210fedcba9876543210";
const CSV: &[u8] = b"a,b\n1,2\n3\n";
const PNG: &[u8] = &[
    0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D,
];

fn fixture() -> Value {
    serde_json::from_str(FIXTURE).expect("fixture json")
}

fn at<'a>(value: &'a Value, path: &str) -> &'a Value {
    path.split('.').fold(value, |value, key| {
        value
            .get(key)
            .unwrap_or_else(|| panic!("fixture key {path}"))
    })
}

fn to_value<T: Serialize>(value: T) -> Value {
    serde_json::to_value(value).expect("serializes")
}

fn policy() -> NanoCloudRichPolicyV1 {
    rich_wire::policy(at(&fixture(), "policy.wire").clone()).expect("fixture policy")
}

fn stamp_of(path: &Path) -> Stamp {
    transfer::stamp(path).expect("a regular file")
}

fn custody(epoch: u64) -> Custody {
    Custody {
        generation: 3,
        epoch,
        workspace: "ws_synthetic01".to_owned(),
    }
}

fn scope(epoch: u64, document: u64) -> Scope {
    Scope {
        custody: custody(epoch),
        epoch,
        document,
    }
}

fn local(path: PathBuf, name: &str, upload: Upload) -> LocalFile {
    let stamp = stamp_of(&path);
    let route = if upload == Upload::Inline {
        NanoCloudFileRouteV1::Inline
    } else {
        NanoCloudFileRouteV1::Upload
    };
    LocalFile {
        path,
        name: name.to_owned(),
        stamp,
        route,
        mime_type: None,
        upload,
        outstanding: false,
    }
}

// ---------------------------------------------------------------------------
// The shared vectors
// ---------------------------------------------------------------------------

#[test]
fn the_policy_is_the_fixture_policy_and_a_broken_one_is_refused() {
    let f = fixture();
    assert_eq!(to_value(policy()), at(&f, "policy.host").clone());
    let broken = |edit: &dyn Fn(&mut Value)| {
        let mut wire = at(&f, "policy.wire").clone();
        edit(&mut wire);
        rich_wire::policy(wire)
    };
    assert!(broken(&|wire| wire["attachments"]["maxCount"] = json!(0)).is_none());
    assert!(broken(&|wire| wire["attachments"]["uploadChunkBytes"] = json!(16_777_217)).is_none());
    assert!(broken(&|wire| wire["attachments"]["imageExtensions"][0] = json!(".PNG")).is_none());
    assert!(broken(&|wire| wire["attachments"]["imageExtensions"][0] = json!("png")).is_none());
    assert!(
        broken(&|wire| {
            let first = wire["attachments"]["documents"][0]["extension"].clone();
            wire["attachments"]["imageExtensions"][0] = first;
        })
        .is_none(),
        "an extension in both lists"
    );
    assert!(broken(&|wire| wire["search"]["minQueryLength"] = json!(501)).is_none());
    assert!(broken(&|wire| wire["steer"] = json!({})).is_none());
}

#[test]
fn picked_files_route_by_the_policy() {
    let policy = policy();
    let (route, mime) = policy.route("table.csv");
    assert_eq!(route, NanoCloudFileRouteV1::Upload);
    assert!(mime.is_some_and(|mime| !mime.is_empty()));
    assert_eq!(policy.route("REPORT.DOCX").0, NanoCloudFileRouteV1::Upload);
    for inline in [
        "photo.png",
        "photo.JPG",
        "scan.webp",
        "notes",
        "archive.unknown",
        "file.",
    ] {
        assert_eq!(
            policy.route(inline),
            (NanoCloudFileRouteV1::Inline, None),
            "{inline}"
        );
    }
}

/// The host side of every refusal vector: which code or outcome the same
/// status and body give.
#[test]
fn every_refusal_vector_is_classified_as_the_fixture_says() {
    let f = fixture();
    let refusals = at(&f, "refusals").as_array().expect("refusals");
    assert!(refusals.len() >= 40);
    for vector in refusals {
        let operation = at(vector, "operation").as_str().expect("operation");
        let status = u16::try_from(at(vector, "status").as_u64().expect("status")).expect("u16");
        let body = match at(vector, "body") {
            Value::String(text) => text.clone().into_bytes(),
            body => serde_json::to_vec(body).expect("body"),
        };
        let code = vector.get("code").map(|code| code.as_str().expect("code"));
        let outcome = vector.get("outcome").map(|o| o.as_str().expect("outcome"));
        let name = format!("{operation} {status} {vector}");
        match operation {
            "send" => {
                let refused = rich_wire::send_refusal(status, &body);
                match (code, outcome) {
                    (Some(code), _) => match refused {
                        SendRefusal::Code(found) => {
                            assert_eq!(to_value(found), json!(code), "{name}")
                        }
                        other => panic!("{name}: {other:?}"),
                    },
                    (_, Some("busy")) => assert_eq!(refused, SendRefusal::Busy, "{name}"),
                    (_, Some("interrupted")) => {
                        assert_eq!(refused, SendRefusal::Ambiguous, "{name}")
                    }
                    _ => panic!("{name}"),
                }
            }
            "search" | "file" => {
                let RichRefusal::Code(found) = rich_wire::read_refusal(status, &body) else {
                    panic!("{name}");
                };
                assert_eq!(
                    to_value(found),
                    json!(code.expect("a read refusal code")),
                    "{name}"
                );
            }
            _ => {
                if code == Some("stale-fence") {
                    assert!(rich_wire::is_profile_changed(status, &body), "{name}");
                    continue;
                }
                let refused = rich_wire::effect_refusal(status, &body);
                if let Some(offset) = vector.get("offset") {
                    let busy = at(vector, "busy").as_bool().expect("busy");
                    assert_eq!(
                        refused,
                        RichRefusal::Offset {
                            busy,
                            offset: offset.as_u64().expect("offset")
                        },
                        "{name}"
                    );
                } else if vector.get("fallback").is_some() {
                    assert_eq!(refused, RichRefusal::RuntimeOutdated, "{name}");
                } else if let Some(code) = code {
                    let RichRefusal::Code(found) = refused else {
                        panic!("{name}: {refused:?}");
                    };
                    assert_eq!(to_value(found), json!(code), "{name}");
                } else {
                    match outcome {
                        Some("unconfirmed" | "paused") => {
                            assert_eq!(refused, RichRefusal::Ambiguous, "{name}");
                        }
                        // A repeated cleanup: the delete command answers it.
                        Some("already-gone") => assert_eq!(
                            refused,
                            RichRefusal::Code(NanoCloudErrorCodeV1::NotFound.into()),
                            "{name}"
                        ),
                        _ => panic!("{name}"),
                    }
                }
            }
        }
    }
}

#[test]
fn the_codes_are_the_contract_unions() {
    let rich: Vec<String> = NanoCloudRichCodeV1::ALL
        .iter()
        .map(|code| to_value(code).as_str().expect("code").to_owned())
        .collect();
    assert_eq!(rich, ts_union(CONTRACT, "NanoCloudRichErrorCodeV1"));
    for code in NanoCloudRichCodeV1::ALL {
        let error = NanoCloudRichErrorV1::from(code);
        let parsed: NanoCloudRichErrorV1 =
            serde_json::from_value(to_value(error)).expect("round trip");
        assert_eq!(parsed, error);
    }
    let cloud = NanoCloudRichErrorV1::from(NanoCloudErrorCodeV1::StaleFence);
    assert_eq!(to_value(cloud), json!({ "code": "stale-fence" }));
    let commands: Vec<&str> = [
        "nano_cloud_rich_policy_v1",
        "nano_cloud_steer_v1",
        "nano_cloud_search_v1",
        "nano_cloud_delete_v1",
        "nano_cloud_branch_v1",
        "nano_cloud_linked_v1",
        "nano_cloud_decide_linked_v1",
        "nano_cloud_rich_history_v1",
        "nano_cloud_pick_files_v1",
        "nano_cloud_release_files_v1",
        "nano_cloud_upload_step_v1",
        "nano_cloud_cancel_upload_v1",
        "nano_cloud_send_rich_v1",
        "nano_cloud_save_file_v1",
    ]
    .to_vec();
    for command in commands {
        assert!(CONTRACT.contains(&format!("'{command}'")), "{command}");
    }
}

#[test]
fn upload_references_and_answers_follow_the_server_rules() {
    let f = fixture();
    for valid in at(&f, "upload.validUploadIds").as_array().expect("valid") {
        assert!(
            rich_wire::is_upload_id(valid.as_str().expect("id")),
            "{valid}"
        );
    }
    for invalid in at(&f, "upload.invalidUploadIds")
        .as_array()
        .expect("invalid")
    {
        assert!(
            !rich_wire::is_upload_id(invalid.as_str().expect("id")),
            "{invalid}"
        );
    }
    assert_eq!(
        rich_wire::upload_session(at(&f, "upload.startWire").clone(), 10),
        Some(UploadSession::Open {
            session: UPLOAD_SESSION.to_owned(),
            offset: 0,
            chunk: 4_194_304
        })
    );
    assert_eq!(
        rich_wire::upload_session(at(&f, "upload.doneWire").clone(), 10),
        Some(UploadSession::Done {
            session: UPLOAD_SESSION.to_owned(),
            upload_id: format!("{UPLOAD_SESSION}/table.csv")
        })
    );
    // Another file's session, a done session without its reference, and an
    // open session that holds the whole file are outside the protocol.
    assert_eq!(
        rich_wire::upload_session(at(&f, "upload.startWire").clone(), 11),
        None
    );
    let mut done = at(&f, "upload.doneWire").clone();
    done["uploadId"] = Value::Null;
    assert_eq!(rich_wire::upload_session(done, 10), None);
    let mut full = at(&f, "upload.startWire").clone();
    full["offset"] = json!(10);
    assert_eq!(rich_wire::upload_session(full, 10), None);
    assert_eq!(
        rich_wire::upload_result(at(&f, "upload.wholeWire").clone(), 10),
        Some(format!("{UPLOAD_SESSION}/table.csv"))
    );
}

#[test]
fn history_attachments_name_their_server_files_by_the_web_rule() {
    let f = fixture();
    let page = at(&f, "history.pageWire");
    let refs = rich_wire::file_refs(page);
    let expected = at(&f, "history.files").as_array().expect("files");
    assert_eq!(refs.len(), expected.len());
    let mut tokens = Vec::new();
    for (found, want) in refs.iter().zip(expected) {
        assert_eq!(json!(found.message), want["message"]);
        assert_eq!(json!(found.attachment), want["attachment"]);
        assert_eq!(json!(found.token.is_some()), want["file"], "{found:?}");
        assert_eq!(
            json!(found.document_key.is_some()),
            want["document"],
            "{found:?}"
        );
        assert_eq!(json!(found.source), want["source"], "{found:?}");
        tokens.extend(found.token.clone());
    }
    assert_eq!(json!(tokens), at(&f, "history.tokens").clone());
    // The same document is the v1 page.
    assert!(crate::cloud::wire::history_page(page.clone()).is_some());
}

#[test]
fn handles_are_random_base64url_and_scoped() {
    let f = fixture();
    for valid in at(&f, "handles.valid").as_array().expect("valid") {
        assert!(is_handle(valid.as_str().expect("handle")), "{valid}");
    }
    for invalid in at(&f, "handles.invalid").as_array().expect("invalid") {
        assert!(!is_handle(invalid.as_str().expect("handle")), "{invalid}");
    }
    let first = new_handle().expect("random");
    let second = new_handle().expect("random");
    assert!(is_handle(&first) && is_handle(&second));
    assert_ne!(first, second);

    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("photo.png");
    std::fs::write(&path, PNG).expect("write");
    let mut registry = Registry::default();
    registry.enter(&scope(1, 0));
    let picked = registry
        .add_local(local(path, "photo.png", Upload::Inline))
        .expect("handle");
    let file = ServerFile {
        token: "dG9rZW4tcmVwb3J0".to_owned(),
        name: Some("report.docx".to_owned()),
    };
    let server = registry.server(file.clone()).expect("handle");
    assert_eq!(
        registry.server(file).expect("handle"),
        server,
        "the same file, the same handle"
    );
    let document = registry.document("report-key").expect("handle");
    assert_eq!(registry.document_key(&document), Some("report-key"));
    assert!(registry.local(&picked).is_some() && registry.local(&server).is_none());
    assert_eq!(registry.len(), 3);
    // The same scope keeps them; another custody epoch, location epoch or
    // document drops every one.
    assert_eq!(registry.enter(&scope(1, 0)), 0);
    assert_eq!(registry.enter(&scope(1, 1)), 3);
    assert!(registry.local(&picked).is_none() && registry.server_file(&server).is_none());
}

#[test]
fn an_upload_moves_by_its_answers_and_keeps_its_identity_when_one_is_lost() {
    let size = 10;
    let max_chunk = 16_777_216;
    let pending = Upload::Pending {
        key: "k1".to_owned(),
        whole: false,
    };
    let start = pending.step(size, max_chunk);
    assert_eq!(
        start,
        Step::Start {
            key: "k1".to_owned()
        }
    );
    // A lost start repeats the start with the same key.
    let paused = pending.after(&start, &Answered::Lost, "k2");
    assert_eq!(
        paused,
        Upload::Paused {
            busy: false,
            resume: Resume::Start {
                key: "k1".to_owned()
            },
            sent: None
        }
    );
    assert_eq!(
        paused.step(size, max_chunk),
        Step::Start {
            key: "k1".to_owned()
        }
    );
    let open = UploadSession::Open {
        session: UPLOAD_SESSION.to_owned(),
        offset: 0,
        chunk: 4,
    };
    let uploading = paused.after(&start, &Answered::Session(open), "k2");
    let chunk = uploading.step(size, max_chunk);
    assert_eq!(
        chunk,
        Step::Chunk {
            session: UPLOAD_SESSION.to_owned(),
            offset: 0,
            length: 4,
            chunk: 4
        }
    );
    // A lost chunk reads the server's offset first; nothing is resent blind.
    let lost = uploading.after(&chunk, &Answered::Lost, "k2");
    let state = lost.step(size, max_chunk);
    assert_eq!(
        state,
        Step::State {
            session: UPLOAD_SESSION.to_owned(),
            chunk: 4
        }
    );
    assert_eq!(lost.after(&state, &Answered::Lost, "k2"), lost);
    let adopted = lost.after(
        &state,
        &Answered::Offset {
            busy: false,
            offset: 8,
        },
        "k2",
    );
    assert_eq!(
        adopted.step(size, max_chunk),
        Step::Chunk {
            session: UPLOAD_SESSION.to_owned(),
            offset: 8,
            length: 2,
            chunk: 4
        }
    );
    let busy = adopted.after(
        &chunk,
        &Answered::Offset {
            busy: true,
            offset: 8,
        },
        "k2",
    );
    assert!(matches!(
        busy,
        Upload::Paused {
            busy: true,
            sent: Some(8),
            ..
        }
    ));
    let done = UploadSession::Done {
        session: UPLOAD_SESSION.to_owned(),
        upload_id: format!("{UPLOAD_SESSION}/table.csv"),
    };
    let uploaded = adopted.after(&chunk, &Answered::Session(done), "k2");
    assert_eq!(uploaded.step(size, max_chunk), Step::None);
    // Gone and a format mismatch restart with a new key, only explicitly.
    assert_eq!(
        adopted.after(&chunk, &Answered::Gone, "k3"),
        Upload::Pending {
            key: "k3".to_owned(),
            whole: false
        }
    );
    assert_eq!(
        pending.after(&start, &Answered::Outdated, "k4"),
        Upload::Pending {
            key: "k4".to_owned(),
            whole: true
        }
    );
    assert_eq!(adopted.after(&chunk, &Answered::Refused, "k5"), adopted);
    assert_eq!(adopted.session(), Some(UPLOAD_SESSION));
    assert!(matches!(
        adopted.cancelled("k6"),
        Upload::Pending { whole: false, .. }
    ));
}

#[tokio::test]
async fn a_form_lists_fields_uploads_and_files_in_order_with_its_exact_length() {
    let dir = tempfile::tempdir().expect("tempdir");
    let png = dir.path().join("photo.png");
    std::fs::write(&png, PNG).expect("write");
    let stamp = stamp_of(&png);
    let sha256 = transfer::sha256(png.clone(), stamp).await.expect("digest");
    let upload_id = format!("{UPLOAD_SESSION}/table.csv");
    let fields = [
        ("message", "Here is the table"),
        ("clientMessageId", "msg-1"),
        ("uploadIds", upload_id.as_str()),
        ("uploadSizes", "10"),
    ];
    let form = Form::new(
        &fields,
        "files",
        vec![InlineFile {
            name: "фото \"1\".png".to_owned(),
            path: png,
            stamp,
            sha256,
        }],
    )
    .expect("form");
    let body = form.collect().await.expect("body");
    assert_eq!(body.len() as u64, form.length());
    let text = String::from_utf8_lossy(&body);
    let boundary = form
        .content_type()
        .strip_prefix("multipart/form-data; boundary=")
        .expect("boundary")
        .to_owned();
    assert!(text.starts_with(&format!("--{boundary}\r\n")));
    assert!(text.ends_with(&format!("--{boundary}--\r\n")));
    let order: Vec<usize> = [
        "name=\"message\"",
        "name=\"clientMessageId\"",
        "name=\"uploadIds\"",
        "name=\"uploadSizes\"",
        "name=\"files\"",
    ]
    .iter()
    .map(|needle| text.find(needle).expect(needle))
    .collect();
    assert!(order.windows(2).all(|pair| pair[0] < pair[1]), "{order:?}");
    assert!(text.contains("filename=\"____ _1_.png\""), "{text}");
    assert!(
        text.contains("filename*=UTF-8''%D1%84%D0%BE%D1%82%D0%BE%20%221%22.png"),
        "{text}"
    );
    assert!(body.windows(PNG.len()).any(|window| window == PNG));
}

#[tokio::test]
async fn a_changed_file_breaks_its_body_and_its_reads() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("photo.png");
    std::fs::write(&path, PNG).expect("write");
    let stamp = stamp_of(&path);
    let other = [0_u8; 32];
    let form = Form::new(
        &[("message", "m")],
        "files",
        vec![InlineFile {
            name: "photo.png".to_owned(),
            path: path.clone(),
            stamp,
            sha256: other,
        }],
    )
    .expect("form");
    assert!(
        form.collect().await.is_err(),
        "bytes that are not the sent digest"
    );
    let problem = BodyProblem::default();
    drop(form.body(&problem, &open_gate()));
    assert_eq!(
        transfer::read_range(path.clone(), stamp, 0, 4)
            .await
            .expect("range"),
        Bytes::from_static(&PNG[..4])
    );
    std::fs::write(&path, b"another longer content").expect("rewrite");
    assert_eq!(
        transfer::read_range(path.clone(), stamp, 0, 4).await,
        Err(transfer::FileProblem::Changed)
    );
    assert_eq!(
        transfer::sha256(path, stamp).await,
        Err(transfer::FileProblem::Changed)
    );
}

#[tokio::test]
async fn a_download_replaces_its_target_only_when_complete() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("report.docx");
    std::fs::write(&target, b"old").expect("write");
    let mut partial = Partial::create(target.clone()).await.expect("partial");
    partial
        .write(Bytes::from_static(b"new "))
        .await
        .expect("write");
    partial.discard().await;
    assert_eq!(std::fs::read(&target).expect("read"), b"old");
    assert_eq!(
        std::fs::read_dir(dir.path()).expect("dir").count(),
        1,
        "no partial left"
    );

    let mut dropped = Partial::create(target.clone()).await.expect("partial");
    dropped
        .write(Bytes::from_static(b"new "))
        .await
        .expect("write");
    drop(dropped);
    assert_eq!(
        std::fs::read_dir(dir.path()).expect("dir").count(),
        1,
        "no partial left"
    );

    // A custody that ended before the decision: no rename, no partial left.
    let mut refused = Partial::create(target.clone()).await.expect("partial");
    refused
        .write(Bytes::from_static(b"new "))
        .await
        .expect("write");
    assert_eq!(refused.commit_while(Fixed(false)).await, Ok(None));
    assert_eq!(std::fs::read(&target).expect("read"), b"old");
    assert_eq!(
        std::fs::read_dir(dir.path()).expect("dir").count(),
        1,
        "no partial left"
    );

    let mut complete = Partial::create(target.clone()).await.expect("partial");
    complete
        .write(Bytes::from_static(b"new "))
        .await
        .expect("write");
    complete
        .write(Bytes::from_static(b"bytes"))
        .await
        .expect("write");
    assert_eq!(complete.commit_while(Fixed(true)).await, Ok(Some(9)));
    assert_eq!(std::fs::read(&target).expect("read"), b"new bytes");
    assert_eq!(std::fs::read_dir(dir.path()).expect("dir").count(), 1);
}

/// A gate that never closes.
fn open_gate() -> Gate {
    Arc::new(|| true)
}

/// A custodian whose custody always holds (`true`) or has ended (`false`).
struct Fixed(bool);

impl Custodian for Fixed {
    fn while_held<T>(self, replace: impl FnOnce() -> T) -> Option<T> {
        self.0.then(replace)
    }
}

/// A file of more than one piece: the stream reads it in 64 KiB pieces.
fn two_pieces(dir: &Path) -> (PathBuf, Stamp) {
    let path = dir.join("table.csv");
    std::fs::write(&path, vec![b'a'; 64 * 1024 + 10]).expect("write");
    let stamp = stamp_of(&path);
    (path, stamp)
}

/// The bytes of the next frame of `body`: `Some(Err(()))` for an error.
async fn next_bytes(body: &mut reqwest::Body) -> Option<Result<Bytes, ()>> {
    use http_body_util::BodyExt as _;

    let frame = body.frame().await?;
    Some(
        frame
            .map_err(drop)
            .and_then(|frame| frame.into_data().map_err(drop)),
    )
}

/// Claim 3: a body with a declared length is complete with its last byte,
/// and the request client polls it no further. A file that changed after
/// its first piece left breaks the body instead of yielding the rest.
#[tokio::test]
async fn a_streamed_file_withholds_its_last_piece_until_the_file_is_checked() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (path, stamp) = two_pieces(dir.path());
    let problem = BodyProblem::default();
    let mut body = transfer::file_body(path.clone(), stamp, &problem);
    let first = next_bytes(&mut body)
        .await
        .expect("a frame")
        .expect("the first piece");
    assert_eq!(first.len(), 64 * 1024);
    // Same size, another modification time: not the picked file any more.
    let modified = stamp.modified.expect("a modification time");
    std::fs::File::options()
        .write(true)
        .open(&path)
        .and_then(|file| file.set_modified(modified + std::time::Duration::from_secs(60)))
        .expect("touch");
    assert_eq!(
        next_bytes(&mut body).await,
        Some(Err(())),
        "the last piece is withheld"
    );
    assert_eq!(problem.get(), Some(transfer::FileProblem::Changed));
    assert_eq!(next_bytes(&mut body).await, None);

    // The same file unchanged: every byte, then the end.
    let stamp = stamp_of(&path);
    let problem = BodyProblem::default();
    let mut body = transfer::file_body(path, stamp, &problem);
    let mut length = 0;
    while let Some(piece) = next_bytes(&mut body).await {
        length += piece.expect("a piece").len();
    }
    assert_eq!(length, 64 * 1024 + 10);
    assert_eq!(problem.get(), None);
}

/// Claim 1, the body: a gated body yields nothing once its custody ended —
/// neither the rest of a file nor another part of a form, its closing
/// boundary included — and records no file problem for it.
#[tokio::test]
async fn a_gated_body_yields_nothing_once_its_custody_ended() {
    use std::sync::atomic::{AtomicBool, Ordering};

    let dir = tempfile::tempdir().expect("tempdir");
    let (path, stamp) = two_pieces(dir.path());
    let open = Arc::new(AtomicBool::new(true));
    let gate: Gate = {
        let open = open.clone();
        Arc::new(move || open.load(Ordering::SeqCst))
    };
    let problem = BodyProblem::default();
    let mut body = transfer::file_body_while(path.clone(), stamp, &problem, &gate);
    let first = next_bytes(&mut body)
        .await
        .expect("a frame")
        .expect("the first piece");
    assert_eq!(first.len(), 64 * 1024);
    open.store(false, Ordering::SeqCst);
    assert_eq!(next_bytes(&mut body).await, Some(Err(())));
    assert_eq!(next_bytes(&mut body).await, None);
    assert_eq!(
        problem.get(),
        None,
        "an ended custody is not the file's problem"
    );

    let sha256 = transfer::sha256(path.clone(), stamp).await.expect("sha256");
    let form = Form::new(
        &[("message", "m")],
        "files",
        vec![InlineFile {
            name: "table.csv".to_owned(),
            path,
            stamp,
            sha256,
        }],
    )
    .expect("form");
    // Closed before the first part: not even the first field.
    let mut body = form.body(&problem, &gate);
    assert_eq!(next_bytes(&mut body).await, Some(Err(())));
    assert_eq!(next_bytes(&mut body).await, None, "the first error ends it");
    // Closed after the first part: nothing more, not the closing boundary.
    open.store(true, Ordering::SeqCst);
    let mut body = form.body(&problem, &gate);
    let field = next_bytes(&mut body)
        .await
        .expect("a frame")
        .expect("the first field");
    assert!(field.starts_with(b"--piui-form-"));
    open.store(false, Ordering::SeqCst);
    assert_eq!(next_bytes(&mut body).await, Some(Err(())));
    assert_eq!(next_bytes(&mut body).await, None);
    assert_eq!(problem.get(), None);
    // Open throughout: the whole form, exactly its length.
    open.store(true, Ordering::SeqCst);
    let mut body = form.body(&problem, &gate);
    let mut length = 0;
    while let Some(piece) = next_bytes(&mut body).await {
        length += piece.expect("a piece").len() as u64;
    }
    assert_eq!(length, form.length());
}

#[test]
fn requests_refuse_unknown_and_missing_members() {
    let fence = at(&fixture(), "fence").clone();
    let search = |value: Value| serde_json::from_value::<NanoCloudSearchRequestV1>(value);
    assert!(search(json!({ "fence": fence, "query": "q", "sessionIds": null })).is_ok());
    assert!(
        search(json!({ "fence": fence, "query": "q" })).is_err(),
        "sessionIds is required"
    );
    assert!(search(json!({ "fence": fence, "query": "q", "sessionIds": null, "x": 1 })).is_err());
    let send = |value: Value| serde_json::from_value::<NanoCloudSendRichRequestV1>(value);
    let base = json!({
        "fence": fence, "clientMessageId": "msg-1", "sessionId": null,
        "message": "m", "model": null, "files": []
    });
    assert!(send(base.clone()).is_ok());
    let mut without_model = base.clone();
    without_model
        .as_object_mut()
        .expect("object")
        .remove("model");
    assert!(send(without_model).is_err(), "model is required");
    let mut path = base;
    path["path"] = json!("C:/Windows/win.ini");
    assert!(send(path).is_err(), "no path member exists");
    let decide = |value: Value| serde_json::from_value::<NanoCloudDecideLinkedRequestV1>(value);
    assert!(decide(json!({ "fence": fence, "id": 7, "decision": "accept" })).is_ok());
    assert!(decide(json!({ "fence": fence, "id": 7, "decision": "auto" })).is_err());
    assert!(
        decide(json!({ "fence": fence, "id": 7 })).is_err(),
        "there is no default"
    );
}

// ---------------------------------------------------------------------------
// The client against the fakes
// ---------------------------------------------------------------------------

struct Located {
    server: FakeNano,
    rich: RichFake,
    account: NanoAccount,
    cloud: NanoCloud,
    fence: NanoCloudHostFenceV1,
}

fn context_wire(families: Value) -> Value {
    json!({
        "accountId": "usr_synthetic01",
        "workspaceId": "ws_synthetic01",
        "profileId": "prf_1",
        "families": families
    })
}

async fn located_with(families: Value, safe_mode: bool) -> Located {
    let rich = RichFake::start(context_wire(families)).await;
    let server = FakeNano::start().await;
    {
        let mut s = server.state();
        // The meta document offers the cloud; the facade is the rich fake.
        s.cloud = Some(FakeCloud::new(json!({})));
        s.forward = Some(Forward {
            origin: rich.origin.clone(),
            me: false,
        });
    }
    let (account, _store) = server.signed_in().await;
    wait_for(&account, |status| status.entitlements.is_some()).await;
    let reader = NanoCloud::new(account.clone(), false);
    let context = reader
        .context()
        .await
        .expect("context")
        .context
        .expect("a cloud location");
    let fence = NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp,
    };
    let cloud = if safe_mode {
        NanoCloud::new(account.clone(), true)
    } else {
        reader
    };
    Located {
        server,
        rich,
        account,
        cloud,
        fence,
    }
}

async fn located() -> Located {
    located_with(at(&fixture(), "context.families").clone(), false).await
}

impl Located {
    fn script(&self, key: &'static str, answer: Scripted) {
        self.rich.state().script(key, answer);
    }

    fn policy(&self) {
        self.script(
            "policy",
            Scripted::Json(200, at(&fixture(), "policy.wire").clone()),
        );
    }

    fn fenced(&self) -> NanoCloudFencedRequestV1 {
        NanoCloudFencedRequestV1 {
            fence: self.fence.clone(),
        }
    }

    fn file(&self, file: &str) -> NanoCloudFileRequestV1 {
        NanoCloudFileRequestV1 {
            fence: self.fence.clone(),
            file: file.to_owned(),
        }
    }

    async fn pick(&self, paths: Vec<PathBuf>) -> Vec<NanoCloudLocalFileV1> {
        let ticket = self
            .cloud
            .prepare_pick(self.fenced())
            .await
            .expect("ticket");
        match self
            .cloud
            .complete_pick(ticket, Some(paths))
            .await
            .expect("pick")
            .outcome
        {
            NanoCloudPickOutcomeV1::Picked { files } => files,
            NanoCloudPickOutcomeV1::Cancelled => panic!("cancelled"),
        }
    }

    fn send_request(&self, id: &str, files: Vec<String>) -> NanoCloudSendRichRequestV1 {
        NanoCloudSendRichRequestV1 {
            fence: self.fence.clone(),
            client_message_id: id.to_owned(),
            session_id: Some("sess_synthetic01".to_owned()),
            message: "Here is the table".to_owned(),
            model: None,
            files,
        }
    }
}

fn turn_stream() -> Bytes {
    let f: Value = serde_json::from_str(STREAMS).expect("streams");
    let start = at(&f, "transcripts")
        .as_array()
        .expect("transcripts")
        .iter()
        .find(|t| t["name"] == "start")
        .expect("start transcript");
    Bytes::from(start["raw"].as_str().expect("raw").to_owned())
}

/// The answer of each of the 14 commands under `fence` (the pick and the
/// save by their admission, before any dialog), with valid members, so only
/// the admission can refuse them.
async fn every_command(t: &Located, fence: &NanoCloudHostFenceV1) -> Vec<RichAnswer<()>> {
    let handle = "AAAAAAAAAAAAAAAAAAAAAA";
    let fenced = || NanoCloudFencedRequestV1 {
        fence: fence.clone(),
    };
    let file = || NanoCloudFileRequestV1 {
        fence: fence.clone(),
        file: handle.to_owned(),
    };
    let session = || "sess_synthetic01".to_owned();
    vec![
        t.cloud.rich_policy_v1(fenced()).await.map(drop),
        t.cloud
            .steer(NanoCloudSteerRequestV1 {
                fence: fence.clone(),
                turn_id: TURN.to_owned(),
                text: "Use the CSV".to_owned(),
            })
            .await
            .map(drop),
        t.cloud
            .search(NanoCloudSearchRequestV1 {
                fence: fence.clone(),
                query: "quarterly report".to_owned(),
                session_ids: None,
            })
            .await
            .map(drop),
        t.cloud
            .delete_conversation(NanoCloudDeleteRequestV1 {
                fence: fence.clone(),
                session_id: session(),
            })
            .await
            .map(drop),
        t.cloud
            .branch(NanoCloudBranchRequestV1 {
                fence: fence.clone(),
                session_id: session(),
                message_id: 41,
            })
            .await
            .map(drop),
        t.cloud.linked(fenced()).await.map(drop),
        t.cloud
            .decide_linked(NanoCloudDecideLinkedRequestV1 {
                fence: fence.clone(),
                id: 7,
                decision: NanoCloudLinkedDecisionV1::Accept,
            })
            .await
            .map(drop),
        t.cloud
            .rich_history(NanoCloudRichHistoryRequestV1 {
                fence: fence.clone(),
                session_id: session(),
                offset: None,
                limit: None,
            })
            .await
            .map(drop),
        t.cloud.prepare_pick(fenced()).await.map(drop),
        t.cloud
            .release_files(NanoCloudReleaseFilesRequestV1 {
                fence: fence.clone(),
                files: vec![handle.to_owned()],
            })
            .map(drop),
        t.cloud.upload_step(file()).await.map(drop),
        t.cloud.cancel_upload(file()).await.map(drop),
        t.cloud
            .send_rich(NanoCloudSendRichRequestV1 {
                fence: fence.clone(),
                client_message_id: "msg-1".to_owned(),
                session_id: Some(session()),
                message: "Here is the table".to_owned(),
                model: None,
                files: Vec::new(),
            })
            .await
            .map(drop),
        t.cloud.prepare_save(file()).map(drop),
    ]
}

/// Every command refused with `code` before any request of the facade.
async fn every_command_refused(
    t: &Located,
    fence: &NanoCloudHostFenceV1,
    code: NanoCloudErrorCodeV1,
) {
    let before = t.rich.state().calls.len();
    let answers = every_command(t, fence).await;
    assert_eq!(answers.len(), 14);
    for (index, answer) in answers.into_iter().enumerate() {
        assert_eq!(
            answer.map_err(|error| error.code),
            Err(code.into()),
            "command {index}"
        );
    }
    assert_eq!(t.rich.state().calls.len(), before, "no request ({code:?})");
}

#[tokio::test]
async fn safe_mode_and_a_signed_out_account_make_no_request_and_open_no_dialog() {
    let safe = located_with(at(&fixture(), "context.families").clone(), true).await;
    let before = safe.rich.state().calls.len();
    let refused = safe
        .cloud
        .prepare_pick(safe.fenced())
        .await
        .expect_err("safe mode");
    assert_eq!(
        refused,
        NanoCloudRichErrorV1::from(NanoCloudErrorCodeV1::SafeMode)
    );
    let refused = safe
        .cloud
        .search(NanoCloudSearchRequestV1 {
            fence: safe.fence.clone(),
            query: "quarterly".to_owned(),
            session_ids: None,
        })
        .await
        .expect_err("safe mode");
    assert_eq!(refused.code, NanoCloudErrorCodeV1::SafeMode.into());
    assert_eq!(
        safe.rich.state().calls.len(),
        before,
        "no request in safe mode"
    );

    let t = located().await;
    t.account.sign_out(false).await.expect("signed out");
    let before = t.rich.state().calls.len();
    for refused in [
        t.cloud
            .rich_policy_v1(t.fenced())
            .await
            .expect_err("signed out"),
        t.cloud
            .prepare_pick(t.fenced())
            .await
            .expect_err("signed out"),
        t.cloud.linked(t.fenced()).await.expect_err("signed out"),
        t.cloud
            .upload_step(t.file("AAAAAAAAAAAAAAAAAAAAAA"))
            .await
            .expect_err("signed out"),
        t.cloud
            .prepare_save(t.file("AAAAAAAAAAAAAAAAAAAAAA"))
            .expect_err("signed out"),
    ] {
        assert_eq!(refused.code, NanoCloudErrorCodeV1::StaleFence.into());
    }
    assert_eq!(
        t.rich.state().calls.len(),
        before,
        "no request once signed out"
    );
    every_command_refused(&safe, &safe.fence, NanoCloudErrorCodeV1::SafeMode).await;
    every_command_refused(&t, &t.fence, NanoCloudErrorCodeV1::StaleFence).await;
}

#[tokio::test]
async fn without_the_declared_pair_every_command_is_refused_before_any_request() {
    let t = located_with(at(&fixture(), "context.withoutRich").clone(), false).await;
    let refused = t
        .cloud
        .rich_policy_v1(t.fenced())
        .await
        .expect_err("no pair");
    assert_eq!(
        refused.code,
        NanoCloudErrorCodeV1::FeatureUnavailable.into()
    );
    let refused = t.cloud.prepare_pick(t.fenced()).await.expect_err("no pair");
    assert_eq!(
        refused.code,
        NanoCloudErrorCodeV1::FeatureUnavailable.into()
    );
    every_command_refused(&t, &t.fence, NanoCloudErrorCodeV1::FeatureUnavailable).await;
    assert_eq!(t.rich.state().family_calls(), 0);
}

#[tokio::test]
async fn the_v1_context_stays_exact_and_both_projections_are_one_custody() {
    let t = located().await;
    t.policy();
    let v1 = t
        .cloud
        .context()
        .await
        .expect("v1")
        .context
        .expect("v1 location");
    let v2 = t
        .cloud
        .context_v2()
        .await
        .expect("v2")
        .context
        .expect("v2 location");
    // The v1 IPC answer is exactly the basic one; the pairs are additive.
    assert_eq!(
        to_value(&v1.families),
        json!([{ "id": "conversations", "version": 1 }])
    );
    assert_eq!(
        to_value(&v2.families),
        json!([
            { "id": "conversations", "version": 1 },
            { "id": "conversations", "version": 2 }
        ])
    );
    assert_eq!(v1.location.key(), v2.location.key());
    assert_eq!(v1.account_generation, v2.account_generation);
    assert_eq!(v1.custody_stamp, v2.custody_stamp);
    let fence = NanoCloudHostFenceV1 {
        location: v2.location.key(),
        account_generation: Some(v2.account_generation),
        custody_stamp: v2.custody_stamp,
    };
    assert_eq!(fence, t.fence);
    // A handle survives further reads of either projection: the same
    // location under the same custody is no change.
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("photo.png");
    std::fs::write(&path, PNG).expect("write");
    let handle = t.pick(vec![path]).await[0].file.clone();
    t.cloud.context().await.expect("v1 again");
    t.cloud.context_v2().await.expect("v2 again");
    assert_eq!(t.cloud.retain_rich_custody(), 0);
    let released = t
        .cloud
        .release_files(NanoCloudReleaseFilesRequestV1 {
            fence,
            files: vec![handle],
        })
        .expect("released");
    assert_eq!(to_value(&released)["released"], json!(1));
    // The facade's context no longer names version 2: another location,
    // under which every command is refused before any request.
    t.rich.state().context["families"] = at(&fixture(), "context.withoutRich").clone();
    let v2 = t
        .cloud
        .context_v2()
        .await
        .expect("v2")
        .context
        .expect("v2 location");
    assert_eq!(
        to_value(&v2.families),
        json!([{ "id": "conversations", "version": 1 }])
    );
    let fence = NanoCloudHostFenceV1 {
        location: v2.location.key(),
        account_generation: Some(v2.account_generation),
        custody_stamp: v2.custody_stamp,
    };
    assert_ne!(fence, t.fence);
    every_command_refused(&t, &t.fence, NanoCloudErrorCodeV1::StaleFence).await;
    every_command_refused(&t, &fence, NanoCloudErrorCodeV1::FeatureUnavailable).await;
}

#[tokio::test]
async fn an_answer_after_the_custody_ended_is_never_delivered() {
    let f = fixture();
    let t = located().await;
    t.policy();
    t.cloud.rich_policy_v1(t.fenced()).await.expect("policy");
    // A read and an effect the facade accepted are answered only after the
    // account signed out: the read is refused, the effect's outcome unknown,
    // and neither is sent again.
    let read = t.rich.state().hold("search");
    let effect = t.rich.state().hold("steer");
    t.script(
        "search",
        Scripted::Json(200, at(&f, "search.answerWire").clone()),
    );
    t.script(
        "steer",
        Scripted::Json(200, at(&f, "steer.answerWire").clone()),
    );
    let search = t.cloud.search(NanoCloudSearchRequestV1 {
        fence: t.fence.clone(),
        query: at(&f, "search.input").as_str().expect("input").to_owned(),
        session_ids: None,
    });
    let steer = t.cloud.steer(NanoCloudSteerRequestV1 {
        fence: t.fence.clone(),
        turn_id: TURN.to_owned(),
        text: at(&f, "steer.input").as_str().expect("input").to_owned(),
    });
    let end = async {
        read.arrived.notified().await;
        effect.arrived.notified().await;
        t.account.sign_out(false).await.expect("signed out");
        read.release.notify_one();
        effect.release.notify_one();
    };
    let (search, steer, ()) = tokio::join!(search, steer, end);
    assert_eq!(
        search.map(drop).map_err(|error| error.code),
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    assert_eq!(
        steer.expect("an effect's answer").outcome,
        NanoCloudSteerOutcomeV1::Unconfirmed
    );
    assert_eq!(t.rich.state().calls_to("search").len(), 1);
    assert_eq!(t.rich.state().calls_to("steer").len(), 1);

    // A read answered after the location was replaced (another profile) is
    // not delivered either, although the account is the same.
    let t = located().await;
    t.policy();
    t.cloud.rich_policy_v1(t.fenced()).await.expect("policy");
    let read = t.rich.state().hold("linked");
    t.script(
        "linked",
        Scripted::Json(200, at(&f, "linked.answerWire").clone()),
    );
    let linked = t.cloud.linked(t.fenced());
    let replace = async {
        read.arrived.notified().await;
        t.rich.state().context["profileId"] = json!("prf_2");
        t.cloud
            .context_v2()
            .await
            .expect("context")
            .context
            .expect("a location");
        read.release.notify_one();
    };
    let (linked, ()) = tokio::join!(linked, replace);
    assert_eq!(
        linked.map(drop).map_err(|error| error.code),
        Err(NanoCloudErrorCodeV1::StaleFence.into())
    );
    assert_eq!(t.rich.state().calls_to("linked").len(), 1);
}

#[tokio::test]
async fn the_policy_and_every_read_name_the_location_profile() {
    let t = located().await;
    t.policy();
    let answer = t.cloud.rich_policy_v1(t.fenced()).await.expect("policy");
    assert_eq!(
        to_value(&answer.policy),
        at(&fixture(), "policy.host").clone()
    );
    let calls = t.rich.state().calls_to("policy");
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].profile, "prf_1");
    // Another profile on the server ends the location: nothing more is sent.
    t.rich.state().context["profileId"] = json!("prf_2");
    t.policy();
    let refused = t
        .cloud
        .rich_policy_v1(t.fenced())
        .await
        .expect_err("profile changed");
    assert_eq!(refused.code, NanoCloudErrorCodeV1::StaleFence.into());
    let before = t.rich.state().calls.len();
    let refused = t.cloud.linked(t.fenced()).await.expect_err("ended");
    assert_eq!(refused.code, NanoCloudErrorCodeV1::StaleFence.into());
    assert_eq!(t.rich.state().calls.len(), before);
}

#[tokio::test]
async fn steering_sends_the_trimmed_text_once_and_a_lost_answer_is_unconfirmed() {
    let f = fixture();
    let t = located().await;
    t.policy();
    t.script(
        "steer",
        Scripted::Json(200, at(&f, "steer.answerWire").clone()),
    );
    let request = NanoCloudSteerRequestV1 {
        fence: t.fence.clone(),
        turn_id: TURN.to_owned(),
        text: at(&f, "steer.input").as_str().expect("input").to_owned(),
    };
    let answer = t.cloud.steer(request.clone()).await.expect("steered");
    let mut expected = at(&f, "steer.hostAnswer").clone();
    expected["fence"] = to_value(&t.fence);
    assert_eq!(to_value(&answer), expected);
    let calls = t.rich.state().calls_to("steer");
    assert_eq!(
        serde_json::from_slice::<Value>(&calls[0].body).expect("body"),
        at(&f, "steer.wire").clone()
    );
    t.script("steer", Scripted::Lost);
    let answer = t.cloud.steer(request).await.expect("answer");
    assert_eq!(answer.outcome, NanoCloudSteerOutcomeV1::Unconfirmed);
    assert_eq!(
        t.rich.state().calls_to("steer").len(),
        2,
        "never resent by itself"
    );
    // Beyond the policy: refused before any request.
    let too_long = NanoCloudSteerRequestV1 {
        fence: t.fence.clone(),
        turn_id: TURN.to_owned(),
        text: "x".repeat(2001),
    };
    assert_eq!(
        t.cloud.steer(too_long).await.expect_err("too long").code,
        NanoCloudErrorCodeV1::Invalid.into()
    );
    assert_eq!(t.rich.state().calls_to("steer").len(), 2);
}

#[tokio::test]
async fn search_is_answered_with_its_query_and_a_short_one_makes_no_request() {
    let f = fixture();
    let t = located().await;
    t.policy();
    t.script(
        "search",
        Scripted::Json(200, at(&f, "search.answerWire").clone()),
    );
    let answer = t
        .cloud
        .search(NanoCloudSearchRequestV1 {
            fence: t.fence.clone(),
            query: at(&f, "search.input").as_str().expect("input").to_owned(),
            session_ids: None,
        })
        .await
        .expect("search");
    let mut expected = at(&f, "search.hostAnswer").clone();
    expected["fence"] = to_value(&t.fence);
    assert_eq!(to_value(&answer), expected);
    assert_eq!(
        serde_json::from_slice::<Value>(&t.rich.state().calls_to("search")[0].body).expect("body"),
        at(&f, "search.wire").clone()
    );
    let short = t
        .cloud
        .search(NanoCloudSearchRequestV1 {
            fence: t.fence.clone(),
            query: " q ".to_owned(),
            session_ids: None,
        })
        .await
        .expect_err("short");
    assert_eq!(short.code, NanoCloudErrorCodeV1::Invalid.into());
    assert_eq!(t.rich.state().calls_to("search").len(), 1);
}

#[tokio::test]
async fn a_temporary_conversation_ends_with_a_deletion_that_tolerates_a_repeat() {
    let t = located().await;
    let delete = || NanoCloudDeleteRequestV1 {
        fence: t.fence.clone(),
        session_id: "sess_temporary01".to_owned(),
    };
    t.script("delete", Scripted::Json(409, error_body("turn_busy")));
    t.script("delete", Scripted::NoContent);
    t.script(
        "delete",
        Scripted::Json(404, error_body("session_not_found")),
    );
    t.script(
        "delete",
        Scripted::Json(502, error_body("upstream_unavailable")),
    );
    let busy = t
        .cloud
        .delete_conversation(delete())
        .await
        .expect_err("busy");
    assert_eq!(busy.code, NanoCloudRichCodeV1::TurnBusy.into());
    let outcomes = [
        t.cloud
            .delete_conversation(delete())
            .await
            .expect("deleted")
            .outcome,
        t.cloud
            .delete_conversation(delete())
            .await
            .expect("gone")
            .outcome,
        t.cloud
            .delete_conversation(delete())
            .await
            .expect("unknown")
            .outcome,
    ];
    assert_eq!(
        outcomes,
        [
            NanoCloudDeleteOutcomeV1::Deleted,
            NanoCloudDeleteOutcomeV1::AlreadyGone,
            NanoCloudDeleteOutcomeV1::Unconfirmed
        ]
    );
}

#[tokio::test]
async fn a_branch_is_created_once_and_an_unknown_outcome_is_not_repeated() {
    let f = fixture();
    let t = located().await;
    t.script(
        "branch",
        Scripted::Json(200, at(&f, "branch.answerWire").clone()),
    );
    let request = NanoCloudBranchRequestV1 {
        fence: t.fence.clone(),
        session_id: "sess_synthetic01".to_owned(),
        message_id: 41,
    };
    let answer = t.cloud.branch(request.clone()).await.expect("branched");
    let mut expected = at(&f, "branch.hostAnswer").clone();
    expected["fence"] = to_value(&t.fence);
    assert_eq!(to_value(&answer), expected);
    assert_eq!(
        serde_json::from_slice::<Value>(&t.rich.state().calls_to("branch")[0].body).expect("body"),
        at(&f, "branch.wire").clone()
    );
    t.script(
        "branch",
        Scripted::Raw(500, "text/html", Bytes::from_static(b"<html>proxy</html>")),
    );
    let answer = t.cloud.branch(request).await.expect("answer");
    assert_eq!(answer.outcome, NanoCloudBranchOutcomeV1::Unconfirmed);
    assert_eq!(t.rich.state().calls_to("branch").len(), 2);
}

#[tokio::test]
async fn linked_conversations_change_only_by_an_explicit_decision() {
    let f = fixture();
    let t = located().await;
    t.script(
        "linked",
        Scripted::Json(200, at(&f, "linked.answerWire").clone()),
    );
    let answer = t.cloud.linked(t.fenced()).await.expect("linked");
    let mut expected = at(&f, "linked.hostAnswer").clone();
    expected["fence"] = to_value(&t.fence);
    assert_eq!(to_value(&answer), expected);
    assert!(
        t.rich.state().calls_to("accept").is_empty(),
        "nothing decided by a read"
    );
    t.script(
        "accept",
        Scripted::Json(200, at(&f, "linked.decideWire").clone()),
    );
    let decided = t
        .cloud
        .decide_linked(NanoCloudDecideLinkedRequestV1 {
            fence: t.fence.clone(),
            id: 7,
            decision: NanoCloudLinkedDecisionV1::Accept,
        })
        .await
        .expect("decided");
    let mut expected = at(&f, "linked.decideHostAnswer").clone();
    expected["fence"] = to_value(&t.fence);
    assert_eq!(to_value(&decided), expected);
    t.script(
        "dismiss",
        Scripted::Json(409, error_body("proposal_closed")),
    );
    let closed = t
        .cloud
        .decide_linked(NanoCloudDecideLinkedRequestV1 {
            fence: t.fence.clone(),
            id: 7,
            decision: NanoCloudLinkedDecisionV1::Dismiss,
        })
        .await
        .expect_err("closed");
    assert_eq!(closed.code, NanoCloudRichCodeV1::ProposalClosed.into());
}

#[tokio::test]
async fn malformed_offsets_cannot_move_past_the_file_or_send_empty_chunks() {
    let t = located().await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("table.csv");
    std::fs::write(&path, CSV).expect("write");
    let handle = t.pick(vec![path]).await[0].file.clone();
    let f = fixture();
    t.script(
        "start",
        Scripted::Json(200, at(&f, "upload.startWire").clone()),
    );
    t.cloud.upload_step(t.file(&handle)).await.expect("start");
    for offset in [11, 10] {
        t.script(
            "chunk",
            Scripted::Json(
                409,
                json!({"error":{"code":"upload_offset"},"offset":offset}),
            ),
        );
        let result = t.cloud.upload_step(t.file(&handle)).await;
        if offset > 10 {
            assert_eq!(
                result.expect_err("oversized offset").code,
                NanoCloudErrorCodeV1::UnsupportedServer.into()
            );
        } else {
            result.expect("adopt end");
        }
    }
    t.script(
        "state",
        Scripted::Json(200, at(&f, "upload.doneWire").clone()),
    );
    t.cloud.upload_step(t.file(&handle)).await.expect("state");
    let calls = t.rich.state();
    assert_eq!(calls.calls_to("state").len(), 1);
    assert_eq!(calls.calls_to("chunk").len(), 2);
    assert!(
        calls
            .calls_to("chunk")
            .iter()
            .all(|call| call.query == "offset=0")
    );
}

#[tokio::test]
async fn upload_then_send_and_a_lost_chunk_resumes_from_the_server_offset_without_a_duplicate() {
    let f = fixture();
    let t = located().await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("table.csv");
    std::fs::write(&path, CSV).expect("write");
    let files = t.pick(vec![path]).await;
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].route, NanoCloudFileRouteV1::Upload);
    assert_eq!(files[0].size, 10);
    let handle = files[0].file.clone();
    assert!(is_handle(&handle));

    t.script(
        "start",
        Scripted::Json(200, at(&f, "upload.startWire").clone()),
    );
    let step = t.cloud.upload_step(t.file(&handle)).await.expect("start");
    assert_eq!(
        step.upload,
        NanoCloudUploadStateV1::Uploading { sent: 0, size: 10 }
    );
    // The chunk reaches the server, its answer is lost.
    t.script("chunk", Scripted::Lost);
    let step = t
        .cloud
        .upload_step(t.file(&handle))
        .await
        .expect("lost chunk");
    assert_eq!(
        step.upload,
        NanoCloudUploadStateV1::Paused {
            reason: NanoCloudPauseReasonV1::Interrupted,
            sent: Some(0),
            size: 10
        }
    );
    // The explicit resume reads the server's offset; the server holds it all.
    t.script(
        "state",
        Scripted::Json(200, at(&f, "upload.doneWire").clone()),
    );
    let step = t.cloud.upload_step(t.file(&handle)).await.expect("state");
    assert_eq!(step.upload, NanoCloudUploadStateV1::Uploaded { size: 10 });
    {
        let s = t.rich.state();
        assert_eq!(s.calls_to("chunk").len(), 1, "the chunk was sent once");
        assert_eq!(s.calls_to("chunk")[0].query, "offset=0");
        assert_eq!(&s.calls_to("chunk")[0].body[..], CSV);
        let start = &s.calls_to("start")[0].query;
        assert!(
            start.contains("name=table.csv") && start.contains("size=10"),
            "{start}"
        );
    }

    t.script(
        "send",
        Scripted::Raw(200, "text/event-stream", turn_stream()),
    );
    let answer = t
        .cloud
        .send_rich(t.send_request("msg-1", vec![handle]))
        .await
        .expect("send");
    assert!(
        matches!(answer.outcome, NanoCloudSendOutcomeV1::Streaming { .. }),
        "{answer:?}"
    );
    let send = t.rich.state().calls_to("send");
    assert_eq!(send.len(), 1);
    assert!(
        send[0]
            .content_type
            .starts_with("multipart/form-data; boundary=")
    );
    let body = String::from_utf8_lossy(&send[0].body).into_owned();
    assert!(
        body.contains(&format!("{UPLOAD_SESSION}/table.csv")),
        "{body}"
    );
    assert!(
        !body.contains("filename="),
        "an uploaded file is not sent again"
    );
}

#[tokio::test]
async fn an_outdated_runtime_takes_the_whole_file_in_the_same_step() {
    let f = fixture();
    let t = located().await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("table.csv");
    std::fs::write(&path, CSV).expect("write");
    let handle = t.pick(vec![path]).await[0].file.clone();
    t.script("start", Scripted::Json(503, error_body("runtime_outdated")));
    t.script(
        "whole",
        Scripted::Json(200, at(&f, "upload.wholeWire").clone()),
    );
    let step = t.cloud.upload_step(t.file(&handle)).await.expect("whole");
    assert_eq!(step.upload, NanoCloudUploadStateV1::Uploaded { size: 10 });
    let whole = t.rich.state().calls_to("whole");
    assert_eq!(whole.len(), 1);
    assert_eq!(&whole[0].body[..], CSV);
    assert_eq!(whole[0].query, "name=table.csv");
}

#[tokio::test]
async fn a_refused_or_gone_upload_restarts_only_explicitly() {
    let f = fixture();
    let t = located().await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("table.csv");
    std::fs::write(&path, CSV).expect("write");
    let handle = t.pick(vec![path.clone()]).await[0].file.clone();
    t.script(
        "start",
        Scripted::Json(200, at(&f, "upload.startWire").clone()),
    );
    t.cloud.upload_step(t.file(&handle)).await.expect("start");
    t.script("chunk", Scripted::Json(404, error_body("upload_gone")));
    let gone = t
        .cloud
        .upload_step(t.file(&handle))
        .await
        .expect_err("gone");
    assert_eq!(gone.code, NanoCloudRichCodeV1::UploadGone.into());
    let keys: Vec<String> = t
        .rich
        .state()
        .calls_to("start")
        .iter()
        .map(|call| call.query.clone())
        .collect();
    assert_eq!(keys.len(), 1, "nothing restarts by itself");
    t.script(
        "start",
        Scripted::Json(200, at(&f, "upload.startWire").clone()),
    );
    t.cloud.upload_step(t.file(&handle)).await.expect("restart");
    let starts = t.rich.state().calls_to("start");
    assert_eq!(starts.len(), 2);
    assert_ne!(
        starts[0].query, starts[1].query,
        "a new upload has a new key"
    );
    // A file changed after it was picked is refused before any request.
    std::fs::write(&path, b"changed content").expect("rewrite");
    let changed = t
        .cloud
        .upload_step(t.file(&handle))
        .await
        .expect_err("changed");
    assert_eq!(changed.code, NanoCloudRichCodeV1::FileChanged.into());
    assert_eq!(t.rich.state().calls_to("chunk").len(), 1);
}

#[tokio::test]
async fn catalog_rich_send_checks_agent_before_consuming_the_file() {
    use crate::cloud::catalog::NanoCloudSendAgentRequestV1;
    let t = located_with(
        json!([
            {"id":"conversations","version":1}, {"id":"conversations","version":2},
            {"id":"personas","version":1}
        ]),
        false,
    )
    .await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("photo.png");
    std::fs::write(&path, PNG).expect("write");
    let file = t.pick(vec![path]).await[0].file.clone();
    let mut turn = t.send_request("msg-persona", vec![file]);
    for agent_id in [9, 0] {
        let blocked = t
            .cloud
            .send_agent_rich(NanoCloudSendAgentRequestV1 {
                agent_id,
                turn: turn.clone(),
            })
            .await
            .expect_err("no overrides");
        assert_eq!(blocked.code, NanoCloudErrorCodeV1::Invalid.into());
        turn.session_id = None;
    }
    assert!(t.rich.state().calls_to("send").is_empty());
    t.script("send", Scripted::Json(409,json!({"error":{"code":"message_answered","message":"synthetic","retryable":false},"sessionId":"sess_synthetic01"})));
    let answer = t
        .cloud
        .send_agent_rich(NanoCloudSendAgentRequestV1 { agent_id: 9, turn })
        .await
        .expect("agent send");
    assert!(matches!(
        answer.outcome,
        NanoCloudSendOutcomeV1::Answered { .. }
    ));
    let calls = t.rich.state().calls_to("send");
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].route, "catalog/agents/9/chat/with-attachments");
    assert!(calls[0].body.windows(PNG.len()).any(|part| part == PNG));
}

#[tokio::test]
async fn an_inline_retry_resumes_the_same_message_and_changed_bytes_are_refused() {
    let t = located().await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("photo.png");
    std::fs::write(&path, PNG).expect("write");
    let files = t.pick(vec![path.clone()]).await;
    assert_eq!(files[0].route, NanoCloudFileRouteV1::Inline);
    assert_eq!(files[0].mime_type, None);
    let handle = files[0].file.clone();
    t.script("send", Scripted::Lost);
    let first = t
        .cloud
        .send_rich(t.send_request("msg-2", vec![handle.clone()]))
        .await
        .expect("send");
    assert_eq!(first.outcome, NanoCloudSendOutcomeV1::Interrupted);
    // The explicit retry with the same bytes is the same message.
    t.script(
        "send",
        Scripted::Json(
            409,
            json!({
                "error": { "code": "message_answered", "message": "synthetic", "retryable": false },
                "sessionId": "sess_synthetic01"
            }),
        ),
    );
    let retry = t
        .cloud
        .send_rich(t.send_request("msg-2", vec![handle.clone()]))
        .await
        .expect("retry");
    assert_eq!(
        retry.outcome,
        NanoCloudSendOutcomeV1::Answered {
            session_id: Some("sess_synthetic01".to_owned())
        }
    );
    let sends = t.rich.state().calls_to("send");
    assert_eq!(sends.len(), 2);
    assert_eq!(
        sends[0].body.len(),
        sends[1].body.len(),
        "the same fields and bytes (the boundary differs only in its random part)"
    );
    // Other bytes of the same size and modification time under the same
    // message id: the stamp holds, the digest does not; nothing is sent.
    let modified = std::fs::metadata(&path)
        .and_then(|metadata| metadata.modified())
        .expect("modified");
    let mut other = PNG.to_vec();
    other[11] = 0x0E;
    std::fs::write(&path, &other).expect("rewrite");
    std::fs::File::options()
        .write(true)
        .open(&path)
        .and_then(|file| file.set_modified(modified))
        .expect("restore the modification time");
    let changed = t
        .cloud
        .send_rich(t.send_request("msg-2", vec![handle.clone()]))
        .await
        .expect_err("changed");
    assert_eq!(changed.code, NanoCloudRichCodeV1::AttachmentChanged.into());
    // Removing and re-picking the same file must not reset the message id.
    let request = t.send_request("msg-2", vec![handle.clone()]);
    let removed = t
        .cloud
        .release_files(NanoCloudReleaseFilesRequestV1 {
            fence: request.fence,
            files: vec![handle],
        })
        .expect("removed");
    assert_eq!(removed.released, 1);
    let handle = t.pick(vec![path.clone()]).await[0].file.clone();
    let changed = t
        .cloud
        .send_rich(t.send_request("msg-2", vec![handle.clone()]))
        .await
        .expect_err("changed after re-pick");
    assert_eq!(changed.code, NanoCloudRichCodeV1::AttachmentChanged.into());
    // A new message may carry the new bytes.
    t.script(
        "send",
        Scripted::Raw(200, "text/event-stream", turn_stream()),
    );
    let fresh = t
        .cloud
        .send_rich(t.send_request("msg-3", vec![handle.clone()]))
        .await
        .expect("a new message");
    assert!(
        matches!(fresh.outcome, NanoCloudSendOutcomeV1::Streaming { .. }),
        "{fresh:?}"
    );
    // Another size or modification time than at the pick: `file-changed`.
    std::fs::write(&path, b"another longer content").expect("rewrite");
    let changed = t
        .cloud
        .send_rich(t.send_request("msg-4", vec![handle]))
        .await
        .expect_err("changed");
    assert_eq!(changed.code, NanoCloudRichCodeV1::FileChanged.into());
    assert_eq!(t.rich.state().calls_to("send").len(), 3);
}

#[tokio::test]
async fn a_send_is_refused_before_any_request_by_the_policy_and_the_upload_state() {
    let t = located().await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let csv = dir.path().join("table.csv");
    std::fs::write(&csv, CSV).expect("write");
    let empty = dir.path().join("empty.png");
    std::fs::write(&empty, b"").expect("write");
    let files = t.pick(vec![csv, empty]).await;
    let pending = t
        .cloud
        .send_rich(t.send_request("msg-3", vec![files[0].file.clone()]))
        .await
        .expect_err("pending");
    assert_eq!(pending.code, NanoCloudRichCodeV1::AttachmentPending.into());
    let empty = t
        .cloud
        .send_rich(t.send_request("msg-3", vec![files[1].file.clone()]))
        .await
        .expect_err("empty");
    assert_eq!(empty.code, NanoCloudRichCodeV1::AttachmentEmpty.into());
    let unknown = t
        .cloud
        .send_rich(t.send_request("msg-3", vec!["AAAAAAAAAAAAAAAAAAAAAA".to_owned()]))
        .await
        .expect_err("unknown");
    assert_eq!(unknown.code, NanoCloudRichCodeV1::HandleUnknown.into());
    let twice = t
        .cloud
        .send_rich(t.send_request("msg-3", vec![files[0].file.clone(), files[0].file.clone()]))
        .await
        .expect_err("twice");
    assert_eq!(twice.code, NanoCloudErrorCodeV1::Invalid.into());
    // The server's own attachment refusal is typed and nothing was accepted.
    let png = dir.path().join("photo.png");
    std::fs::write(&png, PNG).expect("write");
    let photo = t.pick(vec![png]).await[0].file.clone();
    t.script("send", Scripted::Json(400, error_body("attachment_format")));
    let format = t
        .cloud
        .send_rich(t.send_request("msg-4", vec![photo]))
        .await
        .expect_err("format");
    assert_eq!(format.code, NanoCloudRichCodeV1::AttachmentFormat.into());
    assert_eq!(t.rich.state().calls_to("send").len(), 1);
}

/// The count and size limits come from the live policy, as the web chat
/// checks them: refused before any request.
#[tokio::test]
async fn the_live_policy_limits_a_send_before_any_request() {
    let t = located().await;
    let mut wire = at(&fixture(), "policy.wire").clone();
    wire["attachments"]["maxCount"] = json!(2);
    wire["attachments"]["maxInlineBytes"] = json!(20);
    t.script("policy", Scripted::Json(200, wire));
    let dir = tempfile::tempdir().expect("tempdir");
    let paths: Vec<PathBuf> = (0..3)
        .map(|index| {
            let path = dir.path().join(format!("photo{index}.png"));
            std::fs::write(&path, PNG).expect("write");
            path
        })
        .collect();
    let files: Vec<String> = t
        .pick(paths)
        .await
        .into_iter()
        .map(|file| file.file)
        .collect();
    let count = t
        .cloud
        .send_rich(t.send_request("msg-5", files.clone()))
        .await
        .expect_err("count");
    assert_eq!(count.code, NanoCloudRichCodeV1::AttachmentCount.into());
    // Two inline files of 12 bytes are more than 20 inline bytes.
    let size = t
        .cloud
        .send_rich(t.send_request("msg-5", files[..2].to_vec()))
        .await
        .expect_err("size");
    assert_eq!(size.code, NanoCloudRichCodeV1::AttachmentTooLarge.into());
    assert!(t.rich.state().calls_to("send").is_empty());
    assert_eq!(
        t.rich.state().calls_to("policy").len(),
        1,
        "read once per scope"
    );
}

#[tokio::test]
async fn a_server_file_is_saved_only_to_the_granted_path_and_only_complete() {
    let f = fixture();
    let t = located().await;
    t.script(
        "messages",
        Scripted::Json(200, at(&f, "history.pageWire").clone()),
    );
    let history = t
        .cloud
        .rich_history(NanoCloudRichHistoryRequestV1 {
            fence: t.fence.clone(),
            session_id: "sess_synthetic01".to_owned(),
            offset: None,
            limit: None,
        })
        .await
        .expect("history");
    let report = history.files[1].file.clone().expect("a server file");
    assert!(history.files[1].document.is_some());
    assert!(
        history.files[2].file.is_none(),
        "a remote URL is never followed"
    );
    let text = to_value(&history).to_string();
    for secret in [
        "/api/hermes/files",
        "dG9rZW4",
        "report-key",
        "example.invalid",
    ] {
        assert!(!text.contains(secret), "{secret} in {text}");
    }

    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("report.docx");
    let ticket = t.cloud.prepare_save(t.file(&report)).expect("ticket");
    assert_eq!(ticket.suggested_name(), Some("report.docx"));
    t.script(
        "file",
        Scripted::Raw(
            200,
            "application/octet-stream",
            Bytes::from_static(b"docx bytes"),
        ),
    );
    let saved = t
        .cloud
        .save_file(ticket, Some(target.clone()))
        .await
        .expect("saved");
    assert_eq!(saved.outcome, NanoCloudSaveOutcomeV1::Saved { bytes: 10 });
    assert_eq!(std::fs::read(&target).expect("read"), b"docx bytes");
    assert_eq!(
        t.rich.state().calls_to("file")[0].route,
        "files/dG9rZW4tcmVwb3J0"
    );
    // Another owner's or a missing file is one `file-not-found`; the target stays.
    let ticket = t.cloud.prepare_save(t.file(&report)).expect("ticket");
    t.script("file", Scripted::Json(404, error_body("file_not_found")));
    let missing = t
        .cloud
        .save_file(ticket, Some(target.clone()))
        .await
        .expect_err("missing");
    assert_eq!(missing.code, NanoCloudRichCodeV1::FileNotFound.into());
    assert_eq!(std::fs::read(&target).expect("read"), b"docx bytes");
    // A closed dialog makes no request.
    let before = t.rich.state().calls_to("file").len();
    let ticket = t.cloud.prepare_save(t.file(&report)).expect("ticket");
    let cancelled = t.cloud.save_file(ticket, None).await.expect("cancelled");
    assert_eq!(cancelled.outcome, NanoCloudSaveOutcomeV1::Cancelled);
    assert_eq!(t.rich.state().calls_to("file").len(), before);
    // A replaced document drops every handle.
    assert_eq!(
        t.cloud.release_rich_document(),
        3,
        "two server files, one document"
    );
    let unknown = t.cloud.prepare_save(t.file(&report)).expect_err("dropped");
    assert_eq!(unknown.code, NanoCloudRichCodeV1::HandleUnknown.into());
}

#[tokio::test]
async fn another_location_drops_the_handles_and_a_sign_out_refuses_them_without_a_request() {
    let t = located().await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("photo.png");
    std::fs::write(&path, PNG).expect("write");
    let handle = t.pick(vec![path]).await[0].file.clone();
    // The account's profile changes on the server and a context read makes
    // the new profile the location: another location epoch.
    t.rich.state().context["profileId"] = json!("prf_2");
    let context = t
        .cloud
        .context()
        .await
        .expect("context")
        .context
        .expect("a cloud location");
    let fence = NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp,
    };
    assert_ne!(fence, t.fence);
    let before = t.rich.state().calls.len();
    let stale = t
        .cloud
        .upload_step(t.file(&handle))
        .await
        .expect_err("stale");
    assert_eq!(stale.code, NanoCloudErrorCodeV1::StaleFence.into());
    assert_eq!(t.rich.state().calls.len(), before, "no request");
    // Under the new location the old handle names nothing.
    t.policy();
    let unknown = t
        .cloud
        .upload_step(NanoCloudFileRequestV1 {
            fence: fence.clone(),
            file: handle.clone(),
        })
        .await
        .expect_err("unknown");
    assert_eq!(unknown.code, NanoCloudRichCodeV1::HandleUnknown.into());
    assert_eq!(t.rich.state().calls_to("start").len(), 0);
    // Signed out: refused before any request, no dialog either.
    t.account.sign_out(false).await.expect("signed out");
    let before = t.rich.state().calls.len();
    let released = t
        .cloud
        .release_files(NanoCloudReleaseFilesRequestV1 {
            fence: fence.clone(),
            files: vec![handle],
        })
        .expect_err("stale");
    assert_eq!(released.code, NanoCloudErrorCodeV1::StaleFence.into());
    let pick = t
        .cloud
        .prepare_pick(NanoCloudFencedRequestV1 { fence })
        .await
        .expect_err("stale");
    assert_eq!(pick.code, NanoCloudErrorCodeV1::StaleFence.into());
    assert_eq!(t.rich.state().calls.len(), before, "no request");
    drop(t.server);
}

/// Reads the context again and makes its location the test's fence.
async fn relocate(t: &mut Located) {
    let context = t
        .cloud
        .context()
        .await
        .expect("context")
        .context
        .expect("a cloud location");
    t.fence = NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp,
    };
}

#[tokio::test]
async fn retaining_the_custody_drops_only_the_handles_of_an_ended_one() {
    let mut t = located().await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("photo.png");
    std::fs::write(&path, PNG).expect("write");
    let held = |t: &Located| {
        let inner = t.cloud.rich.lock();
        (inner.registry.len(), inner.policy.is_some())
    };
    // Synchronous and without a request, whatever it drops.
    let retain = |t: &Located| {
        let before = (
            t.rich.state().calls.len(),
            t.server.state().cloud.as_ref().map(|c| c.me_reads),
        );
        let dropped = t.cloud.retain_rich_custody();
        let after = (
            t.rich.state().calls.len(),
            t.server.state().cloud.as_ref().map(|c| c.me_reads),
        );
        assert_eq!(after, before, "no request");
        dropped
    };
    let unreachable = |t: &Located, value: bool| {
        t.server
            .state()
            .cloud
            .as_mut()
            .expect("cloud facade")
            .account_unreachable = value;
    };
    t.pick(vec![path.clone()]).await;
    assert_eq!(held(&t), (1, true));

    // Status changes of the same custody and location keep every handle and
    // the policy: a refresh (usage, credits) and a transient failure.
    t.account.refresh().await.expect("refresh");
    assert_eq!(retain(&t), 0);
    unreachable(&t, true);
    assert_eq!(
        t.account.refresh().await.map(|_| ()),
        Err(crate::NanoError::Offline)
    );
    assert_eq!(t.account.status().state, crate::NanoAccountStateV1::Offline);
    assert_eq!(retain(&t), 0);
    unreachable(&t, false);
    t.account.refresh().await.expect("reachable again");
    assert_eq!(retain(&t), 0);
    assert_eq!(held(&t), (1, true));

    // Another profile is another location epoch.
    t.rich.state().context["profileId"] = json!("prf_2");
    relocate(&mut t).await;
    assert_eq!(retain(&t), 1);
    assert_eq!(held(&t), (0, false));

    // Another workspace is another custody.
    t.policy();
    t.pick(vec![path.clone()]).await;
    assert_eq!(held(&t), (1, true));
    t.account
        .select_workspace("ws_synthetic02")
        .await
        .expect("workspace");
    assert_eq!(retain(&t), 1);
    assert_eq!(held(&t), (0, false));

    // Back to the first workspace: a new custody, which a sign-out ends.
    t.account
        .select_workspace("ws_synthetic01")
        .await
        .expect("workspace");
    wait_for(&t.account, |status| {
        status
            .entitlements
            .as_ref()
            .is_some_and(|entitlements| entitlements.workspace_id == "ws_synthetic01")
    })
    .await;
    relocate(&mut t).await;
    t.policy();
    t.pick(vec![path]).await;
    assert_eq!(retain(&t), 0);
    t.account.sign_out(false).await.expect("signed out");
    assert_eq!(retain(&t), 1);
    assert_eq!(held(&t), (0, false));
    drop(t.server);
}

// ---------------------------------------------------------------------------
// Custody races: requests, bodies, renames and identities
// ---------------------------------------------------------------------------

/// How an admitted custody ends, each through the code that ends it in the
/// product.
#[derive(Debug, Clone, Copy)]
enum Ends {
    /// A sign-out: another account generation.
    SignOut,
    /// Another workspace: another cloud epoch of the same generation.
    Workspace,
    /// The location cleared (`409 profile_changed`): another location epoch.
    Location,
    /// The main-window document replaced: another scope of the handles.
    Document,
}

impl Ends {
    const ALL: [Self; 4] = [
        Self::SignOut,
        Self::Workspace,
        Self::Location,
        Self::Document,
    ];
    /// The ends that keep the account generation, which was all a request
    /// asked before it was sent.
    const KEEPING_THE_GENERATION: [Self; 3] = [Self::Workspace, Self::Location, Self::Document];
}

/// Ends the custody of the fixture's location the way `ends` names.
async fn end_custody(ends: Ends, cloud: &NanoCloud, account: &NanoAccount) {
    match ends {
        Ends::SignOut => {
            account.sign_out(false).await.expect("signed out");
        }
        Ends::Workspace => {
            account
                .select_workspace("ws_synthetic02")
                .await
                .expect("another workspace");
        }
        Ends::Location => {
            let epoch = cloud.shared.lock().epoch;
            cloud.shared.end_location(epoch);
        }
        Ends::Document => {
            cloud.release_rich_document();
        }
    }
}

/// Runs `test` on a runtime with one blocking thread: while a test holds
/// it, a command waits at its next file operation (a hash, a chunk read).
fn on_one_blocking_thread(test: impl Future<Output = ()>) {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(1)
        .build()
        .expect("runtime")
        .block_on(test);
}

/// The runtime's only blocking thread, held until [`Self::release`].
struct BlockingHeld {
    release: std::sync::mpsc::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}

impl BlockingHeld {
    async fn take() -> Self {
        let (started, running) = tokio::sync::oneshot::channel();
        let (release, released) = std::sync::mpsc::channel::<()>();
        let task = tokio::task::spawn_blocking(move || {
            let _ = started.send(());
            let _ = released.recv();
        });
        running.await.expect("the blocking thread is held");
        Self { release, task }
    }

    async fn release(self) {
        drop(self.release);
        self.task.await.expect("released");
    }
}

/// Polls `future` once, in the test's own task.
async fn poll_once<F: Future + ?Sized>(mut future: Pin<&mut F>) -> Poll<F::Output> {
    std::future::poll_fn(|cx| Poll::Ready(future.as_mut().poll(cx))).await
}

/// A save ticket of the fixture history's server file.
async fn save_ticket(t: &Located) -> NanoCloudSaveTicket {
    t.script(
        "messages",
        Scripted::Json(200, at(&fixture(), "history.pageWire").clone()),
    );
    let history = t
        .cloud
        .rich_history(NanoCloudRichHistoryRequestV1 {
            fence: t.fence.clone(),
            session_id: "sess_synthetic01".to_owned(),
            offset: None,
            limit: None,
        })
        .await
        .expect("history");
    let report = history.files[1].file.clone().expect("a server file");
    t.cloud.prepare_save(t.file(&report)).expect("ticket")
}

/// Claim 1: a send whose custody ended while it hashed its files, the
/// account generation unchanged, is refused without a request. The old
/// dispatch asked the generation only and still sent it.
#[test]
fn a_send_whose_custody_ended_while_it_hashed_makes_no_request() {
    on_one_blocking_thread(async {
        for ends in Ends::KEEPING_THE_GENERATION {
            let t = located().await;
            t.policy();
            let dir = tempfile::tempdir().expect("tempdir");
            let path = dir.path().join("photo.png");
            std::fs::write(&path, PNG).expect("write");
            let handle = t.pick(vec![path]).await[0].file.clone();
            t.script(
                "send",
                Scripted::Raw(200, "text/event-stream", turn_stream()),
            );
            // The policy is the pick's: the first poll reaches the file operation
            // without a request.
            assert!(t.cloud.rich.lock().policy.is_some());
            let held = BlockingHeld::take().await;
            let mut send = std::pin::pin!(t.cloud.send_rich(t.send_request("msg-1", vec![handle])));
            assert!(
                poll_once(send.as_mut()).await.is_pending(),
                "the send waits for its hash: {ends:?}"
            );
            end_custody(ends, &t.cloud, &t.account).await;
            held.release().await;
            let refused = send.await.expect_err("refused");
            assert_eq!(
                refused.code,
                NanoCloudErrorCodeV1::StaleFence.into(),
                "{ends:?}"
            );
            assert!(
                t.rich.state().calls_to("send").is_empty(),
                "no request: {ends:?}"
            );
            drop(t.server);
        }
    });
}

/// Claim 1: an upload step whose custody ended while it read its chunk is
/// refused without a request.
#[test]
fn an_upload_step_whose_custody_ended_while_it_read_makes_no_request() {
    on_one_blocking_thread(async {
        let f = fixture();
        for ends in Ends::KEEPING_THE_GENERATION {
            let t = located().await;
            t.policy();
            let dir = tempfile::tempdir().expect("tempdir");
            let path = dir.path().join("table.csv");
            std::fs::write(&path, CSV).expect("write");
            let handle = t.pick(vec![path]).await[0].file.clone();
            t.script(
                "start",
                Scripted::Json(200, at(&f, "upload.startWire").clone()),
            );
            t.cloud.upload_step(t.file(&handle)).await.expect("start");
            t.script(
                "chunk",
                Scripted::Json(200, at(&f, "upload.doneWire").clone()),
            );
            assert!(t.cloud.rich.lock().policy.is_some());
            let held = BlockingHeld::take().await;
            let mut step = std::pin::pin!(t.cloud.upload_step(t.file(&handle)));
            assert!(
                poll_once(step.as_mut()).await.is_pending(),
                "the step reads its chunk: {ends:?}"
            );
            end_custody(ends, &t.cloud, &t.account).await;
            held.release().await;
            let refused = step.await.expect_err("refused");
            assert_eq!(
                refused.code,
                NanoCloudErrorCodeV1::StaleFence.into(),
                "{ends:?}"
            );
            assert!(
                t.rich.state().calls_to("chunk").is_empty(),
                "no request: {ends:?}"
            );
            drop(t.server);
        }
    });
}

/// Claim 1: a pending request is cut once its custody ended, its token
/// refresh and retry included. The server holds the first request and then
/// answers `401`; the old dispatch refreshed and sent it again.
#[tokio::test]
async fn a_pending_request_is_cut_once_its_custody_ended_and_never_retried() {
    for ends in Ends::KEEPING_THE_GENERATION {
        let t = located().await;
        let ticket = save_ticket(&t).await;
        let dir = tempfile::tempdir().expect("tempdir");
        let target = dir.path().join("report.docx");
        std::fs::write(&target, b"old").expect("write");
        t.script("file", Scripted::Json(401, error_body("unauthorized")));
        t.script(
            "file",
            Scripted::Raw(
                200,
                "application/octet-stream",
                Bytes::from_static(b"docx bytes"),
            ),
        );
        let hold = t.rich.state().hold("file");
        let save = t.cloud.save_file(ticket, Some(target.clone()));
        let end = async {
            hold.arrived.notified().await;
            end_custody(ends, &t.cloud, &t.account).await;
            hold.release.notify_one();
        };
        let (saved, ()) = tokio::join!(save, end);
        assert_eq!(
            saved.map(drop).map_err(|error| error.code),
            Err(NanoCloudErrorCodeV1::StaleFence.into()),
            "{ends:?}"
        );
        assert_eq!(
            t.rich.state().calls_to("file").len(),
            1,
            "cut, not retried: {ends:?}"
        );
        assert_eq!(std::fs::read(&target).expect("read"), b"old", "{ends:?}");
        assert_eq!(
            std::fs::read_dir(dir.path()).expect("dir").count(),
            1,
            "no partial left: {ends:?}"
        );
        drop(t.server);
    }
}

/// A custodian that runs `inside` within the decision of `held`: after its
/// validation and before the rename, while it holds its locks.
struct Window<F> {
    held: Held,
    inside: F,
}

impl<F: FnOnce() + Send + 'static> Custodian for Window<F> {
    fn while_held<T>(self, replace: impl FnOnce() -> T) -> Option<T> {
        let Self { held, inside } = self;
        held.while_held(move || {
            inside();
            replace()
        })
    }
}

/// Whether `lock` is held right now, without waiting for it.
fn held_now<T>(lock: &std::sync::Mutex<T>) -> bool {
    matches!(lock.try_lock(), Err(std::sync::TryLockError::WouldBlock))
}

/// A complete download of `bytes` for `target`, not committed yet.
async fn partial_of(target: &Path, bytes: &'static [u8]) -> Partial {
    let mut partial = Partial::create(target.to_path_buf())
        .await
        .expect("partial");
    partial
        .write(Bytes::from_static(bytes))
        .await
        .expect("write");
    partial
}

/// Claim 2: a save's rename and the end of its custody are serialized. An
/// end attempted between the decision and the rename — a sign-out, another
/// workspace, a cleared location, a replaced document, each through its own
/// code on another thread — finds the family's, the account's and the
/// location's state locks held, and it completes only after the rename.
/// Once it completed, the next decision refuses: the partial file is
/// removed and the target stays.
#[tokio::test]
async fn an_end_of_custody_waits_for_a_rename_it_did_not_precede() {
    for ends in Ends::ALL {
        let t = located().await;
        let admitted = t.cloud.admit_rich(&t.fence).expect("admitted");
        let dir = tempfile::tempdir().expect("tempdir");
        let target = dir.path().join("report.docx");
        std::fs::write(&target, b"old").expect("write");
        let partial = partial_of(&target, b"new").await;

        let (open, opened) = std::sync::mpsc::channel::<()>();
        let (attempt, attempted) = std::sync::mpsc::channel::<()>();
        let (probe, probed) = std::sync::mpsc::channel::<[bool; 3]>();
        // The decision runs on the blocking pool, the end on the contender's
        // own thread. The test's thread stays in the runtime's `block_on`,
        // awaiting both, so it drives the I/O and timers of the contender's
        // `Handle::block_on` (enough on this one-thread runtime).
        let runtime = tokio::runtime::Handle::current();
        let (cloud, account) = (t.cloud.clone(), t.account.clone());
        let contender = std::thread::spawn(move || {
            opened.recv().expect("inside the decision");
            attempt.send(()).expect("attempting");
            runtime.block_on(end_custody(ends, &cloud, &account));
        });
        let (rich, shared, locked) = (
            t.cloud.rich.clone(),
            t.cloud.shared.clone(),
            t.account.clone(),
        );
        let window = Window {
            held: t.cloud.held(&admitted),
            inside: move || {
                probe
                    .send([
                        held_now(&rich.0.inner),
                        locked.state_locked(),
                        held_now(&shared.state),
                    ])
                    .expect("probed");
                open.send(()).expect("open");
                attempted.recv().expect("the end is attempted");
            },
        };
        let committed = partial.commit_while(window).await;
        let joined = tokio::task::spawn_blocking(move || contender.join())
            .await
            .expect("joined");
        assert!(joined.is_ok(), "the end completed: {ends:?}");
        assert_eq!(
            probed.recv().expect("probes"),
            [true; 3],
            "the family's, the account's and the location's locks: {ends:?}"
        );
        assert_eq!(committed, Ok(Some(3)), "renamed in custody: {ends:?}");
        assert_eq!(std::fs::read(&target).expect("read"), b"new", "{ends:?}");
        assert!(!t.cloud.held(&admitted).holds(), "ended: {ends:?}");

        let later = partial_of(&target, b"newer").await;
        assert_eq!(
            later.commit_while(t.cloud.held(&admitted)).await,
            Ok(None),
            "{ends:?}"
        );
        assert_eq!(std::fs::read(&target).expect("read"), b"new", "{ends:?}");
        assert_eq!(
            std::fs::read_dir(dir.path()).expect("dir").count(),
            1,
            "no partial left: {ends:?}"
        );
        drop(t.server);
    }
}

/// Claim 4: a send dropped while the server holds its whole request still
/// records the digests it sent, so a retry of the same message with other
/// bytes is refused instead of becoming another message. The old send
/// recorded them only once an answer came.
#[tokio::test]
async fn a_send_dropped_while_pending_keeps_the_identity_it_may_have_sent() {
    let t = located().await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("photo.png");
    std::fs::write(&path, PNG).expect("write");
    let handle = t.pick(vec![path.clone()]).await[0].file.clone();
    t.script(
        "send",
        Scripted::Raw(200, "text/event-stream", turn_stream()),
    );
    let hold = t.rich.state().hold("send");
    tokio::select! {
        biased;
        () = hold.arrived.notified() => {}
        sent = t.cloud.send_rich(t.send_request("msg-2", vec![handle.clone()])) => {
            panic!("a held send answered: {sent:?}");
        }
    }
    hold.release.notify_one();
    // Other bytes of the same size and modification time.
    let modified = std::fs::metadata(&path)
        .and_then(|metadata| metadata.modified())
        .expect("modified");
    let mut other = PNG.to_vec();
    other[11] = 0x0E;
    std::fs::write(&path, &other).expect("rewrite");
    std::fs::File::options()
        .write(true)
        .open(&path)
        .and_then(|file| file.set_modified(modified))
        .expect("restore the modification time");
    let changed = t
        .cloud
        .send_rich(t.send_request("msg-2", vec![handle]))
        .await
        .expect_err("changed");
    assert_eq!(changed.code, NanoCloudRichCodeV1::AttachmentChanged.into());
    assert_eq!(t.rich.state().calls_to("send").len(), 1);
    drop(t.server);
}

/// What a thread runs inside the seam of its next rich admission.
type Pause = Box<dyn FnOnce()>;

thread_local! {
    /// What this thread runs, once, between its next rich admission's
    /// `admit_family` and the admission's section under the family's lock.
    static AFTER_ADMISSION: RefCell<Option<Pause>> = const { RefCell::new(None) };
}

/// The test seam of `NanoCloud::admit_rich`: runs what this thread set with
/// [`pause_after_admission`], once; nothing on any other thread.
pub(super) fn after_admission() {
    if let Some(pause) = AFTER_ADMISSION.with(|after| after.borrow_mut().take()) {
        pause();
    }
}

/// Makes this thread's next rich admission run `pause` after
/// `admit_family` released its locks and before the family's lock.
fn pause_after_admission(pause: impl FnOnce() + 'static) {
    AFTER_ADMISSION.with(|after| *after.borrow_mut() = Some(Box::new(pause)));
}

/// The admission note (root request R1): an admission overtaken between
/// `admit_family` and the family's lock — another location read, then a
/// command admitted under it with a picked file and a pending upload step —
/// is refused. Entering its ended scope dropped the newer handle and cut
/// the newer request.
#[tokio::test]
async fn an_overtaken_admission_is_refused_and_leaves_the_newer_scope_alone() {
    let mut t = located().await;
    let f = fixture();
    let (admitted, overtaken) = tokio::sync::oneshot::channel::<()>();
    let (resume, resumed) = std::sync::mpsc::channel::<()>();
    let (cloud, old) = (t.cloud.clone(), t.fence.clone());
    let stale = std::thread::spawn(move || {
        pause_after_admission(move || {
            admitted.send(()).expect("admitted");
            resumed.recv().expect("resumed");
        });
        cloud.admit_rich(&old).map(drop).map_err(|error| error.code)
    });
    overtaken.await.expect("admitted, before the family's lock");

    // Meanwhile: another location, and a command admitted under it with a
    // picked file and a pending upload step.
    t.rich.state().context["profileId"] = json!("prf_2");
    relocate(&mut t).await;
    t.policy();
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("table.csv");
    std::fs::write(&path, CSV).expect("write");
    let handle = t.pick(vec![path]).await[0].file.clone();
    t.script(
        "start",
        Scripted::Json(200, at(&f, "upload.startWire").clone()),
    );
    let hold = t.rich.state().hold("start");
    let step = t.cloud.upload_step(t.file(&handle));
    let finish = async {
        hold.arrived.notified().await;
        let released = t
            .cloud
            .release_files(NanoCloudReleaseFilesRequestV1 {
                fence: t.fence.clone(),
                files: vec![handle.clone()],
            })
            .expect("skip pending");
        assert_eq!(released.released, 0);
        resume.send(()).expect("resume");
        let stale = tokio::task::spawn_blocking(move || stale.join())
            .await
            .expect("joined")
            .expect("the overtaken admission completed");
        hold.release.notify_one();
        stale
    };
    let (step, stale) = tokio::join!(step, finish);
    let kept = t.cloud.rich.lock().registry.local(&handle).is_some();
    assert_eq!(
        (stale, step.map(drop).map_err(|error| error.code), kept),
        (Err(NanoCloudErrorCodeV1::StaleFence), Ok(()), true),
        "refused; the newer handle and its request stay"
    );
    drop(t.server);
}
