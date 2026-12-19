//! The live boundary of the rich family: the real `.NET` facade
//! (`NanoDesktopCloudRichController`, and the history route of the v1
//! controller, behind the device scheme, its filter, the owner resolver and
//! the stream right, over the upload gate, the attachment form and the file
//! tokens the web chat shares, with the real secret protector on ephemeral
//! keys) read by the real account and cloud of this crate.
//!
//! `NanoDesktopCloudLoopbackHost` serves the family through
//! `NanoDesktopCloudLoopbackRich`. Only its database, its workspace lookup
//! and its runtime are synthetic: the runtime assembles uploads in memory,
//! hands turns to the host's runtime (one chunk, then waiting), answers one
//! history with three files (the owner's, another profile's of the same
//! workspace, and a token this server never issued) and serves only the
//! owner's. FakeNano only signs in here, as in `cloud/tests/dotnet.rs`, and
//! passes every cloud request on to the `.NET` host. Breadth (stale fences,
//! safe mode, lost answers, resumes) stays with the scripted facade of
//! `fake.rs`; this test proves that the real routes speak the same wire.
//!
//! Ignored: it needs that host running, named by `PIUI_NANO_DOTNET_LOOPBACK`
//! (the handoff file, holding the host's origin and no secret). The host
//! issues one device token, so one loopback test runs per host. The token
//! comes over loopback and is kept in memory only. Synthetic evidence only.

use http::Method;
use sha2::{Digest as _, Sha256};

use super::*;
use crate::cloud::{NanoCloudReadOutcomeV2, NanoCloudReadStreamRequestV2, StreamFrame};
use crate::testing::test_client;
use crate::wire::tests::server_fixture;

/// The variable naming the handoff file of the `.NET` loopback host.
const HANDOFF: &str = "PIUI_NANO_DOTNET_LOOPBACK";
/// `NanoDesktopCloudLoopbackRich.FilesSession`.
const FILES_SESSION: &str = "sess_loopbackfiles";
/// `NanoDesktopCloudLoopbackRich.ReportBytes`.
const REPORT: &[u8] = b"PK\x03\x04 synthetic report bytes";
/// Ten bytes named `.pdf` that are not a PDF.
const NOT_A_PDF: &[u8] = b"not a pdf\n";
const MESSAGE: &str = "Synthetic: here is the table";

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
        let origin = field(&handoff, "origin");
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

