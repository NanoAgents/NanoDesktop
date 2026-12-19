//! The graphs family's gate (`crate::graphs::GraphGate`, Stage 5C) over this
//! cloud location: the location's own admission, custody and transport for
//! the facade routes of `contracts/nano-cloud-graphs-v1.ts`.
//!
//! Registered by `mod graph_gate;` in `cloud.rs` and `pub mod graphs;` in
//! `lib.rs`, in the one change that adds `("graphs", 1)` to
//! `families::IMPLEMENTED_FAMILIES` and registers the ten Tauri commands of
//! `nano/cloud_commands/graphs.rs`.
//!
//! # Boundary
//!
//! - **One location owner.** Admission is the location's own
//!   `admit_family(fence, "graphs", 1)`: `safe-mode` in safe mode, a stale or
//!   signed-out fence `stale-fence`, a location that did not declare the pair
//!   `feature-unavailable`, each decided under the location's one lock and
//!   without a request. [`GraphAdmission`] is that [`Admitted`] and nothing
//!   else: no second custody, cache or credential.
//! - **One transport.** Every request goes through
//!   `NanoAccount::send_authorized` with the admitted generation and names the
//!   admitted profile in `X-Nano-Cloud-Profile`. The gate reads bodies and
//!   classifies nothing: what a status means, including the refusals that
//!   end the location through [`GraphGate::end_location`] (`profile_changed`,
//!   `profile_unavailable`, `workspace_not_found`), is the family's.
//! - **Bodies.** A JSON answer within `MAX_API_BODY`; the stored document of
//!   a draft as its raw UTF-8 text within
//!   [`NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT`], the owner's request limit,
//!   with its revision header. A request's body is `serde_json::to_vec` of its
//!   JSON, exactly [`GraphRequest::body_len`] bytes, which the family has
//!   already held to that limit. A request that carries a document has no
//!   total deadline (the client's connect and read timeouts apply), as the
//!   rich family's transfers; every other request keeps `API_TIMEOUT`.

use bytes::Bytes;
use reqwest::Method;
use reqwest::header::{ACCEPT, CONTENT_TYPE, HeaderMap};

use crate::NanoError;
use crate::graphs::{
    GraphBody, GraphGate, GraphMethod, GraphReply, GraphRequest,
    NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT, NANO_CLOUD_GRAPHS_FAMILY_ID,
    NANO_CLOUD_GRAPHS_FAMILY_VERSION, NANO_CLOUD_GRAPHS_REVISION_HEADER, is_json,
};
use crate::net::{API_TIMEOUT, MAX_API_BODY, MAX_ERROR_BODY, read_capped};

use super::{Admitted, NanoCloud, NanoCloudErrorCodeV1, NanoCloudHostFenceV1, PROFILE_HEADER};

/// One admitted graphs command: the location's own admission (its custody,
/// location epoch and profile). Opaque outside `cloud`.
pub struct GraphAdmission(Admitted);

fn method(method: GraphMethod) -> Method {
    match method {
        GraphMethod::Get => Method::GET,
        GraphMethod::Put => Method::PUT,
        GraphMethod::Post => Method::POST,
    }
}

/// The revision header of a document answer as sent: `None` when absent; a
/// value that no revision is (empty) when it is not visible ASCII or when
/// the answer repeats it.
fn revision(headers: &HeaderMap) -> Option<String> {
    let mut values = headers.get_all(NANO_CLOUD_GRAPHS_REVISION_HEADER).iter();
    let first = values.next()?;
    if values.next().is_some() {
        return Some(String::new());
    }
    Some(first.to_str().unwrap_or_default().to_owned())
}

/// A success body within `cap`: `None` beyond it, `offline` when it broke off
/// (the request reached the server; what it did is unknown).
async fn read_body(
    response: &mut reqwest::Response,
    cap: usize,
) -> Result<Option<Vec<u8>>, NanoCloudErrorCodeV1> {
    match read_capped(response, cap).await {
        Ok(body) => Ok(Some(body)),
        Err(NanoError::UnsupportedServer) => Ok(None),
        Err(_) => Err(NanoCloudErrorCodeV1::Offline),
    }
}

impl GraphGate for NanoCloud {
    type Admission = GraphAdmission;

    fn admit(&self, fence: &NanoCloudHostFenceV1) -> Result<GraphAdmission, NanoCloudErrorCodeV1> {
        self.admit_family(
            fence,
            NANO_CLOUD_GRAPHS_FAMILY_ID,
            NANO_CLOUD_GRAPHS_FAMILY_VERSION,
        )
        .map(GraphAdmission)
        .map_err(|error| error.code)
    }