fn field(value: &Value, key: &str) -> String {
    value[key]
        .as_str()
        .unwrap_or_else(|| panic!("{key} is text"))
        .to_owned()
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn fenced(fence: &NanoCloudHostFenceV1) -> NanoCloudFencedRequestV1 {
    NanoCloudFencedRequestV1 {
        fence: fence.clone(),
    }
}

fn file(fence: &NanoCloudHostFenceV1, file: &str) -> NanoCloudFileRequestV1 {
    NanoCloudFileRequestV1 {
        fence: fence.clone(),
        file: file.to_owned(),
    }
}

/// The one file at `path`, picked as the system dialog would grant it.
async fn pick(
    cloud: &NanoCloud,
    fence: &NanoCloudHostFenceV1,
    path: PathBuf,
) -> NanoCloudLocalFileV1 {
    let ticket = cloud.prepare_pick(fenced(fence)).await.expect("ticket");
    match cloud
        .complete_pick(ticket, Some(vec![path]))
        .await
        .expect("pick")
        .outcome
    {
        NanoCloudPickOutcomeV1::Picked { mut files } => {
            assert_eq!(files.len(), 1);
            files.remove(0)
        }
        NanoCloudPickOutcomeV1::Cancelled => panic!("cancelled"),
    }
}

#[tokio::test]
#[ignore = "needs the .NET loopback host named by PIUI_NANO_DOTNET_LOOPBACK"]
async fn the_real_facade_takes_an_uploaded_file_into_a_turn_and_serves_only_the_owners_history_file()
 {
    let host = DotnetHost::from_handoff();
    let device = host.control(Method::POST, "device").await;
    let workspace = field(&device, "workspaceId");

    let server = FakeNano::start().await;
    {
        let mut state = server.state();
        // The meta document offers the facade; every cloud request goes on to the `.NET` host.
        state.cloud = Some(FakeCloud::new(json!({})));
        state.access_override = Some(field(&device, "accessToken"));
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
    let cloud = NanoCloud::new(account.clone(), false);

    // The location the facade resolved for the device's owner, with both conversation versions.
    let context = cloud
        .context()
        .await
        .expect("context")
        .context
        .expect("a cloud location");
    assert_eq!(context.location.workspace_id, workspace);
    let fence = NanoCloudHostFenceV1 {
        location: context.location.key(),
        account_generation: Some(context.account_generation),
        custody_stamp: context.custody_stamp,
    };

    // The rules are the shared vector: the real policy reads as the fixture's host policy.
    let policy = cloud.rich_policy_v1(fenced(&fence)).await.expect("policy");
    assert_eq!(
        to_value(policy.policy),
        at(&fixture(), "policy.host").clone()
    );

    // A document uploads through the real gate: a session, then one chunk whose header is checked.
    let dir = tempfile::tempdir().expect("tempdir");
    let table = dir.path().join("table.csv");
    std::fs::write(&table, CSV).expect("write");
    let picked = pick(&cloud, &fence, table).await;
    assert_eq!(
        (picked.route, picked.size),
        (NanoCloudFileRouteV1::Upload, 10)
    );
    let handle = picked.file.clone();
    let started = cloud
        .upload_step(file(&fence, &handle))
        .await
        .expect("start");
    assert_eq!(
        started.upload,
        NanoCloudUploadStateV1::Uploading { sent: 0, size: 10 }
    );
    let uploaded = cloud
        .upload_step(file(&fence, &handle))
        .await
        .expect("chunk");
    assert_eq!(
        uploaded.upload,
        NanoCloudUploadStateV1::Uploaded { size: 10 }
    );

    // The turn names the uploaded file and streams from its start.
    let sent = cloud
        .send_rich(NanoCloudSendRichRequestV1 {
            fence: fence.clone(),
            client_message_id: "msg-loopback-1".to_owned(),
            session_id: None,
            message: MESSAGE.to_owned(),
            model: None,
            files: vec![handle],
        })
        .await
        .expect("send");
    let NanoCloudSendOutcomeV1::Streaming {
        stream_id, turn_id, ..
    } = sent.outcome
    else {
        panic!("not streaming: {:?}", sent.outcome);
    };
    loop {
        let answer = cloud
            .read_stream_v2(NanoCloudReadStreamRequestV2 {
                fence: fence.clone(),
                stream_id: stream_id.clone(),
            })
            .await
            .expect("read");
        match answer.outcome {
            NanoCloudReadOutcomeV2::Frame {
                turn_id: read,
                frame,
            } => {
                assert_eq!(read, turn_id);
                match *frame {
                    StreamFrame::Event { event } => {
                        let written = serde_json::to_string(&event).expect("event json");
                        if written.contains("Synthetic part 1.") {
                            break;
                        }
                    }
                    end => panic!("ended before the first chunk: {end:?}"),
                }
            }
            NanoCloudReadOutcomeV2::NotOpen => panic!("not open"),
        }
    }

    // The runtime holds the file whole, byte for byte, and the turn names exactly that upload.
    let runtime = host.control(Method::GET, "rich").await;
    let uploads = runtime["uploads"].as_array().expect("uploads");
    assert_eq!(uploads.len(), 1);
    assert_eq!(uploads[0]["name"], "table.csv");
    assert_eq!(uploads[0]["received"], 10);
    assert_eq!(uploads[0]["chunks"], 1);
    assert_eq!(uploads[0]["done"], true);
    assert_eq!(uploads[0]["sha256"], Value::from(sha256(CSV)));
    let upload_id = field(&uploads[0], "uploadId");
    assert!(upload_id.ends_with("/table.csv"), "{upload_id}");
    assert_eq!(runtime["whole"], json!([]), "no whole-file fallback");
    assert_eq!(
        runtime["streams"],
        json!([{
            "message": MESSAGE,
            "sessionId": null,
            "attachments": [{
                "fileName": "table.csv",
                "contentType": "text/csv",
                "uploadId": upload_id,
                "uploadedSize": 10,
                "inlineBytes": 0
            }]
        }])
    );

    // History files become handles; no token or address reaches the answer.
    let history = cloud
        .rich_history(NanoCloudRichHistoryRequestV1 {
            fence: fence.clone(),
            session_id: FILES_SESSION.to_owned(),
            offset: None,
            limit: None,
        })
        .await
        .expect("history");
    assert_eq!(history.page.messages.len(), 2);
    assert_eq!(history.files.len(), 3);
    let handles: Vec<String> = history
        .files
        .iter()
        .map(|entry| {
            assert_eq!(entry.message, 1);
            entry.file.clone().expect("a server file")
        })
        .collect();
    let text = to_value(&history).to_string();
    for secret in ["/api/hermes/files", "Zm9yZ2Vk", "/workspace/"] {
        assert!(!text.contains(secret), "{secret} in the answer");
    }

    // The owner's file is saved complete to the granted path.
    let target = dir.path().join("report.docx");
    let ticket = cloud
        .prepare_save(file(&fence, &handles[0]))
        .expect("ticket");
    assert_eq!(ticket.suggested_name(), Some("report.docx"));
    let saved = cloud
        .save_file(ticket, Some(target.clone()))
        .await
        .expect("saved");
    assert_eq!(
        saved.outcome,
        NanoCloudSaveOutcomeV1::Saved {
            bytes: u64::try_from(REPORT.len()).expect("length")
        }
    );
    assert_eq!(std::fs::read(&target).expect("read"), REPORT);

    // Another profile's token and a token this server never issued are one `file-not-found`,
    // refused before the runtime is asked; nothing is written.
    for (entry, name) in [(&handles[1], "foreign.docx"), (&handles[2], "forged.docx")] {
        let target = dir.path().join(name);
        let ticket = cloud.prepare_save(file(&fence, entry)).expect("ticket");
        let refused = cloud
            .save_file(ticket, Some(target.clone()))
            .await
            .expect_err("refused");
        assert_eq!(refused.code, NanoCloudRichCodeV1::FileNotFound.into());
        assert!(!target.exists(), "nothing is written for {name}");
    }

    // A file that is not what its name says is refused by the gate at its first chunk.
    let pdf = dir.path().join("report.pdf");
    std::fs::write(&pdf, NOT_A_PDF).expect("write");
    let picked = pick(&cloud, &fence, pdf).await;
    assert_eq!(picked.route, NanoCloudFileRouteV1::Upload);
    let started = cloud
        .upload_step(file(&fence, &picked.file))
        .await
        .expect("start");
    assert_eq!(
        started.upload,
        NanoCloudUploadStateV1::Uploading { sent: 0, size: 10 }
    );
    let refused = cloud
        .upload_step(file(&fence, &picked.file))
        .await
        .expect_err("format");
    assert_eq!(refused.code, NanoCloudRichCodeV1::AttachmentFormat.into());

    // What reached the runtime: one history read, the owner's file only, no byte of the refused
    // file (its upload was dropped), and the one turn.
    let runtime = host.control(Method::GET, "rich").await;
    assert_eq!(runtime["histories"], 1);
    assert_eq!(
        runtime["opened"],
        json!(["/workspace/synthetic/report.docx"])
    );
    let uploads = runtime["uploads"].as_array().expect("uploads");
    assert_eq!(uploads.len(), 2);
    assert_eq!(uploads[1]["name"], "report.pdf");
    assert_eq!(uploads[1]["received"], 0);
    assert_eq!(uploads[1]["chunks"], 0);
    assert_eq!(uploads[1]["cancelled"], true);
    assert_eq!(runtime["streams"].as_array().expect("streams").len(), 1);
    assert_eq!(host.control(Method::GET, "runtime").await["streams"], 1);
}