    async fn send(
        &self,
        admission: &GraphAdmission,
        request: GraphRequest,
    ) -> Result<GraphReply, NanoCloudErrorCodeV1> {
        let admitted = &admission.0;
        let route: Vec<&str> = request.path.iter().map(String::as_str).collect();
        let mut url = self.url(&admitted.custody.workspace, &route);
        if !request.query.is_empty() {
            url.query_pairs_mut().extend_pairs(
                request
                    .query
                    .iter()
                    .map(|(name, value)| (*name, value.as_str())),
            );
        }
        let payload = request
            .body
            .as_ref()
            .map(|json| serde_json::to_vec(json).map(Bytes::from))
            .transpose()
            .map_err(|_| NanoCloudErrorCodeV1::Invalid)?;
        let deadline = request.is_small();
        let verb = method(request.method);
        let profile = admitted.profile.as_str();
        let mut response = self
            .account()
            .send_authorized(admitted.custody.generation, |http, token| {
                let built = http
                    .request(verb.clone(), url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .header(PROFILE_HEADER, profile);
                let built = if deadline {
                    built.timeout(API_TIMEOUT)
                } else {
                    built
                };
                match &payload {
                    Some(bytes) => built
                        .header(CONTENT_TYPE, "application/json")
                        .body(bytes.clone()),
                    None => built,
                }
            })
            .await
            .map_err(NanoCloudErrorCodeV1::from_account)?;
        if !response.status().is_success() {
            let status = response.status().as_u16();
            let body = read_capped(&mut response, MAX_ERROR_BODY)
                .await
                .unwrap_or_default();
            return Ok(GraphReply::Refused { status, body });
        }
        Ok(match request.expects {
            GraphBody::Json => read_body(&mut response, MAX_API_BODY)
                .await?
                .filter(|bytes| is_json(bytes))
                .map_or(GraphReply::Unreadable, GraphReply::Answered),
            GraphBody::Document => {
                let revision = revision(response.headers());
                read_body(&mut response, NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT)
                    .await?
                    .and_then(|bytes| String::from_utf8(bytes).ok())
                    .map_or(GraphReply::Unreadable, |text| GraphReply::Document {
                        revision,
                        text,
                    })
            }
        })
    }

    fn holds(&self, admission: &GraphAdmission) -> bool {
        NanoCloud::holds(self, &admission.0)
    }

    fn end_location(&self, admission: &GraphAdmission) {
        self.shared.end_location(admission.0.epoch);
    }
}

#[cfg(test)]
mod tests {
    //! The graphs gate over the real cloud location and account against
    //! `FakeNano`, which forwards the cloud facade to the scripted graphs fake
    //! (`fake` below): admission without a request (an undeclared family,
    //! safe mode, a stale fence, a signed-out account), the admitted profile and
    //! the exact body on the wire, custody across a request in flight (a
    //! sign-out, a changed family declaration), a changed profile ending the
    //! location, and both document bodies to the byte at the owner's request
    //! limit. Synthetic evidence only: the `.NET` facade is the integration
    //! proof (`dotnet` below, ignored without its loopback host).
    //!
    //! `FakeNano`'s forwarding (`testing.rs` `forward_to`) passes the revision
    //! header of a document answer back with its `Content-Type`.

    use bytes::Bytes;
    use serde_json::{Value, json};

    use super::*;
    use crate::NanoAccount;
    use crate::graphs::{
        NanoCloudGraphs, NanoCloudGraphsFencedRequestV1, NanoCloudGraphsReadRequestV1,
        NanoCloudGraphsSaveOutcomeV1, NanoCloudGraphsSaveRequestV1,
    };
    use crate::testing::{FakeCloud, FakeNano, Forward, wait_for};
    use fake::{GraphFake, Scripted, error_body};

    const DRAFT: &str = "6f0b6c1e-2a4d-4c55-9a51-2f6a3d8e7b10";

    struct Located {
        server: FakeNano,
        fake: GraphFake,
        account: NanoAccount,
        cloud: NanoCloud,
        graphs: NanoCloudGraphs<NanoCloud>,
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

    /// A location that declares the graphs family.
    fn declared() -> Value {
        json!([{ "id": "conversations", "version": 1 }, { "id": "graphs", "version": 1 }])
    }

    async fn located_with(families: Value, safe_mode: bool) -> Located {
        let fake = GraphFake::start(context_wire(families)).await;
        let server = FakeNano::start().await;
        {
            let mut s = server.state();
            // The meta document offers the cloud; the facade is the graphs fake.
            s.cloud = Some(FakeCloud::new(json!({})));
            s.forward = Some(Forward {
                origin: fake.origin.clone(),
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
        let graphs = NanoCloudGraphs::new(cloud.clone());
        Located {
            server,
            fake,
            account,
            cloud,
            graphs,
            fence,
        }
    }

    impl Located {
        fn script(&self, key: &'static str, answer: Scripted) {
            self.fake.state().script(key, answer);
        }

        fn fenced(&self) -> NanoCloudGraphsFencedRequestV1 {
            NanoCloudGraphsFencedRequestV1 {
                fence: self.fence.clone(),
            }
        }

        fn read(&self) -> NanoCloudGraphsReadRequestV1 {
            NanoCloudGraphsReadRequestV1 {
                fence: self.fence.clone(),
                draft_id: DRAFT.to_owned(),
            }
        }

        fn save(
            &self,
            expected_revision: Option<u64>,
            document: &str,
        ) -> NanoCloudGraphsSaveRequestV1 {
            NanoCloudGraphsSaveRequestV1 {
                fence: self.fence.clone(),
                draft_id: DRAFT.to_owned(),
                expected_revision,
                document: document.to_owned(),
            }
        }

        /// Cloud requests that reached the server through `FakeNano`.
        fn forwarded(&self) -> usize {
            self.server.state().forwarded.len()
        }
    }

    /// `NanoDesktopCloudGraphSaveDto` of a saved revision: no document.
    fn saved(revision: u64) -> Scripted {
        Scripted::Json(
            200,
            json!({ "kind": "saved", "snapshot": { "contractVersion": 1, "id": DRAFT, "revision": revision }, "code": null }),
        )
    }

    #[test]
    fn the_graphs_pair_is_implemented_once_its_gate_is_registered() {
        assert!(
            crate::cloud::families::IMPLEMENTED_FAMILIES.contains(&(
                NANO_CLOUD_GRAPHS_FAMILY_ID,
                NANO_CLOUD_GRAPHS_FAMILY_VERSION
            )),
            "the root change that declares this gate adds (\"graphs\", 1) to IMPLEMENTED_FAMILIES"
        );
    }

    #[tokio::test]
    async fn a_location_that_did_not_declare_the_family_refuses_every_command_without_a_request() {
        let t = located_with(json!([{ "id": "conversations", "version": 1 }]), false).await;
        let before = t.forwarded();
        let list = t.graphs.list(t.fenced()).await.expect_err("undeclared");
        let save = t
            .graphs
            .save(t.save(None, "{}"))
            .await
            .expect_err("undeclared");
        assert_eq!(
            (list.code, save.code),
            (
                NanoCloudErrorCodeV1::FeatureUnavailable,
                NanoCloudErrorCodeV1::FeatureUnavailable
            )
        );
        assert_eq!((t.forwarded(), t.fake.state().family_calls()), (before, 0));
    }

    #[tokio::test]
    async fn safe_mode_a_stale_fence_and_a_signed_out_account_make_no_request() {
        let safe = located_with(declared(), true).await;
        let before = safe.forwarded();
        let list = safe
            .graphs
            .list(safe.fenced())
            .await
            .expect_err("safe mode");
        let save = safe
            .graphs
            .save(safe.save(None, "{}"))
            .await
            .expect_err("safe mode");
        assert_eq!(
            (list.code, save.code),
            (
                NanoCloudErrorCodeV1::SafeMode,
                NanoCloudErrorCodeV1::SafeMode
            )
        );
        assert_eq!(safe.forwarded(), before, "no request in safe mode");

        let t = located_with(declared(), false).await;
        let before = t.forwarded();
        let generation = t.fence.account_generation.expect("generation");
        for fence in [
            NanoCloudHostFenceV1 {
                location: t.fence.location.clone(),
                account_generation: Some(generation + 1),
                custody_stamp: t.fence.custody_stamp.clone(),
            },
            NanoCloudHostFenceV1 {
                location: format!("{}.other", t.fence.location),
                account_generation: Some(generation),
                custody_stamp: t.fence.custody_stamp.clone(),
            },
            NanoCloudHostFenceV1 {
                location: t.fence.location.clone(),
                account_generation: None,
                custody_stamp: t.fence.custody_stamp.clone(),
            },
            NanoCloudHostFenceV1 {
                location: t.fence.location.clone(),
                account_generation: Some(generation),
                custody_stamp: None,
            },
            NanoCloudHostFenceV1 {
                location: t.fence.location.clone(),
                account_generation: Some(generation),
                custody_stamp: Some("AAAAAAAAAAAAAAAAAAAAAA".to_owned()),
            },
        ] {
            let refused = t
                .graphs
                .list(NanoCloudGraphsFencedRequestV1 { fence })
                .await
                .expect_err("stale");
            assert_eq!(refused.code, NanoCloudErrorCodeV1::StaleFence);
        }
        t.account.sign_out(false).await.expect("signed out");
        let list = t.graphs.list(t.fenced()).await.expect_err("signed out");
        // An effect refused before any request is certain: an error, never `unconfirmed`.
        let save = t
            .graphs
            .save(t.save(None, "{}"))
            .await
            .expect_err("signed out");
        assert_eq!(
            (list.code, save.code),
            (
                NanoCloudErrorCodeV1::StaleFence,
                NanoCloudErrorCodeV1::StaleFence
            )
        );
        assert_eq!(
            (t.forwarded(), t.fake.state().family_calls()),
            (before, 0),
            "no request"
        );
    }

    #[tokio::test]
    async fn every_request_names_the_admitted_profile_and_sends_exactly_its_body() {
        let t = located_with(declared(), false).await;
        let document = "{\"format\":\"piui-system\",\"version\":5,\"name\":\"Ж \\\"q\\\" \u{1F600}\",\"agents\":[],\"connections\":[]}";
        t.script("save", saved(1));
        let answer = t.graphs.save(t.save(None, document)).await.expect("saved");
        let NanoCloudGraphsSaveOutcomeV1::Saved { snapshot } = answer.outcome else {
            panic!("not saved");
        };
        // The acknowledgement carries no document: the host completes it with its own request.
        assert_eq!(
            (
                snapshot.id.as_str(),
                snapshot.revision,
                snapshot.document.as_str()
            ),
            (DRAFT, 1, document)
        );
        let call = t.fake.state().calls_to("save").pop().expect("one save");
        assert_eq!(call.route, format!("graphs/{DRAFT}"));
        assert_eq!(
            (
                call.profile.as_str(),
                call.accept.as_str(),
                call.content_type.as_str()
            ),
            ("prf_1", "application/json", "application/json")
        );
        let sent = serde_json::to_vec(&json!({
            "contractVersion": 1,
            "id": DRAFT,
            "expectedRevision": null,
            "document": document,
        }))
        .expect("json");
        assert_eq!(call.body, Bytes::from(sent));

        // A query is encoded by the gate, once per pair, with the admitted profile.
        // (A result exists only at a task revision >= 1, as the owner requires.)
        t.script(
            "result",
            Scripted::Json(
                200,
                json!({ "contractVersion": 1, "runId": DRAFT, "stepId": "a b/c", "taskRevision": 1,
                        "kind": "unavailable", "outputs": [], "text": null, "code": "native_result_unavailable" }),
            ),
        );
        let result = t
            .graphs
            .result(crate::graphs::NanoCloudGraphsResultRequestV1 {
                fence: t.fence.clone(),
                run_id: DRAFT.to_owned(),
                step_id: "a b/c".to_owned(),
                task_revision: 1,
            })
            .await
            .expect("result")
            .result
            .expect("a result");
        assert_eq!(result.code.as_deref(), Some("native_result_unavailable"));
        let call = t.fake.state().calls_to("result").pop().expect("one result");
        assert_eq!(
            (call.query.as_str(), call.body.len(), call.profile.as_str()),
            ("stepId=a+b%2Fc&taskRevision=1", 0, "prf_1")
        );

        // A refusal reaches the family with its status and code: a certain one is an error.
        t.script("save", Scripted::Json(403, error_body("scope_missing")));
        let refused = t
            .graphs
            .save(t.save(Some(1), document))
            .await
            .expect_err("refused");
        assert_eq!(refused.code, NanoCloudErrorCodeV1::ScopeMissing);
    }

    #[tokio::test]
    async fn a_lost_answer_is_unconfirmed_for_an_effect_and_offline_for_a_read() {
        let t = located_with(declared(), false).await;
        t.script("save", Scripted::Lost);
        t.script("list", Scripted::Lost);
        let save = t
            .graphs
            .save(t.save(None, "{}"))
            .await
            .expect("an effect's answer");
        assert_eq!(save.outcome, NanoCloudGraphsSaveOutcomeV1::Unconfirmed);
        let list = t.graphs.list(t.fenced()).await.expect_err("no answer");
        assert_eq!(list.code, NanoCloudErrorCodeV1::Offline);
        let state = t.fake.state();
        assert_eq!(
            (state.calls_to("save").len(), state.calls_to("list").len()),
            (1, 1),
            "nothing repeated"
        );
    }

    #[tokio::test]
    async fn a_sign_out_while_requests_are_in_flight_answers_a_read_stale_and_an_effect_unconfirmed()
     {
        let t = located_with(declared(), false).await;
        let read = t.fake.state().hold("list");
        let effect = t.fake.state().hold("save");
        t.script("list", Scripted::Json(200, json!([])));
        t.script("save", saved(1));
        let end = async {
            read.arrived.notified().await;
            effect.arrived.notified().await;
            t.account.sign_out(false).await.expect("signed out");
            read.release.notify_one();
            effect.release.notify_one();
        };
        let (list, save, ()) = tokio::join!(
            t.graphs.list(t.fenced()),
            t.graphs.save(t.save(None, "{}")),
            end
        );
        assert_eq!(
            list.map(drop).map_err(|error| error.code),
            Err(NanoCloudErrorCodeV1::StaleFence)
        );
        assert_eq!(
            save.expect("an effect's answer").outcome,
            NanoCloudGraphsSaveOutcomeV1::Unconfirmed
        );
        let state = t.fake.state();
        assert_eq!(
            (state.calls_to("list").len(), state.calls_to("save").len()),
            (1, 1)
        );
    }

    #[tokio::test]
    async fn a_changed_family_declaration_is_another_location_for_a_request_in_flight() {
        let t = located_with(declared(), false).await;
        let held = t.fake.state().hold("list");
        t.script("list", Scripted::Json(200, json!([])));
        let change = async {
            held.arrived.notified().await;
            // The server stops declaring the family and the host reads its context again.
            t.fake.state().context["families"] = json!([{ "id": "conversations", "version": 1 }]);
            let ctx = t
                .cloud
                .context()
                .await
                .expect("context")
                .context
                .expect("still a cloud location");
            held.release.notify_one();
            ctx.custody_stamp
        };
        let (list, next_stamp) = tokio::join!(t.graphs.list(t.fenced()), change);
        assert_eq!(
            list.map(drop).map_err(|error| error.code),
            Err(NanoCloudErrorCodeV1::StaleFence)
        );
        // The old fence is refused stale before any request; the freshly read
        // fence without the pair is refused feature-unavailable before any request.
        let before = t.forwarded();
        let stale = t.graphs.list(t.fenced()).await.expect_err("stale");
        assert_eq!(stale.code, NanoCloudErrorCodeV1::StaleFence);
        let fresh = NanoCloudHostFenceV1 {
            custody_stamp: next_stamp,
            ..t.fence.clone()
        };
        let refused = t
            .graphs
            .list(NanoCloudGraphsFencedRequestV1 { fence: fresh })
            .await
            .expect_err("undeclared");
        assert_eq!(refused.code, NanoCloudErrorCodeV1::FeatureUnavailable);
        assert_eq!(t.forwarded(), before);
    }

    #[tokio::test]
    async fn a_changed_profile_ends_the_location_and_nothing_more_is_sent_under_it() {
        let t = located_with(declared(), false).await;
        t.fake.state().context["profileId"] = json!("prf_2");
        let refused = t
            .graphs
            .list(t.fenced())
            .await
            .expect_err("profile changed");
        assert_eq!(refused.code, NanoCloudErrorCodeV1::StaleFence);
        let calls = t.fake.state().calls_to("list");
        assert_eq!(
            calls
                .iter()
                .map(|call| call.profile.as_str())
                .collect::<Vec<_>>(),
            ["prf_1"]
        );
        let before = t.forwarded();
        let ended = t.graphs.save(t.save(None, "{}")).await.expect_err("ended");
        assert_eq!(ended.code, NanoCloudErrorCodeV1::StaleFence);
        assert_eq!(t.forwarded(), before, "the ended location sends nothing");
    }

    #[tokio::test]
    async fn a_stored_document_beyond_the_account_cap_reads_back_byte_for_byte_with_its_revision() {
        let t = located_with(declared(), false).await;
        // Cyrillic, an escaped quote, a backslash and an astral character: 3.2 MB of stored text.
        let name = "Ж\\\"\u{1F600}".repeat(400_000);
        let document = format!(
            "{{\"format\":\"piui-system\",\"version\":5,\"name\":\"{name}\",\"agents\":[],\"connections\":[]}}"
        );
        assert!(document.len() > MAX_API_BODY);
        t.script(
            "read",
            Scripted::Document(Some("3"), Bytes::from(document.clone())),
        );
        let draft = t
            .graphs
            .read(t.read())
            .await
            .expect("read")
            .draft
            .expect("a draft");
        assert_eq!((draft.id.as_str(), draft.revision), (DRAFT, 3));
        assert!(draft.document == document, "the stored text, byte for byte");
        let call = t.fake.state().calls_to("read").pop().expect("one read");
        assert_eq!((call.profile.as_str(), call.body.len()), ("prf_1", 0));
    }

    #[tokio::test]
    async fn the_document_bound_is_the_owner_request_limit_to_the_byte() {
        let t = located_with(declared(), false).await;
        let limit = NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT;
        t.script(
            "read",
            Scripted::Document(Some("1"), Bytes::from(vec![b'a'; limit])),
        );
        let at_limit = t
            .graphs
            .read(t.read())
            .await
            .expect("at the limit")
            .draft
            .expect("a draft");
        assert_eq!(at_limit.document.len(), limit);
        for (body, header) in [
            // One byte beyond the owner's limit.
            (vec![b'a'; limit + 1], Some("1")),
            // Not UTF-8: refused, never repaired.
            (b"{\"name\":\"\xff\"}".to_vec(), Some("1")),
            // No revision, and one that is not canonical.
            (b"{}".to_vec(), None),
            (b"{}".to_vec(), Some("01")),
        ] {
            t.script("read", Scripted::Document(header, Bytes::from(body)));
            let refused = t
                .graphs
                .read(t.read())
                .await
                .expect_err("outside the contract");
            assert_eq!(
                refused.code,
                NanoCloudErrorCodeV1::UnsupportedServer,
                "{header:?}"
            );
        }
        // A JSON answer keeps the account cap.
        let name = "a".repeat(MAX_API_BODY);
        let list = format!("[{{\"id\":\"{DRAFT}\",\"name\":\"{name}\",\"revision\":1}}]");
        t.script(
            "list",
            Scripted::Raw(200, "application/json", Bytes::from(list)),
        );
        let refused = t.graphs.list(t.fenced()).await.expect_err("beyond the cap");
        assert_eq!(refused.code, NanoCloudErrorCodeV1::UnsupportedServer);
    }

    #[tokio::test]
    async fn a_save_at_the_owner_request_limit_is_sent_whole_and_one_byte_more_is_never_sent() {
        let t = located_with(declared(), false).await;
        let limit = NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT;
        let envelope = serde_json::to_vec(&json!({
            "contractVersion": 1,
            "id": DRAFT,
            "expectedRevision": 1,
            "document": "",
        }))
        .expect("json")
        .len();
        let at_limit = "a".repeat(limit - envelope);
        t.script(
            "save",
            Scripted::Json(
                200,
                json!({ "kind": "conflict", "snapshot": null, "code": null }),
            ),
        );
        let answer = t
            .graphs
            .save(t.save(Some(1), &at_limit))
            .await
            .expect("sent");
        assert_eq!(answer.outcome, NanoCloudGraphsSaveOutcomeV1::Conflict);
        let sizes: Vec<usize> = t
            .fake
            .state()
            .calls_to("save")
            .iter()
            .map(|call| call.body.len())
            .collect();
        assert_eq!(sizes, [limit], "exactly the owner's limit on the wire");
        let before = t.forwarded();
        let refused = t
            .graphs
            .save(t.save(Some(1), &format!("{at_limit}a")))
            .await
            .expect_err("beyond the limit");
        assert_eq!(refused.code, NanoCloudErrorCodeV1::Invalid);
        assert_eq!(t.forwarded(), before, "never sent");
    }

    mod fake {
        //! A synthetic graphs facade for the gate tests (tests only): the context
        //! read and every route of `NANO_CLOUD_GRAPHS_ROUTES_V1` under
        //! `/api/desktop/v1/workspaces/{workspaceId}/cloud/` on a loopback port.
        //! `FakeNano` forwards every `/cloud/` request here (`FakeState::forward`),
        //! so the account boundary, the token refresh and the profile header are the
        //! host's own code. Answers are scripted per route; a route without a script
        //! answers `404 not_found`. Every route but the context read compares
        //! `X-Nano-Cloud-Profile` with `context.profileId` before anything else, as
        //! the facade's owner resolver does. No real Nano server serves these routes.

        use std::collections::{HashMap, VecDeque};
        use std::net::{Ipv4Addr, SocketAddr};
        use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

        use bytes::Bytes;
        use http::{Method, Request, Response, StatusCode};
        use http_body_util::{BodyExt as _, Full};
        use hyper::body::Incoming;
        use hyper::server::conn::http1;
        use hyper::service::service_fn;
        use hyper_util::rt::TokioIo;
        use serde_json::{Value, json};
        use tokio::net::TcpListener;
        use tokio::sync::oneshot;

        use crate::graphs::NANO_CLOUD_GRAPHS_REVISION_HEADER;
        use crate::testing::CloudHold;

        /// One request the graphs facade received.
        #[derive(Debug, Clone)]
        pub(crate) struct GraphCall {
            /// The route key, which names the method too ([`key`]).
            pub(crate) key: &'static str,
            /// The path under `/cloud/`.
            pub(crate) route: String,
            pub(crate) query: String,
            /// `X-Nano-Cloud-Profile` (empty when missing).
            pub(crate) profile: String,
            pub(crate) accept: String,
            pub(crate) content_type: String,
            pub(crate) body: Bytes,
        }

        /// How the facade answers one request of a route.
        pub(crate) enum Scripted {
            Json(u16, Value),
            /// `200` with a stored document as its body, the way
            /// `NanoDesktopCloudGraphsController.StoredDocument` answers, and the
            /// revision header when given.
            Document(Option<&'static str>, Bytes),
            /// Any status, content type and body.
            Raw(u16, &'static str, Bytes),
            /// The request is read, then the connection closes without an answer
            /// (a lost answer: the facade may have acted).
            Lost,
        }

        pub(crate) struct GraphFakeState {
            /// The context answer; `workspaceId` becomes the requested workspace and
            /// `profileId` is the server's current profile of the account.
            pub(crate) context: Value,
            pub(crate) scripts: HashMap<&'static str, VecDeque<Scripted>>,
            pub(crate) calls: Vec<GraphCall>,
            /// One hold per route key, taken by the next request of that route once
            /// the facade accepted it under the current profile.
            pub(crate) holds: HashMap<&'static str, CloudHold>,
        }

        impl GraphFakeState {
            /// Holds the next request of the route `key` after the facade accepted
            /// it (`arrived`) until the test releases it (`release`); it is then
            /// answered as scripted.
            pub(crate) fn hold(&mut self, key: &'static str) -> CloudHold {
                let hold = CloudHold::new();
                self.holds.insert(key, hold.clone());
                hold
            }

            /// Queues `answer` for the next request of the route `key`.
            pub(crate) fn script(&mut self, key: &'static str, answer: Scripted) {
                self.scripts.entry(key).or_default().push_back(answer);
            }

            /// The requests of the route `key`, in order.
            pub(crate) fn calls_to(&self, key: &str) -> Vec<GraphCall> {
                self.calls
                    .iter()
                    .filter(|call| call.key == key)
                    .cloned()
                    .collect()
            }

            /// Requests of the graphs routes (every route but the context read).
            pub(crate) fn family_calls(&self) -> usize {
                self.calls
                    .iter()
                    .filter(|call| call.key != "context")
                    .count()
            }
        }

        pub(crate) struct GraphFake {
            pub(crate) origin: String,
            state: Arc<Mutex<GraphFakeState>>,
            _shutdown: oneshot::Sender<()>,
        }

        impl GraphFake {
            pub(crate) async fn start(context: Value) -> Self {
                let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
                    .await
                    .expect("bind graphs fake");
                let port = listener.local_addr().expect("addr").port();
                let state = Arc::new(Mutex::new(GraphFakeState {
                    context,
                    scripts: HashMap::new(),
                    calls: Vec::new(),
                    holds: HashMap::new(),
                }));
                let (tx, mut rx) = oneshot::channel::<()>();
                let served = state.clone();
                tokio::spawn(async move {
                    loop {
                        tokio::select! {
                            _ = &mut rx => break,
                            accepted = listener.accept() => {
                                let Ok((stream, _)) = accepted else { continue };
                                let state = served.clone();
                                tokio::spawn(async move {
                                    let service = service_fn(move |request| {
                                        let state = state.clone();
                                        async move { serve(&state, request).await }
                                    });
                                    let _ = http1::Builder::new()
                                        .serve_connection(TokioIo::new(stream), service)
                                        .await;
                                });
                            }
                        }
                    }
                });
                Self {
                    origin: format!("http://127.0.0.1:{port}"),
                    state,
                    _shutdown: tx,
                }
            }

            pub(crate) fn state(&self) -> MutexGuard<'_, GraphFakeState> {
                lock(&self.state)
            }
        }

        fn lock(state: &Mutex<GraphFakeState>) -> MutexGuard<'_, GraphFakeState> {
            state.lock().unwrap_or_else(PoisonError::into_inner)
        }

        /// The route key of a path under `/cloud/` (`NANO_CLOUD_GRAPHS_ROUTES_V1`).
        pub(crate) fn key(method: &Method, route: &str) -> &'static str {
            let segments: Vec<&str> = route.split('/').collect();
            match (method, segments.as_slice()) {
                (&Method::GET, ["context"]) => "context",
                (&Method::GET, ["graph-capabilities"]) => "capabilities",
                (&Method::GET, ["graphs"]) => "list",
                (&Method::GET, ["graphs", _]) => "read",
                (&Method::PUT, ["graphs", _]) => "save",
                (&Method::DELETE, ["graphs", _]) => "delete",
                (&Method::POST, ["graphs", _, "preflight"]) => "preflight",
                (&Method::GET, ["graphs", _, "runs"]) => "runs",
                (&Method::POST, ["graph-runs"]) => "start",
                (&Method::GET, ["graph-runs", _]) => "run",
                (&Method::POST, ["graph-runs", _, "commands"]) => "command",
                (&Method::GET, ["graph-runs", _, "tasks", "result"]) => "result",
                _ => "other",
            }
        }

        fn full(
            status: u16,
            content_type: Option<&'static str>,
            body: Bytes,
        ) -> Response<Full<Bytes>> {
            let mut response = Response::new(Full::new(body));
            *response.status_mut() = StatusCode::from_u16(status).expect("status");
            if let Some(content_type) = content_type {
                response.headers_mut().insert(
                    http::header::CONTENT_TYPE,
                    http::HeaderValue::from_static(content_type),
                );
            }
            response
        }

        fn json_response(status: u16, value: &Value) -> Response<Full<Bytes>> {
            full(
                status,
                Some("application/json"),
                Bytes::from(serde_json::to_vec(value).expect("json")),
            )
        }

        /// The desktop error envelope.
        pub(crate) fn error_body(code: &str) -> Value {
            json!({ "error": { "code": code, "message": "synthetic", "retryable": false } })
        }

        async fn serve(
            state: &Mutex<GraphFakeState>,
            request: Request<Incoming>,
        ) -> Result<Response<Full<Bytes>>, std::io::Error> {
            let method = request.method().clone();
            let path = request.uri().path().to_owned();
            let query = request.uri().query().unwrap_or_default().to_owned();
            let header = |name: &str| {
                request
                    .headers()
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default()
                    .to_owned()
            };
            let profile = header("x-nano-cloud-profile");
            let accept = header("accept");
            let content_type = header("content-type");
            let authorization = header("authorization");
            let body = request
                .into_body()
                .collect()
                .await
                .map(|collected| collected.to_bytes())
                .unwrap_or_default();
            let route = path
                .split_once("/cloud/")
                .map(|(_, route)| route.to_owned())
                .unwrap_or_default();
            let key = key(&method, &route);
            let hold = {
                let mut s = lock(state);
                s.calls.push(GraphCall {
                    key,
                    route,
                    query,
                    profile: profile.clone(),
                    accept,
                    content_type,
                    body,
                });
                if !authorization.starts_with("Bearer ") {
                    return Ok(json_response(401, &error_body("unauthorized")));
                }
                if key == "context" {
                    let workspace = path.split('/').nth(5).unwrap_or_default().to_owned();
                    let mut context = s.context.clone();
                    context["workspaceId"] = Value::from(workspace);
                    return Ok(json_response(200, &context));
                }
                // The owner is resolved and compared with the profile the host names
                // before anything is read or changed.
                let current = s.context["profileId"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
                if !crate::cloud::is_profile_id(&profile) {
                    return Ok(json_response(400, &error_body("invalid_request")));
                }
                if profile != current {
                    return Ok(json_response(409, &error_body("profile_changed")));
                }
                s.holds.remove(key)
            };
            // Accepted under the current profile; a held request is answered only
            // once the test releases it, whatever changed meanwhile.
            if let Some(hold) = hold {
                hold.arrived.notify_one();
                hold.release.notified().await;
            }
            let scripted = lock(state)
                .scripts
                .get_mut(key)
                .and_then(VecDeque::pop_front);
            match scripted {
                Some(Scripted::Json(status, value)) => Ok(json_response(status, &value)),
                Some(Scripted::Document(revision, text)) => {
                    let mut response = full(200, Some("application/json; charset=utf-8"), text);
                    if let Some(revision) = revision {
                        response.headers_mut().insert(
                            NANO_CLOUD_GRAPHS_REVISION_HEADER,
                            http::HeaderValue::from_static(revision),
                        );
                    }
                    Ok(response)
                }
                Some(Scripted::Raw(status, content_type, body)) => {
                    Ok(full(status, Some(content_type), body))
                }
                Some(Scripted::Lost) => Err(std::io::Error::other("synthetic lost answer")),
                None => Ok(json_response(404, &error_body("not_found"))),
            }
        }
    }

    mod dotnet {
        //! The live boundary of the graphs family: the real `.NET` facade
        //! (`NanoDesktopCloudGraphsController` over the shared draft owner and its
        //! validator, behind the device scheme and filter, on Kestrel with its
        //! default request limit) read by the real account, cloud location and
        //! graphs pair of this crate.
        //!
        //! `NanoDesktopCloudLoopbackHost` serves the family once
        //! `NanoDesktopCloudLoopbackGraphs` is wired in and `cloud/context` declares
        //! it (the server's O4 change). FakeNano only signs in here, as in
        //! `cloud/tests/dotnet.rs`, passes every cloud request on to the `.NET` host
        //! and passes the revision header of a document answer back (`testing.rs`).
        //!
        //! Ignored: it needs that host running, named by `PIUI_NANO_DOTNET_LOOPBACK`
        //! (the handoff file, holding the host's origin and no secret). The host
        //! issues one device token, so one loopback test runs per host. The token
        //! comes over loopback and is kept in memory only; the two probes sent
        //! around the gate (the owner's list as it stands, a save that declares one
        //! byte beyond the limit) carry it to 127.0.0.1 alone and never print it.
        //! Synthetic evidence only.

        use std::time::Duration;

        use http::Method;
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

        use super::*;
        use crate::graphs::NanoCloudGraphDraftSnapshotV1;
        use crate::testing::test_client;
        use crate::wire::tests::server_fixture;

        /// The variable naming the handoff file of the `.NET` loopback host.
        const HANDOFF: &str = "PIUI_NANO_DOTNET_LOOPBACK";

        /// The `.NET` loopback host and its control routes (`/__loopback/*`).
        struct DotnetHost {
            origin: String,
            http: reqwest::Client,
        }

        impl DotnetHost {
            fn from_handoff() -> Self {
                let path =
                    std::env::var(HANDOFF).unwrap_or_else(|_| panic!("{HANDOFF} names no file"));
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

        /// A valid piui-system v5 document named `name` (written into the text as is).
        fn document(name: &str) -> String {
            format!(
                "{{\"format\":\"piui-system\",\"version\":5,\"name\":\"{name}\",\"agents\":[],\"connections\":[]}}"
            )
        }

        /// The length of the save body `wire::save_body` writes for `document` over `expected`.
        fn save_body_len(expected: u64, document: &str) -> usize {
            serde_json::to_vec(&json!({
                "contractVersion": 1,
                "id": DRAFT,
                "expectedRevision": expected,
                "document": document,
            }))
            .expect("json")
            .len()
        }

        fn fenced(fence: &NanoCloudHostFenceV1) -> NanoCloudGraphsFencedRequestV1 {
            NanoCloudGraphsFencedRequestV1 {
                fence: fence.clone(),
            }
        }

        fn read(fence: &NanoCloudHostFenceV1) -> NanoCloudGraphsReadRequestV1 {
            NanoCloudGraphsReadRequestV1 {
                fence: fence.clone(),
                draft_id: DRAFT.to_owned(),
            }
        }

        fn save(
            fence: &NanoCloudHostFenceV1,
            expected_revision: Option<u64>,
            document: &str,
        ) -> NanoCloudGraphsSaveRequestV1 {
            NanoCloudGraphsSaveRequestV1 {
                fence: fence.clone(),
                draft_id: DRAFT.to_owned(),
                expected_revision,
                document: document.to_owned(),
            }
        }

        /// The snapshot of an acknowledged save.
        async fn stored(
            graphs: &NanoCloudGraphs<NanoCloud>,
            request: NanoCloudGraphsSaveRequestV1,
        ) -> NanoCloudGraphDraftSnapshotV1 {
            match graphs
                .save(request)
                .await
                .expect("the save is answered")
                .outcome
            {
                NanoCloudGraphsSaveOutcomeV1::Saved { snapshot } => snapshot,
                other => panic!("not saved: {other:?}"),
            }
        }

        /// The stored draft, read back.
        async fn read_back(
            graphs: &NanoCloudGraphs<NanoCloud>,
            fence: &NanoCloudHostFenceV1,
        ) -> NanoCloudGraphDraftSnapshotV1 {
            graphs
                .read(read(fence))
                .await
                .expect("read")
                .draft
                .expect("a stored draft")
        }

        /// A whole HTTP/1.1 answer: its head, then the body its `Content-Length` or
        /// chunked framing ends.
        fn complete(answer: &[u8]) -> bool {
            let text = String::from_utf8_lossy(answer);
            let Some((head, body)) = text.split_once("\r\n\r\n") else {
                return false;
            };
            let head = head.to_ascii_lowercase();
            if let Some(length) = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
            {
                return length
                    .trim()
                    .parse::<usize>()
                    .is_ok_and(|length| body.len() >= length);
            }
            head.contains("transfer-encoding: chunked") && body.ends_with("0\r\n\r\n")
        }

        /// The status and body of a save sent around the gate that declares
        /// `length` body bytes and sends none of them: Kestrel refuses a declared
        /// length beyond its limit at the first read of the body, so the answer
        /// needs no body to arrive.
        async fn declared_save(
            origin: &str,
            path: &str,
            token: &str,
            client: &str,
            length: usize,
        ) -> (u16, String) {
            let authority = origin.strip_prefix("http://").expect("a loopback origin");
            let mut socket = tokio::net::TcpStream::connect(authority)
                .await
                .expect("connect");
            let head = format!(
                "PUT {path} HTTP/1.1\r\nHost: {authority}\r\nAuthorization: Bearer {token}\r\n\
                 Accept: application/json\r\nContent-Type: application/json\r\nX-Nano-Client: {client}\r\n\
                 X-Nano-Cloud-Profile: prf_1\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
            );
            socket
                .write_all(head.as_bytes())
                .await
                .expect("the request head is sent");
            let mut answer = Vec::new();
            let reading = async {
                let mut buffer = [0_u8; 8192];
                loop {
                    // A reset after the answer ends the read like a close.
                    let read = socket.read(&mut buffer).await.unwrap_or(0);
                    if read == 0 {
                        break;
                    }
                    answer.extend_from_slice(&buffer[..read]);
                    if complete(&answer) {
                        break;
                    }
                }
            };
            tokio::time::timeout(Duration::from_secs(30), reading)
                .await
                .expect("the host answers the head");
            let answer = String::from_utf8_lossy(&answer).into_owned();
            let status = answer
                .split(' ')
                .nth(1)
                .and_then(|code| code.parse().ok())
                .expect("a status line");
            let body = answer
                .split_once("\r\n\r\n")
                .map(|(_, body)| body.to_owned())
                .unwrap_or_default();
            (status, body)
        }

        #[tokio::test]
        #[ignore = "needs the .NET loopback host named by PIUI_NANO_DOTNET_LOOPBACK"]
        async fn the_real_facade_keeps_every_document_to_the_byte_up_to_the_owner_request_limit_and_no_further()
         {
            let host = DotnetHost::from_handoff();
            let device = host.control(Method::POST, "device").await;
            let workspace = field(&device, "workspaceId");
            let token = field(&device, "accessToken");

            let server = FakeNano::start().await;
            {
                let mut state = server.state();
                // The meta document offers the facade; its context comes from the `.NET` host.
                state.cloud = Some(FakeCloud::new(json!({})));
                state.access_override = Some(token.clone());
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
            let context = cloud
                .context()
                .await
                .expect("context")
                .context
                .expect("a cloud location");
            assert_eq!(
                (
                    context.location.workspace_id.as_str(),
                    context.location.profile_id.as_str()
                ),
                (workspace.as_str(), "prf_1")
            );
            let fence = NanoCloudHostFenceV1 {
                location: context.location.key(),
                account_generation: Some(context.account_generation),
                custody_stamp: context.custody_stamp,
            };
            let graphs = NanoCloudGraphs::new(cloud.clone());
            let forwarded = || server.state().forwarded.len();
            // The client header the host sends, for the two probes around the gate.
            let client = server
                .state()
                .clients
                .iter()
                .rev()
                .find(|c| !c.is_empty())
                .cloned()
                .expect("a client header");

            // Nothing is stored yet; the family is admitted only if the context declares it.
            let listed = graphs
                .list(fenced(&fence))
                .await
                .expect("cloud/context declares graphs v1 (context-graphs-family.patch)");
            assert!(listed.drafts.is_empty());

            // The first save: revision 1, acknowledged without echoing the document.
            let first = document("Исследование");
            let saved = stored(&graphs, save(&fence, None, &first)).await;
            assert_eq!((saved.id.as_str(), saved.revision), (DRAFT, 1));
            let back = read_back(&graphs, &fence).await;
            assert!(
                back.revision == 1 && back.document == first,
                "the stored text with its revision header"
            );

            // Beyond the account cap: Cyrillic, an escaped quote and an astral character, 3.2 MB of stored text.
            let large = document(&"Ж\\\"\u{1F600}".repeat(400_000));
            assert!(large.len() > MAX_API_BODY);
            assert_eq!(
                stored(&graphs, save(&fence, Some(1), &large))
                    .await
                    .revision,
                2
            );
            let back = read_back(&graphs, &fence).await;
            assert_eq!(back.revision, 2);
            assert!(back.document == large, "the stored text, byte for byte");

            // HANDOFF §5, a reproduction and no fix: the owner's list of that valid draft is one answer beyond the
            // account cap, so the host cannot list what it can read.
            let probe = host
                .http
                .get(format!(
                    "{}/api/desktop/v1/workspaces/{workspace}/cloud/graphs",
                    host.origin
                ))
                .bearer_auth(&token)
                .header("accept", "application/json")
                .header("x-nano-cloud-profile", "prf_1")
                .header("x-nano-client", client.as_str())
                .send()
                .await
                .expect("the owner's list answers");
            assert_eq!(probe.status().as_u16(), 200);
            let list = probe.bytes().await.expect("the list body");
            let drafts: Value = serde_json::from_slice(&list).expect("a valid list");
            assert_eq!(drafts.as_array().map(Vec::len), Some(1));
            assert!(list.len() > MAX_API_BODY, "{} bytes", list.len());
            let unlisted = graphs
                .list(fenced(&fence))
                .await
                .expect_err("beyond the account cap");
            assert_eq!(unlisted.code, NanoCloudErrorCodeV1::UnsupportedServer);

            // Exactly the owner's request limit: sent whole, stored, read back.
            let limit = NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT;
            let base = save_body_len(2, &document(""));
            let widest = document(&"a".repeat(limit - base));
            assert_eq!(save_body_len(2, &widest), limit);
            assert_eq!(
                stored(&graphs, save(&fence, Some(2), &widest))
                    .await
                    .revision,
                3
            );
            let back = read_back(&graphs, &fence).await;
            assert!(
                back.revision == 3 && back.document == widest,
                "the widest stored document, byte for byte"
            );

            // One byte more: refused before admission, never sent.
            let beyond = document(&"a".repeat(limit - base + 1));
            assert_eq!(save_body_len(3, &beyond), limit + 1);
            let before = forwarded();
            let refused = graphs
                .save(save(&fence, Some(3), &beyond))
                .await
                .expect_err("beyond the owner's limit");
            assert_eq!(refused.code, NanoCloudErrorCodeV1::Invalid);
            assert_eq!(forwarded(), before, "never sent");

            // A client that sends it anyway: the real Kestrel and the family's filter answer the typed refusal, and
            // nothing changes.
            let path = format!("/api/desktop/v1/workspaces/{workspace}/cloud/graphs/{DRAFT}");
            let (status, body) =
                declared_save(&host.origin, &path, &token, &client, limit + 1).await;
            assert_eq!(status, 413, "{body}");
            assert!(body.contains("\"code\":\"payload_too_large\""), "{body}");
            assert_eq!(read_back(&graphs, &fence).await.revision, 3);

            // The host deletes nothing: the draft stays, listed by the owner.
            let probe = host
                .http
                .get(format!(
                    "{}/api/desktop/v1/workspaces/{workspace}/cloud/graphs",
                    host.origin
                ))
                .bearer_auth(&token)
                .header("accept", "application/json")
                .header("x-nano-cloud-profile", "prf_1")
                .header("x-nano-client", client.as_str())
                .send()
                .await
                .expect("the owner's list answers");
            assert_eq!(probe.status().as_u16(), 200);

            // Nothing reached the runtime access, the native runtime or the kernel.
            let reached = host.control(Method::GET, "graphs").await;
            assert_eq!(reached["unreachable"], Value::from(0));
        }
    }
}
