//! The graphs family of the cloud location (`contracts/nano-cloud-graphs-v1.ts`,
//! ADR-060, D35): pipeline drafts and runs of the Nano server's existing
//! graph owner, for the same shared editor and run presentation the web uses
//! (`contracts/graph-drafts-v1.ts`, `contracts/graph-execution-v1.ts`).
//!
//! - This module schedules, compiles and admits nothing. Draft CAS, kernel
//!   admission (protocols 1 and 2, as the server chose them), runs, command
//!   receipts, metering and task results belong to the server's
//!   `IHermesGraphDraftService` and `HermesGraphExecutionService`; the host
//!   forwards one facade request per command and classifies the answer.
//! - It authorizes nothing either. Every command is admitted by the cloud
//!   location's own custody through [`GraphGate`] (implemented by
//!   `NanoCloud`), with the family pair ([`NANO_CLOUD_GRAPHS_FAMILY_ID`],
//!   [`NANO_CLOUD_GRAPHS_FAMILY_VERSION`]) the location's family registrar
//!   intersected with the server's declaration. It keeps no context, location
//!   or credential state of its own, opens no window and makes no request in
//!   safe mode, signed out or under a stale fence.
//! - A native client edits drafts, starts a saved revision and cancels a
//!   run. It neither deletes a draft nor sends any other run command
//!   (pause, resume, decisions, repeats, retries, reconciliation): those stay
//!   in the cloud window, which shows their cost and warnings.
//! - Reads are refused with typed codes; a missing draft, run or result is
//!   `None`. An effect answers its outcome only when the server established
//!   it; otherwise `unconfirmed`, keeping the request's identity with the
//!   WebView. Only exact certain refusals ([`wire`]'s `CERTAIN_REFUSALS`, the
//!   account boundary's own refusals) are errors of an effect. Nothing here
//!   repeats a request.
//! - A refusal that names another profile or a lost profile or workspace
//!   ends the location, as the conversations family's fenced requests do:
//!   every later command under its fence is refused without a request.
//! - Requests are decoded strictly and validated before admission (`invalid`,
//!   no request), their bodies against the owner's request limit
//!   ([`NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT`]). No token, header, URL or
//!   server text reaches an answer.

mod gate;
mod wire;

pub use gate::{GraphBody, GraphGate, GraphMethod, GraphReply, GraphRequest};
pub(crate) use wire::is_json;
pub use wire::{
    GraphContractV1, NANO_CLOUD_GRAPH_CREDIT_DIGITS, NanoCloudCreditsV1, NanoCloudGraphActionV1,
    NanoCloudGraphCapabilitiesV1, NanoCloudGraphDefaultProfileV1, NanoCloudGraphDraftSnapshotV1,
    NanoCloudGraphDraftSummaryV1, NanoCloudGraphFeaturesV1, NanoCloudGraphInputValueV1,
    NanoCloudGraphOutputV1, NanoCloudGraphPreflightKindV1, NanoCloudGraphPreflightV1,
    NanoCloudGraphProfileOfferV1, NanoCloudGraphRefusalSubjectV1, NanoCloudGraphRefusalV1,
    NanoCloudGraphResultKindV1, NanoCloudGraphRunUsageV1, NanoCloudGraphRunV1,
    NanoCloudGraphSaveRejectionV1, NanoCloudGraphTaskResultV1, NanoCloudGraphTaskV1,
    NanoCloudGraphUsageKindV1, NanoCloudGraphsCapabilitiesAnswerV1, NanoCloudGraphsCommandAnswerV1,
    NanoCloudGraphsCommandOutcomeV1, NanoCloudGraphsCommandRequestV1,
    NanoCloudGraphsFencedRequestV1, NanoCloudGraphsListAnswerV1, NanoCloudGraphsPreflightAnswerV1,
    NanoCloudGraphsPreflightRequestV1, NanoCloudGraphsProtocolV1, NanoCloudGraphsReadAnswerV1,
    NanoCloudGraphsReadRequestV1, NanoCloudGraphsResultAnswerV1, NanoCloudGraphsResultRequestV1,
    NanoCloudGraphsRunAnswerV1, NanoCloudGraphsRunRequestV1, NanoCloudGraphsRunsAnswerV1,
    NanoCloudGraphsRunsRequestV1, NanoCloudGraphsSaveAnswerV1, NanoCloudGraphsSaveOutcomeV1,
    NanoCloudGraphsSaveRequestV1, NanoCloudGraphsStartAnswerV1, NanoCloudGraphsStartOutcomeV1,
    NanoCloudGraphsStartRequestV1, is_graph_id, is_revision, is_task_revision,
};

use crate::cloud::{NanoCloudErrorCodeV1, NanoCloudErrorV1, NanoCloudHostFenceV1};

/// `NANO_CLOUD_GRAPHS_FAMILY.id`: the pair the family registrar implements.
pub const NANO_CLOUD_GRAPHS_FAMILY_ID: &str = "graphs";

/// `NANO_CLOUD_GRAPHS_FAMILY.version`.
pub const NANO_CLOUD_GRAPHS_FAMILY_VERSION: u64 = 1;

/// `NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT_V1`: the owner's existing request
/// limit (Kestrel's default `MaxRequestBodySize`; no graph route, proxy or
/// configuration narrows it; pinned by the server's
/// `NanoDesktopCloudGraphsProtocol.DocumentBodyLimit`). It bounds both bodies
/// that carry a draft document: a request the host sends (a larger one is
/// refused `invalid` before admission and never sent: the owner would refuse
/// it unread, with an answer that proves nothing) and the stored document it
/// reads, which is never larger than the request that stored it. It is not a
/// format cap: the format and its validators have none, and the editor edits
/// a larger document; only the owner cannot receive it.
pub const NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT: usize = 30_000_000;

/// `NANO_CLOUD_GRAPHS_REVISION_HEADER_V1`: the revision of a read document.
pub const NANO_CLOUD_GRAPHS_REVISION_HEADER: &str = "x-nano-graph-revision";

type Answer<T> = Result<T, NanoCloudErrorV1>;

const fn refused(code: NanoCloudErrorCodeV1) -> NanoCloudErrorV1 {
    NanoCloudErrorV1 { code }
}

/// What a read answered.
enum Read {
    /// One JSON document.
    Body(Vec<u8>),
    /// A stored document (`GraphBody::Document`) with its revision header.
    Document {
        revision: Option<String>,
        text: String,
    },
    /// The family's `404` code for "no such item of this owner".
    Missing,
}

/// What an effect answered.
enum Effect {
    Body(Vec<u8>),
    Unconfirmed,
}

/// The graphs client over a cloud location gate. Cheap to clone when the
/// gate is (`NanoCloud` is).
#[derive(Debug, Clone)]
pub struct NanoCloudGraphs<G> {
    gate: G,
}

impl<G: GraphGate> NanoCloudGraphs<G> {
    pub const fn new(gate: G) -> Self {
        Self { gate }
    }

    /// `nano_cloud_graphs_capabilities_v1` (`GET .../cloud/graph-capabilities`).
    ///
    /// # Errors
    /// The admission refusal (no request), `stale-fence` for a changed profile
    /// or an answer after its custody ended, or the server's refusal.
    pub async fn capabilities(
        &self,
        request: NanoCloudGraphsFencedRequestV1,
    ) -> Answer<NanoCloudGraphsCapabilitiesAnswerV1> {
        let body = self
            .body(&request.fence, GraphRequest::get(["graph-capabilities"]))
            .await?;
        Ok(NanoCloudGraphsCapabilitiesAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            capabilities: wire::capabilities(&body).map_err(|()| unsupported())?,
            fence: request.fence,
        })
    }

    /// `nano_cloud_graphs_list_v1` (`GET .../cloud/graphs`).
    ///
    /// # Errors
    /// As [`Self::capabilities`].
    pub async fn list(
        &self,
        request: NanoCloudGraphsFencedRequestV1,
    ) -> Answer<NanoCloudGraphsListAnswerV1> {
        let body = self
            .body(&request.fence, GraphRequest::get(["graphs"]))
            .await?;
        Ok(NanoCloudGraphsListAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            drafts: wire::drafts(&body).map_err(|()| unsupported())?,
            fence: request.fence,
        })
    }

    /// `nano_cloud_graphs_read_v1` (`GET .../cloud/graphs/{draftId}`);
    /// `draft: null` when the profile has no such draft.
    ///
    /// # Errors
    /// `invalid` for an id outside its rule, otherwise as [`Self::capabilities`].
    pub async fn read(
        &self,
        request: NanoCloudGraphsReadRequestV1,
    ) -> Answer<NanoCloudGraphsReadAnswerV1> {
        valid(is_graph_id(&request.draft_id))?;
        let draft = match self
            .read_or_missing(
                &request.fence,
                GraphRequest::get(["graphs", &request.draft_id]).document(),
                "graph_draft_not_found",
            )
            .await?
        {
            Read::Document { revision, text } => Some(
                wire::document_snapshot(revision.as_deref(), text, &request.draft_id)
                    .map_err(|()| unsupported())?,
            ),
            Read::Body(_) => return Err(unsupported()),
            Read::Missing => None,
        };
        Ok(NanoCloudGraphsReadAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            fence: request.fence,
            draft,
        })
    }

    /// `nano_cloud_graphs_save_v1` (`PUT .../cloud/graphs/{draftId}`), once.
    ///
    /// # Errors
    /// `invalid` for an id or revision outside its rule, the admission
    /// refusal (no request), or a certain refusal of the server.
    pub async fn save(
        &self,
        request: NanoCloudGraphsSaveRequestV1,
    ) -> Answer<NanoCloudGraphsSaveAnswerV1> {
        valid(is_graph_id(&request.draft_id) && request.expected_revision.is_none_or(is_revision))?;
        let call = GraphRequest::new(
            GraphMethod::Put,
            ["graphs", &request.draft_id],
            Some(wire::save_body(&request)),
        );
        let outcome = match self.effect(&request.fence, call).await? {
            Effect::Body(body) => {
                wire::saved(&body, &request).unwrap_or(NanoCloudGraphsSaveOutcomeV1::Unconfirmed)
            }
            Effect::Unconfirmed => NanoCloudGraphsSaveOutcomeV1::Unconfirmed,
        };
        Ok(NanoCloudGraphsSaveAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            fence: request.fence,
            outcome,
        })
    }

    /// `nano_cloud_graphs_preflight_v1` (`POST .../cloud/graphs/{draftId}/preflight`):
    /// the admission a start of this saved revision would apply. It starts
    /// nothing, so it is classified as a read.
    ///
    /// # Errors
    /// `invalid` for an id or revision outside its rule, otherwise as [`Self::capabilities`].
    pub async fn preflight(
        &self,
        request: NanoCloudGraphsPreflightRequestV1,
    ) -> Answer<NanoCloudGraphsPreflightAnswerV1> {
        valid(is_graph_id(&request.draft_id) && is_revision(request.draft_revision))?;
        let call = GraphRequest::new(
            GraphMethod::Post,
            ["graphs", &request.draft_id, "preflight"],
            Some(wire::preflight_body(&request)),
        );
        let body = self.body(&request.fence, call).await?;
        Ok(NanoCloudGraphsPreflightAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            preflight: wire::preflight(&body).map_err(|()| unsupported())?,
            fence: request.fence,
        })
    }

    /// `nano_cloud_graphs_runs_v1` (`GET .../cloud/graphs/{draftId}/runs`): the
    /// draft's top-level runs; sub-pipeline children are read by id.
    ///
    /// # Errors
    /// As [`Self::read`].
    pub async fn runs(
        &self,
        request: NanoCloudGraphsRunsRequestV1,
    ) -> Answer<NanoCloudGraphsRunsAnswerV1> {
        valid(is_graph_id(&request.draft_id))?;
        let body = self
            .body(
                &request.fence,
                GraphRequest::get(["graphs", &request.draft_id, "runs"]),
            )
            .await?;
        Ok(NanoCloudGraphsRunsAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            runs: wire::runs(&body, &request.draft_id).map_err(|()| unsupported())?,
            fence: request.fence,
        })
    }

    /// `nano_cloud_graphs_run_v1` (`GET .../cloud/graph-runs/{runId}`); `run:
    /// null` when the owner has no such run.
    ///
    /// # Errors
    /// As [`Self::read`].
    pub async fn run(
        &self,
        request: NanoCloudGraphsRunRequestV1,
    ) -> Answer<NanoCloudGraphsRunAnswerV1> {
        valid(is_graph_id(&request.run_id))?;
        let run = match self
            .read_or_missing(
                &request.fence,
                GraphRequest::get(["graph-runs", &request.run_id]),
                "graph_run_not_found",
            )
            .await?
        {
            Read::Body(body) => {
                Some(wire::run(&body, &request.run_id).map_err(|()| unsupported())?)
            }
            Read::Document { .. } => return Err(unsupported()),
            Read::Missing => None,
        };
        Ok(NanoCloudGraphsRunAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            fence: request.fence,
            run,
        })
    }

    /// `nano_cloud_graphs_start_v1` (`POST .../cloud/graph-runs`), once, with the
    /// WebView's run and command identity and `usePinnedData: false`.
    ///
    /// # Errors
    /// `invalid` for an id or revision outside its rule, otherwise as [`Self::save`].
    pub async fn start(
        &self,
        request: NanoCloudGraphsStartRequestV1,
    ) -> Answer<NanoCloudGraphsStartAnswerV1> {
        valid(
            is_graph_id(&request.run_id)
                && is_graph_id(&request.command_id)
                && is_graph_id(&request.draft_id)
                && is_revision(request.draft_revision),
        )?;
        let call = GraphRequest::new(
            GraphMethod::Post,
            ["graph-runs"],
            Some(wire::start_body(&request)),
        );
        let outcome = match self.effect(&request.fence, call).await? {
            Effect::Body(body) => {
                wire::started(&body, &request).unwrap_or(NanoCloudGraphsStartOutcomeV1::Unconfirmed)
            }
            Effect::Unconfirmed => NanoCloudGraphsStartOutcomeV1::Unconfirmed,
        };
        Ok(NanoCloudGraphsStartAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            fence: request.fence,
            outcome,
        })
    }

    /// `nano_cloud_graphs_command_v1` (`POST .../cloud/graph-runs/{runId}/commands`):
    /// one cancel of a run of this owner, once. The owner refuses a run of
    /// another workspace, profile or person (`not-found`).
    ///
    /// # Errors
    /// As [`Self::start`].
    pub async fn command(
        &self,
        request: NanoCloudGraphsCommandRequestV1,
    ) -> Answer<NanoCloudGraphsCommandAnswerV1> {
        valid(
            is_graph_id(&request.run_id)
                && is_graph_id(&request.command_id)
                && is_revision(request.expected_revision),
        )?;
        let call = GraphRequest::new(
            GraphMethod::Post,
            ["graph-runs", &request.run_id, "commands"],
            Some(wire::command_body(&request)),
        );
        let outcome = match self.effect(&request.fence, call).await? {
            Effect::Body(body) => wire::commanded(&body, &request.run_id)
                .unwrap_or(NanoCloudGraphsCommandOutcomeV1::Unconfirmed),
            Effect::Unconfirmed => NanoCloudGraphsCommandOutcomeV1::Unconfirmed,
        };
        Ok(NanoCloudGraphsCommandAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            fence: request.fence,
            outcome,
        })
    }

    /// `nano_cloud_graphs_result_v1` (`GET .../cloud/graph-runs/{runId}/tasks/result`):
    /// the result of exactly this task revision; `result: null` when the
    /// owner has no such run or step. Only a revision `>= 1` has a result:
    /// the owner refuses `taskRevision < 1` (web and facade alike) and a task
    /// the kernel has not revised yet (revision 0) cannot have succeeded, so
    /// revision 0 is `invalid` here and never sent.
    ///
    /// # Errors
    /// As [`Self::read`].
    pub async fn result(
        &self,
        request: NanoCloudGraphsResultRequestV1,
    ) -> Answer<NanoCloudGraphsResultAnswerV1> {
        valid(
            is_graph_id(&request.run_id)
                && !request.step_id.is_empty()
                && is_revision(request.task_revision),
        )?;
        let call = GraphRequest::get(["graph-runs", &request.run_id, "tasks", "result"])
            .with_query("stepId", request.step_id.clone())
            .with_query("taskRevision", request.task_revision.to_string());
        let result = match self
            .read_or_missing(&request.fence, call, "graph_result_not_found")
            .await?
        {
            Read::Body(body) => {
                Some(wire::task_result(&body, &request).map_err(|()| unsupported())?)
            }
            Read::Document { .. } => return Err(unsupported()),
            Read::Missing => None,
        };
        Ok(NanoCloudGraphsResultAnswerV1 {
            protocol: NanoCloudGraphsProtocolV1,
            fence: request.fence,
            result,
        })
    }

    /// A read whose every answer but a body is a refusal.
    async fn body(&self, fence: &NanoCloudHostFenceV1, request: GraphRequest) -> Answer<Vec<u8>> {
        match self.fetch(fence, request, None).await? {
            Read::Body(body) => Ok(body),
            Read::Document { .. } | Read::Missing => Err(unsupported()),
        }
    }

    async fn read_or_missing(
        &self,
        fence: &NanoCloudHostFenceV1,
        request: GraphRequest,
        missing: &'static str,
    ) -> Answer<Read> {
        self.fetch(fence, request, Some(missing)).await
    }

    /// One read: admitted by the location, one request, classified. An
    /// answer that arrives after the admission's custody ended is
    /// `stale-fence`, whatever it says. (Named apart from the public
    /// [`Self::read`] command.)
    async fn fetch(
        &self,
        fence: &NanoCloudHostFenceV1,
        request: GraphRequest,
        missing: Option<&'static str>,
    ) -> Answer<Read> {
        sendable(&request)?;
        let admission = self.gate.admit(fence).map_err(refused)?;
        let reply = self.gate.send(&admission, request).await;
        let read = match reply {
            Ok(GraphReply::Answered(body)) => Ok(Read::Body(body)),
            Ok(GraphReply::Document { revision, text }) => Ok(Read::Document { revision, text }),
            Ok(GraphReply::Unreadable) => Err(NanoCloudErrorCodeV1::UnsupportedServer),
            Ok(GraphReply::Refused { status, body }) => {
                let code = wire::error_code(&body);
                match missing {
                    Some(missing) if status == 404 && code.as_deref() == Some(missing) => {
                        Ok(Read::Missing)
                    }
                    _ => {
                        let refusal = wire::read_refusal(status, code.as_deref());
                        if wire::ends_location(refusal) {
                            self.gate.end_location(&admission);
                            return Err(refused(refusal));
                        }
                        Err(refusal)
                    }
                }
            }
            Err(code) => Err(code),
        };
        if !self.gate.holds(&admission) {
            return Err(refused(NanoCloudErrorCodeV1::StaleFence));
        }
        read.map_err(refused)
    }

    /// One effect: admitted by the location, one request, classified. An
    /// account failure that may follow a sent request (`offline`, and
    /// `upstream-unavailable` should a gate ever answer it), a body that
    /// cannot be read, a refusal that does not prove non-acceptance and an
    /// answer after the admission's custody ended are all `unconfirmed`. So
    /// an effect's typed error is always `refused` in the contract's
    /// `NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1`.
    async fn effect(&self, fence: &NanoCloudHostFenceV1, request: GraphRequest) -> Answer<Effect> {
        sendable(&request)?;
        let admission = self.gate.admit(fence).map_err(refused)?;
        let reply = self.gate.send(&admission, request).await;
        let effect = match reply {
            Ok(GraphReply::Answered(body)) => Ok(Effect::Body(body)),
            // No effect answers a document: the request reached the server, its outcome is unknown.
            Ok(GraphReply::Document { .. }) => Ok(Effect::Unconfirmed),
            Ok(GraphReply::Unreadable)
            | Err(NanoCloudErrorCodeV1::Offline | NanoCloudErrorCodeV1::UpstreamUnavailable) => {
                Ok(Effect::Unconfirmed)
            }
            Ok(GraphReply::Refused { status, body }) => {
                let code = wire::error_code(&body);
                match wire::certain_refusal(status, code.as_deref()) {
                    // Refused before any effect: certain, and the location is over.
                    Some(refusal) if wire::ends_location(refusal) => {
                        self.gate.end_location(&admission);
                        return Err(refused(refusal));
                    }
                    Some(refusal) => Err(refusal),
                    None => Ok(Effect::Unconfirmed),
                }
            }
            Err(code) => Err(code),
        };
        if !self.gate.holds(&admission) {
            return Ok(Effect::Unconfirmed);
        }
        effect.map_err(refused)
    }
}

fn valid(ok: bool) -> Answer<()> {
    if ok {
        Ok(())
    } else {
        Err(refused(NanoCloudErrorCodeV1::Invalid))
    }
}

/// A request the owner can receive: its body within
/// [`NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT`]. Beyond it Kestrel refuses the
/// body unread; the host never sends what the owner cannot receive, so it is
/// `invalid` here, before admission, with no request.
fn sendable(request: &GraphRequest) -> Answer<()> {
    valid(request.body_len() <= NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT)
}

const fn unsupported() -> NanoCloudErrorV1 {
    refused(NanoCloudErrorCodeV1::UnsupportedServer)
}

#[cfg(test)]
mod tests {
    //! The graphs family against a scripted location gate and the shared fixture
    //! (`contracts/fixtures/unified-shell/nano-cloud-graphs-v1.json`): every
    //! WebView request makes exactly its one facade request, every server reply
    //! becomes exactly the contract answer (the shared `graph-execution-v1` and
    //! `graph-drafts-v1` records), and custody, fence and acceptance rules hold.
    //! Synthetic evidence only: the real `NanoCloud` gate and the `.NET` facade
    //! are the integration proof.

    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex, PoisonError};

    use serde::de::DeserializeOwned;
    use serde_json::{Value, json};

    use super::*;

    const FIXTURE: &str = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../contracts/fixtures/unified-shell/nano-cloud-graphs-v1.json"
    ));

    const DRAFT: &str = "6f0b6c1e-2a4d-4c55-9a51-2f6a3d8e7b10";
    const RUN: &str = "3d2c1b0a-9f8e-4d7c-b6a5-4f3e2d1c0b9a";
    const CHILD: &str = "5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b";
    const COMMAND: &str = "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2918";

    fn fixture() -> Value {
        serde_json::from_str(FIXTURE).expect("fixture json")
    }

    /// One scripted reply of the gate.
    type Scripted = Result<GraphReply, NanoCloudErrorCodeV1>;

    #[derive(Default)]
    struct Script {
        /// `Err`: the location refuses the admission with this code.
        admission: Option<NanoCloudErrorCodeV1>,
        replies: VecDeque<Scripted>,
        sent: Vec<GraphRequest>,
        admitted: usize,
        /// Whether every admission still holds when its answer arrives.
        custody_ends: bool,
        ended: usize,
    }

    /// A location gate that admits every fence (unless told otherwise) and
    /// answers the scripted replies in order.
    #[derive(Clone, Default)]
    struct Gate(Arc<Mutex<Script>>);

    impl Gate {
        fn script(&self) -> std::sync::MutexGuard<'_, Script> {
            self.0.lock().unwrap_or_else(PoisonError::into_inner)
        }

        fn reply(&self, reply: Scripted) -> &Self {
            self.script().replies.push_back(reply);
            self
        }
    }

    impl GraphGate for Gate {
        type Admission = NanoCloudHostFenceV1;

        fn admit(
            &self,
            fence: &NanoCloudHostFenceV1,
        ) -> Result<Self::Admission, NanoCloudErrorCodeV1> {
            let mut script = self.script();
            if let Some(code) = script.admission {
                return Err(code);
            }
            script.admitted += 1;
            Ok(fence.clone())
        }

        async fn send(
            &self,
            _admission: &Self::Admission,
            request: GraphRequest,
        ) -> Result<GraphReply, NanoCloudErrorCodeV1> {
            let mut script = self.script();
            script.sent.push(request);
            script
                .replies
                .pop_front()
                .expect("a scripted reply for every request")
        }

        fn holds(&self, _admission: &Self::Admission) -> bool {
            !self.script().custody_ends
        }

        fn end_location(&self, _admission: &Self::Admission) {
            self.script().ended += 1;
        }
    }

    fn client(gate: &Gate) -> NanoCloudGraphs<Gate> {
        NanoCloudGraphs::new(gate.clone())
    }

    /// A success body of a JSON route, as the gate hands it over.
    fn answered(value: &Value) -> Scripted {
        Ok(GraphReply::Answered(
            serde_json::to_vec(value).expect("json"),
        ))
    }

    /// A success body exactly as written (numbers keep their text).
    fn answered_text(text: &str) -> Scripted {
        Ok(GraphReply::Answered(text.as_bytes().to_vec()))
    }

    fn refusal(status: u16, code: &str) -> Scripted {
        Ok(GraphReply::Refused {
            status,
            body: format!(r#"{{"error":{{"code":"{code}","message":"x","retryable":false}}}}"#)
                .into_bytes(),
        })
    }

    fn decode<T: DeserializeOwned>(request: Value) -> Result<T, NanoCloudErrorV1> {
        serde_json::from_value(request)
            .map_err(|_| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::Invalid))
    }

    fn answer<T: serde::Serialize>(
        answer: Result<T, NanoCloudErrorV1>,
    ) -> Result<Value, NanoCloudErrorV1> {
        answer.map(|answer| serde_json::to_value(answer).expect("answer json"))
    }

    /// The commands this host registers (`nano_cloud_graphs_*_v1`).
    const HOSTED: [&str; 10] = [
        "capabilities",
        "list",
        "read",
        "save",
        "preflight",
        "runs",
        "run",
        "start",
        "command",
        "result",
    ];

    /// The Tauri wrapper's path: a strict decode, then the client.
    async fn dispatch(
        client: &NanoCloudGraphs<Gate>,
        command: &str,
        request: Value,
    ) -> Result<Value, NanoCloudErrorV1> {
        match command {
            "capabilities" => answer(client.capabilities(decode(request)?).await),
            "list" => answer(client.list(decode(request)?).await),
            "read" => answer(client.read(decode(request)?).await),
            "save" => answer(client.save(decode(request)?).await),
            "preflight" => answer(client.preflight(decode(request)?).await),
            "runs" => answer(client.runs(decode(request)?).await),
            "run" => answer(client.run(decode(request)?).await),
            "start" => answer(client.start(decode(request)?).await),
            "command" => answer(client.command(decode(request)?).await),
            "result" => answer(client.result(decode(request)?).await),
            other => panic!("{other} is not a command of this host"),
        }
    }

    fn with_fence(request: &Value, fence: &Value) -> Value {
        let mut request = request.clone();
        request
            .as_object_mut()
            .expect("request object")
            .insert("fence".into(), fence.clone());
        request
    }

    fn scripted(exchange: &Value) -> Scripted {
        if let Some(failure) = exchange.get("failure") {
            assert_eq!(failure, "offline");
            return Err(NanoCloudErrorCodeV1::Offline);
        }
        let reply = &exchange["reply"];
        let status = u16::try_from(reply["status"].as_u64().expect("status")).expect("status");
        let body = reply.get("body").cloned();
        if (200..300).contains(&status) {
            // A stored document is answered as text with its revision header; JSON as a body.
            if let Some(text) = reply.get("text") {
                let revision = reply["headers"][NANO_CLOUD_GRAPHS_REVISION_HEADER]
                    .as_str()
                    .map(str::to_owned);
                return Ok(GraphReply::Document {
                    revision,
                    text: text.as_str().expect("text").to_owned(),
                });
            }
            return body.map_or(Ok(GraphReply::Unreadable), |body| answered(&body));
        }
        let bytes = match (body, reply.get("text")) {
            (Some(body), _) => serde_json::to_vec(&body).expect("body"),
            (None, Some(text)) => text.as_str().expect("text").as_bytes().to_vec(),
            (None, None) => Vec::new(),
        };
        Ok(GraphReply::Refused {
            status,
            body: bytes,
        })
    }

    fn http_of(request: &GraphRequest) -> Value {
        let mut http = json!({
            "method": request.method.as_str(),
            "path": request.path,
            "query": request.query.iter().map(|(name, value)| json!([name, value])).collect::<Vec<_>>(),
            "body": request.body,
        });
        if request.expects == GraphBody::Document {
            http["expects"] = json!("document");
        }
        http
    }

    /// What the fixture names that this host does not offer: the owner's draft
    /// delete, and run commands other than `cancel`. A run command is refused
    /// `invalid` with no admission and no request; neither is silently skipped.
    async fn not_hosted(fence: &Value, command: &str, request: &Value) -> bool {
        let unhosted_action =
            command == "command" && request.get("action").and_then(Value::as_str) != Some("cancel");
        if HOSTED.contains(&command) && !unhosted_action {
            return false;
        }
        assert!(
            command == "delete" || unhosted_action,
            "{command}: unknown to the fixture test"
        );
        if command == "command" {
            let gate = Gate::default();
            let error = dispatch(&client(&gate), command, with_fence(request, fence))
                .await
                .expect_err("only cancel");
            assert_eq!(error.code, NanoCloudErrorCodeV1::Invalid, "{request}");
            let script = gate.script();
            assert_eq!((script.admitted, script.sent.len()), (0, 0), "{request}");
        }
        true
    }

    #[tokio::test]
    async fn every_fixture_exchange_makes_its_one_request_and_answers_the_contract() {
        let fixture = fixture();
        let fence = &fixture["fence"];
        let exchanges = fixture["exchanges"].as_array().expect("exchanges");
        // The composition the contract names, not a count: every hosted command and nothing else.
        let mut named: Vec<&str> = exchanges
            .iter()
            .map(|exchange| exchange["command"].as_str().expect("command"))
            .collect();
        named.sort_unstable();
        named.dedup();
        let mut hosted = HOSTED.to_vec();
        hosted.sort_unstable();
        assert_eq!(named, hosted, "every hosted command, and only those");
        for exchange in exchanges {
            let name = exchange["name"].as_str().expect("name");
            let command = exchange["command"].as_str().expect("command");
            if not_hosted(fence, command, &exchange["request"]).await {
                continue;
            }
            let gate = Gate::default();
            gate.reply(scripted(exchange));
            let outcome = dispatch(
                &client(&gate),
                command,
                with_fence(&exchange["request"], fence),
            )
            .await;

            let script = gate.script();
            assert_eq!(script.sent.len(), 1, "{name}: exactly one request");
            assert_eq!(
                http_of(&script.sent[0]),
                exchange["http"],
                "{name}: the facade request"
            );
            assert_eq!(
                script.ended,
                usize::from(exchange.get("endsLocation") == Some(&Value::Bool(true))),
                "{name}: location end"
            );
            match (exchange.get("answer"), exchange.get("error")) {
                (Some(expected), None) => {
                    let mut actual =
                        outcome.unwrap_or_else(|error| panic!("{name}: refused {error:?}"));
                    let members = actual.as_object_mut().expect("answer object");
                    assert_eq!(
                        members.remove("protocol"),
                        Some(json!(1)),
                        "{name}: protocol"
                    );
                    assert_eq!(
                        members.remove("fence").as_ref(),
                        Some(fence),
                        "{name}: the request's fence"
                    );
                    assert_eq!(&actual, expected, "{name}: the answer");
                }
                (None, Some(code)) => {
                    let error = outcome.expect_err(name);
                    assert_eq!(
                        serde_json::to_value(error.code).expect("code"),
                        *code,
                        "{name}: the refusal"
                    );
                }
                _ => panic!("{name}: an exchange names an answer or an error"),
            }
        }
    }

    #[tokio::test]
    async fn a_request_outside_its_rules_is_refused_invalid_before_admission() {
        let fixture = fixture();
        let fence = &fixture["fence"];
        for refused in fixture["hostRefuses"].as_array().expect("hostRefuses") {
            let command = refused["command"].as_str().expect("command");
            if not_hosted(fence, command, &refused["request"]).await {
                continue;
            }
            let gate = Gate::default();
            let error = dispatch(
                &client(&gate),
                command,
                with_fence(&refused["request"], fence),
            )
            .await
            .expect_err("refused");
            assert_eq!(error.code, NanoCloudErrorCodeV1::Invalid, "{refused}");
            let script = gate.script();
            assert_eq!(
                (script.admitted, script.sent.len()),
                (0, 0),
                "{refused}: no admission, no request"
            );
        }
    }

    #[tokio::test]
    async fn a_request_beyond_the_owner_request_limit_is_invalid_before_admission() {
        let fence = fixture()["fence"].clone();
        let save = |document: &str| {
            with_fence(
                &json!({ "draftId": DRAFT, "expectedRevision": null, "document": document }),
                &fence,
            )
        };
        let call = |document: &str| {
            let request: NanoCloudGraphsSaveRequestV1 =
                decode(save(document)).expect("save request");
            GraphRequest::new(
                GraphMethod::Put,
                ["graphs", DRAFT],
                Some(wire::save_body(&request)),
            )
        };
        // The count is the exact length of what the gate sends, escapes included.
        let escaped = call("{\"name\":\"Ж\\ \u{1}\u{1F600}</script>\"}");
        let sent = serde_json::to_vec(escaped.body.as_ref().expect("body")).expect("json");
        assert_eq!(escaped.body_len(), sent.len());
        // One ASCII letter is one byte of the body: exactly at the limit, then one byte beyond.
        let limit = NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT;
        let at_limit = "a".repeat(limit - call("").body_len());
        assert_eq!(call(&at_limit).body_len(), limit);

        let gate = Gate::default();
        gate.reply(answered(
            &json!({ "kind": "conflict", "snapshot": null, "code": null }),
        ));
        let conflict = dispatch(&client(&gate), "save", save(&at_limit))
            .await
            .expect("sent");
        assert_eq!(conflict["outcome"], "conflict");
        assert_eq!(
            gate.script().sent.len(),
            1,
            "a request at the limit is sent"
        );

        let beyond = format!("{at_limit}a");
        for command in ["save", "start"] {
            let gate = Gate::default();
            let request = match command {
                "save" => save(&beyond),
                _ => with_fence(
                    &json!({
                        "runId": RUN,
                        "commandId": COMMAND,
                        "draftId": DRAFT,
                        "draftRevision": 1,
                        "inputs": { "task": beyond.clone() }
                    }),
                    &fence,
                ),
            };
            let error = dispatch(&client(&gate), command, request)
                .await
                .expect_err("beyond the limit");
            assert_eq!(error.code, NanoCloudErrorCodeV1::Invalid, "{command}");
            let script = gate.script();
            assert_eq!(
                (script.admitted, script.sent.len()),
                (0, 0),
                "{command}: no admission, no request"
            );
        }
    }

    #[test]
    fn graph_ids_are_the_canonical_lowercase_non_nil_spelling() {
        let fixture = fixture();
        for valid in fixture["ids"]["valid"].as_array().expect("valid") {
            assert!(is_graph_id(valid.as_str().expect("id")), "{valid}");
        }
        for invalid in fixture["ids"]["invalid"].as_array().expect("invalid") {
            assert!(!is_graph_id(invalid.as_str().expect("id")), "{invalid}");
        }
        assert!(is_revision(1) && is_revision(crate::cloud::MAX_SAFE_INTEGER));
        assert!(!is_revision(0) && !is_revision(crate::cloud::MAX_SAFE_INTEGER + 1));
        // A task is revision 0 until the kernel revises it; its result is asked for at >= 1 only.
        assert!(is_task_revision(0) && !is_task_revision(crate::cloud::MAX_SAFE_INTEGER + 1));
    }

    /// Every command once, well formed, with a reply each could receive.
    fn every_command() -> Vec<(&'static str, Value)> {
        vec![
            ("capabilities", json!({})),
            ("list", json!({})),
            ("read", json!({ "draftId": DRAFT })),
            (
                "save",
                json!({ "draftId": DRAFT, "expectedRevision": null, "document": "{}" }),
            ),
            ("preflight", json!({ "draftId": DRAFT, "draftRevision": 1 })),
            ("runs", json!({ "draftId": DRAFT })),
            ("run", json!({ "runId": RUN })),
            (
                "start",
                json!({ "runId": RUN, "commandId": COMMAND, "draftId": DRAFT, "draftRevision": 1, "inputs": {} }),
            ),
            (
                "command",
                json!({ "runId": RUN, "commandId": COMMAND, "expectedRevision": 1, "action": "cancel" }),
            ),
            (
                "result",
                json!({ "runId": RUN, "stepId": "one", "taskRevision": 1 }),
            ),
        ]
    }

    const EFFECTS: [&str; 3] = ["save", "start", "command"];

    #[test]
    fn every_hosted_command_is_exercised() {
        let named: Vec<&str> = every_command().iter().map(|(name, _)| *name).collect();
        assert_eq!(named, HOSTED);
    }

    #[tokio::test]
    async fn safe_mode_a_stale_fence_and_an_undeclared_family_make_no_request() {
        let fence = fixture()["fence"].clone();
        for code in [
            NanoCloudErrorCodeV1::SafeMode,
            NanoCloudErrorCodeV1::StaleFence,
            NanoCloudErrorCodeV1::FeatureUnavailable,
            NanoCloudErrorCodeV1::SignInRequired,
        ] {
            for (command, request) in every_command() {
                let gate = Gate::default();
                gate.script().admission = Some(code);
                let error = dispatch(&client(&gate), command, with_fence(&request, &fence))
                    .await
                    .expect_err(command);
                assert_eq!(error.code, code, "{command}");
                assert!(gate.script().sent.is_empty(), "{command}: no request");
            }
        }
    }

    #[tokio::test]
    async fn an_answer_after_the_custody_ended_is_stale_for_a_read_and_unknown_for_an_effect() {
        let fence = fixture()["fence"].clone();
        for (command, request) in every_command() {
            let gate = Gate::default();
            gate.script().custody_ends = true;
            // A reply that would otherwise be a definite answer or refusal.
            gate.reply(refusal(400, "invalid_request"));
            let outcome = dispatch(&client(&gate), command, with_fence(&request, &fence)).await;
            if EFFECTS.contains(&command) {
                let answer = outcome.unwrap_or_else(|error| panic!("{command}: {error:?}"));
                assert_eq!(answer["outcome"], "unconfirmed", "{command}");
            } else {
                assert_eq!(
                    outcome.expect_err(command).code,
                    NanoCloudErrorCodeV1::StaleFence,
                    "{command}"
                );
            }
        }
    }

    #[tokio::test]
    async fn a_changed_profile_ends_the_location_for_every_command() {
        let fence = fixture()["fence"].clone();
        for (command, request) in every_command() {
            let gate = Gate::default();
            gate.reply(refusal(409, "profile_changed"));
            let error = dispatch(&client(&gate), command, with_fence(&request, &fence))
                .await
                .expect_err(command);
            assert_eq!(error.code, NanoCloudErrorCodeV1::StaleFence, "{command}");
            assert_eq!(gate.script().ended, 1, "{command}");
        }
    }

    #[tokio::test]
    async fn a_lost_profile_or_membership_ends_the_location_as_for_conversations() {
        let fence = fixture()["fence"].clone();
        for (status, code, error) in [
            (
                400,
                "profile_unavailable",
                NanoCloudErrorCodeV1::ProfileUnavailable,
            ),
            (
                404,
                "workspace_not_found",
                NanoCloudErrorCodeV1::WorkspaceNotFound,
            ),
        ] {
            for (command, request) in every_command() {
                let gate = Gate::default();
                gate.reply(refusal(status, code));
                let refused = dispatch(&client(&gate), command, with_fence(&request, &fence))
                    .await
                    .expect_err(command);
                assert_eq!(refused.code, error, "{command} {code}");
                assert_eq!(gate.script().ended, 1, "{command} {code}");
            }
        }
        // Any other refusal leaves the location as it is.
        for (command, request) in every_command() {
            let gate = Gate::default();
            gate.reply(refusal(403, "scope_missing"));
            let refused = dispatch(&client(&gate), command, with_fence(&request, &fence))
                .await
                .expect_err(command);
            assert_eq!(
                refused.code,
                NanoCloudErrorCodeV1::ScopeMissing,
                "{command}"
            );
            assert_eq!(gate.script().ended, 0, "{command}");
        }
    }

    #[tokio::test]
    async fn the_account_boundary_refusal_is_certain_but_a_broken_connection_is_not() {
        let fence = fixture()["fence"].clone();
        for (command, request) in every_command() {
            for (failure, certain) in [
                (NanoCloudErrorCodeV1::DeviceRevoked, true),
                (NanoCloudErrorCodeV1::SignInRequired, true),
                // `from_account`: a refresh answer the host cannot read, before the request was accepted.
                (NanoCloudErrorCodeV1::UnsupportedServer, true),
                (NanoCloudErrorCodeV1::Offline, false),
                // Never `from_account` today; an effect must still not claim it as certain.
                (NanoCloudErrorCodeV1::UpstreamUnavailable, false),
            ] {
                let gate = Gate::default();
                gate.reply(Err(failure));
                let outcome = dispatch(&client(&gate), command, with_fence(&request, &fence)).await;
                match (EFFECTS.contains(&command), certain) {
                    (true, false) => assert_eq!(
                        outcome.expect("unknown")["outcome"],
                        "unconfirmed",
                        "{command}"
                    ),
                    _ => assert_eq!(outcome.expect_err(command).code, failure, "{command}"),
                }
            }
        }
    }

    #[tokio::test]
    async fn only_exact_certain_refusals_settle_an_effect() {
        let fence = fixture()["fence"].clone();
        let certain = [
            (400, "invalid_request", NanoCloudErrorCodeV1::Invalid),
            (
                400,
                "profile_unavailable",
                NanoCloudErrorCodeV1::ProfileUnavailable,
            ),
            (
                402,
                "credits_exhausted",
                NanoCloudErrorCodeV1::CreditsExhausted,
            ),
            (
                402,
                "subscription_expired",
                NanoCloudErrorCodeV1::CreditsExhausted,
            ),
            (403, "scope_missing", NanoCloudErrorCodeV1::ScopeMissing),
            (403, "mode_not_in_plan", NanoCloudErrorCodeV1::ModeLocked),
            (
                403,
                "feature_not_in_plan",
                NanoCloudErrorCodeV1::FeatureUnavailable,
            ),
            (
                403,
                "desktop_local_disabled",
                NanoCloudErrorCodeV1::FeatureUnavailable,
            ),
            (
                404,
                "workspace_not_found",
                NanoCloudErrorCodeV1::WorkspaceNotFound,
            ),
            (413, "payload_too_large", NanoCloudErrorCodeV1::Invalid),
            (426, "client_too_old", NanoCloudErrorCodeV1::ClientTooOld),
            (429, "rate_limited", NanoCloudErrorCodeV1::RateLimited),
        ];
        let unknown = [
            (500, Some("internal")),
            (502, Some("upstream_unavailable")),
            (503, Some("upstream_unavailable")),
            (404, Some("graph_draft_not_found")),
            (404, None),
            (409, Some("conflict")),
            (403, Some("invalid_request")),
            (401, Some("unauthorized")),
            (418, None),
        ];
        for command in EFFECTS {
            let request = every_command()
                .into_iter()
                .find(|(name, _)| *name == command)
                .expect("command")
                .1;
            for (status, code, error) in certain {
                let gate = Gate::default();
                gate.reply(refusal(status, code));
                let refused = dispatch(&client(&gate), command, with_fence(&request, &fence))
                    .await
                    .expect_err(command);
                assert_eq!(refused.code, error, "{command} {status} {code}");
            }
            for (status, code) in unknown {
                let gate = Gate::default();
                let body = code.map_or_else(Vec::new, |code| {
                    format!(r#"{{"error":{{"code":"{code}","message":"x","retryable":false}}}}"#)
                        .into_bytes()
                });
                gate.reply(Ok(GraphReply::Refused { status, body }));
                let answer = dispatch(&client(&gate), command, with_fence(&request, &fence))
                    .await
                    .expect("unknown");
                assert_eq!(
                    answer["outcome"], "unconfirmed",
                    "{command} {status} {code:?}"
                );
                assert_eq!(gate.script().ended, 0, "{command} {status} {code:?}");
            }
        }
    }

    #[tokio::test]
    async fn a_retry_sends_the_identical_start_body_whatever_the_input_order() {
        let fence = fixture()["fence"].clone();
        let base = json!({
            "runId": RUN,
            "commandId": COMMAND,
            "draftId": DRAFT,
            "draftRevision": 2,
        });
        let mut bodies = Vec::new();
        for inputs in [
            json!({ "b": 1, "a": "x", "c": false }),
            json!({ "c": false, "a": "x", "b": 1 }),
        ] {
            let gate = Gate::default();
            gate.reply(Err(NanoCloudErrorCodeV1::Offline));
            let mut request = base.clone();
            request["inputs"] = inputs;
            let answer = dispatch(&client(&gate), "start", with_fence(&request, &fence))
                .await
                .expect("unknown");
            assert_eq!(answer["outcome"], "unconfirmed");
            let sent = gate.script().sent[0].body.clone().expect("body");
            bodies.push(serde_json::to_string(&sent).expect("text"));
        }
        assert_eq!(bodies[0], bodies[1]);
        assert!(bodies[0].contains(r#""usePinnedData":false"#));
    }

    // ---------------------------------------------------------------------------
    // The shared presentation records (`contracts/graph-execution-v1.ts`)
    // ---------------------------------------------------------------------------

    /// A protocol 2 root as `HermesGraphRunView` writes it, with `extra` members.
    fn run_wire(extra: &Value) -> Value {
        let mut run = json!({
            "contractVersion": 1,
            "id": RUN,
            "draftId": DRAFT,
            "draftRevision": 2,
            "revision": 7,
            "status": "running",
            "cancelRequested": false,
            "createdAtUtc": "2026-11-15T10:00:00Z",
            "paused": false,
            "tasks": [
                { "stepId": "one", "name": "Analyst", "revision": 0, "status": "ready", "failureCode": null,
                  "resultAvailable": false, "executor": "agent", "childRunId": null },
                { "stepId": "two", "name": "Sub", "revision": 3, "status": "running", "failureCode": null,
                  "resultAvailable": false, "executor": "pipeline", "childRunId": CHILD }
            ],
            "kernelProtocol": 2,
            "pauseCode": null,
            "parentRunId": null,
            "parentStepId": null,
            "futureMember": "ignored"
        });
        for (key, value) in extra.as_object().expect("extra") {
            run[key] = value.clone();
        }
        run
    }

    async fn read_run(body: Scripted) -> Result<Value, NanoCloudErrorV1> {
        let fence = fixture()["fence"].clone();
        let gate = Gate::default();
        gate.reply(body);
        let mut answer = dispatch(
            &client(&gate),
            "run",
            with_fence(&json!({ "runId": RUN }), &fence),
        )
        .await?;
        Ok(answer["run"].take())
    }

    /// A root read whose summary is `usage`, as raw JSON text.
    async fn read_summary(usage: &str) -> Value {
        let mut text = serde_json::to_string(&run_wire(&json!({}))).expect("run");
        text.insert_str(text.len() - 1, &format!(r#","usage":{usage}"#));
        let run = read_run(answered_text(&text)).await.expect("run");
        assert_eq!(run["id"], RUN, "the run is kept: {usage}");
        run.get("usage").cloned().unwrap_or(Value::Null)
    }

    #[tokio::test]
    async fn a_run_is_the_shared_graph_cloud_run_record_with_every_member() {
        let run = read_run(answered(&run_wire(&json!({}))))
            .await
            .expect("run");
        assert_eq!(
            run,
            json!({
                "contractVersion": 1,
                "id": RUN,
                "draftId": DRAFT,
                "draftRevision": 2,
                "revision": 7,
                "status": "running",
                "cancelRequested": false,
                "createdAtUtc": "2026-11-15T10:00:00Z",
                "paused": false,
                "tasks": [
                    // A task the kernel has not revised yet is revision 0.
                    { "stepId": "one", "name": "Analyst", "revision": 0, "status": "ready", "failureCode": null,
                      "resultAvailable": false, "executor": "agent", "childRunId": null },
                    { "stepId": "two", "name": "Sub", "revision": 3, "status": "running", "failureCode": null,
                      "resultAvailable": false, "executor": "pipeline", "childRunId": CHILD }
                ],
                "kernelProtocol": 2,
                "pauseCode": null,
                "parentRunId": null,
                "parentStepId": null
            }),
            "no usage member when the server wrote none"
        );

        // An older writer: the owner's record defaults are written, not left out.
        let mut older = run_wire(&json!({}));
        let members = older.as_object_mut().expect("run");
        members.remove("kernelProtocol");
        members.remove("pauseCode");
        members.insert(
            "tasks".into(),
            json!([{ "stepId": "one", "name": "A", "revision": 1, "status": "succeeded" }]),
        );
        let run = read_run(answered(&older)).await.expect("run");
        assert_eq!(run["kernelProtocol"], 1);
        assert_eq!(run["pauseCode"], Value::Null);
        assert_eq!(
            run["tasks"][0],
            json!({ "stepId": "one", "name": "A", "revision": 1, "status": "succeeded", "failureCode": null,
                    "resultAvailable": false, "executor": null, "childRunId": null })
        );
    }

    #[tokio::test]
    async fn a_run_outside_the_closed_sets_of_this_version_is_unsupported() {
        for extra in [
            json!({ "status": "paused" }),
            json!({ "kernelProtocol": 3 }),
            json!({ "kernelProtocol": 0 }),
            json!({ "createdAtUtc": "" }),
            json!({ "tasks": [{ "stepId": "one", "name": "A", "revision": 1, "status": "futureStatus" }] }),
            json!({ "tasks": [{ "stepId": "one", "name": "A", "revision": -1, "status": "ready" }] }),
            json!({ "tasks": [
                { "stepId": "one", "name": "A", "revision": 1, "status": "ready" },
                { "stepId": "one", "name": "A", "revision": 2, "status": "ready" }
            ] }),
        ] {
            let error = read_run(answered(&run_wire(&extra)))
                .await
                .expect_err("outside the contract");
            assert_eq!(
                error.code,
                NanoCloudErrorCodeV1::UnsupportedServer,
                "{extra}"
            );
        }
    }

    #[tokio::test]
    async fn a_root_summary_keeps_every_figure_as_stated_and_the_exact_credits() {
        let summary = read_summary(
            r#"{"kind":"recorded","attempts":3,"unpriced":0,"confirmedCredits":0.1,"inputTokens":9007199254740991,"outputTokens":null,"withoutTokens":1}"#,
        )
        .await;
        assert_eq!(
            summary,
            json!({ "kind": "recorded", "attempts": 3, "unpriced": 0, "confirmedCredits": 0.1,
                    "inputTokens": 9_007_199_254_740_991_u64, "outputTokens": null, "withoutTokens": 1 })
        );

        // On the IPC wire the decimal is the server's own text, never a binary expansion.
        let fence = fixture()["fence"].clone();
        let mut text = serde_json::to_string(&run_wire(&json!({}))).expect("run");
        text.insert_str(
            text.len() - 1,
            r#","usage":{"kind":"recorded","attempts":2,"unpriced":0,"confirmedCredits":0.30,"inputTokens":null,"outputTokens":null,"withoutTokens":0}"#,
        );
        let gate = Gate::default();
        gate.reply(answered_text(&text));
        let answer = client(&gate)
            .run(decode(with_fence(&json!({ "runId": RUN }), &fence)).expect("request"))
            .await
            .expect("run");
        let usage = answer.run.expect("a run").usage.expect("a summary");
        assert_eq!(
            usage
                .confirmed_credits
                .as_ref()
                .map(NanoCloudCreditsV1::as_str),
            Some("0.30")
        );
        let wire = serde_json::to_string(&usage).expect("summary");
        assert!(wire.contains(r#""confirmedCredits":0.30,"#), "{wire}");

        // An unpriced attempt keeps the cost unknown, never zero.
        assert_eq!(
            read_summary(r#"{"kind":"recorded","attempts":2,"unpriced":1,"confirmedCredits":null,"inputTokens":null,"outputTokens":null,"withoutTokens":2}"#).await["confirmedCredits"],
            Value::Null
        );
    }

    #[tokio::test]
    async fn a_summary_outside_its_rules_is_omitted_whole_but_never_its_run() {
        for usage in [
            r#"{"kind":"estimated","attempts":1,"unpriced":0,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":-1,"unpriced":0,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":1.5,"unpriced":0,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":9007199254740992,"unpriced":0,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":null,"unpriced":0,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":1,"unpriced":2,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":1,"unpriced":0,"withoutTokens":2}"#,
            // Credits only when every attempt is priced, and then exact.
            r#"{"kind":"recorded","attempts":1,"unpriced":1,"confirmedCredits":0,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":0,"unpriced":0,"confirmedCredits":0,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":1,"unpriced":0,"confirmedCredits":-0.5,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":1,"unpriced":0,"confirmedCredits":"0.5","withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":1,"unpriced":0,"confirmedCredits":0.12345678901234567,"withoutTokens":0}"#,
            // A non-zero amount binary64 would read as 0, or below its normal range: never forwarded.
            r#"{"kind":"recorded","attempts":1,"unpriced":0,"confirmedCredits":1e-400,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":1,"unpriced":0,"confirmedCredits":5e-324,"withoutTokens":0}"#,
            r#"{"kind":"recorded","attempts":1,"unpriced":0,"confirmedCredits":1e400,"withoutTokens":0}"#,
            // No figure without a record.
            r#"{"kind":"partial","attempts":1}"#,
            r#"{"kind":"unmetered","confirmedCredits":0}"#,
            r#""recorded""#,
            "[]",
        ] {
            assert_eq!(read_summary(usage).await, Value::Null, "{usage}");
        }
        // At most 15 significant digits pass, trailing zeros included in the text.
        assert_eq!(
            read_summary(r#"{"kind":"recorded","attempts":1,"unpriced":0,"confirmedCredits":123456789.012345000,"withoutTokens":0}"#).await["attempts"],
            1
        );
        // The smallest step of a .NET decimal, as System.Text.Json writes it, is forwarded as its
        // own text, never 0; a confirmed zero (scripts only) is a zero, never omitted as unknown.
        let fence = fixture()["fence"].clone();
        for credits in ["0.0000000000000000000000000001", "0", "0.00"] {
            let mut text = serde_json::to_string(&run_wire(&json!({}))).expect("run");
            text.insert_str(
                text.len() - 1,
                &format!(
                    r#","usage":{{"kind":"recorded","attempts":2,"unpriced":0,"confirmedCredits":{credits},"inputTokens":null,"outputTokens":null,"withoutTokens":2}}"#
                ),
            );
            let gate = Gate::default();
            gate.reply(answered_text(&text));
            let answer = client(&gate)
                .run(decode(with_fence(&json!({ "runId": RUN }), &fence)).expect("request"))
                .await
                .expect("run");
            let usage = answer.run.expect("a run").usage.expect("a summary");
            assert_eq!(
                usage
                    .confirmed_credits
                    .as_ref()
                    .map(NanoCloudCreditsV1::as_str),
                Some(credits),
                "{credits}"
            );
        }
        assert_eq!(
            read_summary(r#"{"kind":"unmetered","attempts":null,"unpriced":null,"confirmedCredits":null,"inputTokens":null,"outputTokens":null,"withoutTokens":null}"#).await,
            json!({ "kind": "unmetered", "attempts": null, "unpriced": null, "confirmedCredits": null,
                    "inputTokens": null, "outputTokens": null, "withoutTokens": null })
        );
    }

    #[tokio::test]
    async fn only_a_read_of_a_top_level_run_carries_a_summary() {
        let usage = json!({ "kind": "recorded", "attempts": 1, "unpriced": 0, "confirmedCredits": 1,
                            "inputTokens": 1, "outputTokens": 1, "withoutTokens": 0 });
        let fence = fixture()["fence"].clone();
        // A list.
        let gate = Gate::default();
        gate.reply(answered(&json!([run_wire(
            &json!({ "usage": usage.clone() })
        )])));
        let runs = dispatch(
            &client(&gate),
            "runs",
            with_fence(&json!({ "draftId": DRAFT }), &fence),
        )
        .await
        .expect("runs");
        assert!(runs["runs"][0].get("usage").is_none());
        // A child run.
        let child = read_run(answered(&run_wire(&json!({
            "usage": usage.clone(), "parentRunId": CHILD, "parentStepId": "two"
        }))))
        .await
        .expect("child");
        assert!(child.get("usage").is_none());
        // A receipt.
        let gate = Gate::default();
        gate.reply(answered(&json!({
            "kind": "accepted", "run": run_wire(&json!({ "usage": usage, "cancelRequested": true })), "code": null
        })));
        let receipt = dispatch(
            &client(&gate),
            "command",
            with_fence(
                &json!({ "runId": RUN, "commandId": COMMAND, "expectedRevision": 7, "action": "cancel" }),
                &fence,
            ),
        )
        .await
        .expect("receipt");
        assert!(receipt["run"].get("usage").is_none());
    }

    #[tokio::test]
    async fn a_list_names_each_draft_and_run_once() {
        let fence = fixture()["fence"].clone();
        let gate = Gate::default();
        gate.reply(answered(&json!([
            run_wire(&json!({})),
            run_wire(&json!({}))
        ])));
        let error = dispatch(
            &client(&gate),
            "runs",
            with_fence(&json!({ "draftId": DRAFT }), &fence),
        )
        .await
        .expect_err("ambiguous");
        assert_eq!(error.code, NanoCloudErrorCodeV1::UnsupportedServer);
    }

    #[tokio::test]
    async fn an_accepted_cancel_is_the_same_run_with_its_cancel_requested() {
        let fence = fixture()["fence"].clone();
        let request = with_fence(
            &json!({ "runId": RUN, "commandId": COMMAND, "expectedRevision": 7, "action": "cancel" }),
            &fence,
        );
        let accepted = |run: Value| json!({ "kind": "accepted", "run": run, "code": null });
        let gate = Gate::default();
        gate.reply(answered(&accepted(run_wire(
            &json!({ "cancelRequested": true, "revision": 8 }),
        ))));
        let answer = dispatch(&client(&gate), "command", request.clone())
            .await
            .expect("cancel");
        assert_eq!(answer["outcome"], "accepted");
        assert_eq!(answer["run"]["cancelRequested"], true);
        assert_eq!(answer["run"]["contractVersion"], 1);
        let sent = gate.script().sent[0].body.clone().expect("body");
        assert_eq!(
            sent,
            json!({ "contractVersion": 1, "commandId": COMMAND, "expectedRevision": 7, "action": "cancel" })
        );
        // Another run, or a run without its cancel, establishes nothing.
        for run in [
            run_wire(&json!({ "cancelRequested": false })),
            run_wire(&json!({ "cancelRequested": true, "id": CHILD })),
        ] {
            let gate = Gate::default();
            gate.reply(answered(&accepted(run)));
            let answer = dispatch(&client(&gate), "command", request.clone())
                .await
                .expect("answer");
            assert_eq!(answer["outcome"], "unconfirmed");
        }
    }

    #[tokio::test]
    async fn an_accepted_start_is_this_top_level_run_on_either_kernel_protocol() {
        let fence = fixture()["fence"].clone();
        let request = with_fence(
            &json!({ "runId": RUN, "commandId": COMMAND, "draftId": DRAFT, "draftRevision": 2, "inputs": {} }),
            &fence,
        );
        for protocol in [1, 2] {
            let gate = Gate::default();
            gate.reply(answered(&json!({
                "kind": "accepted", "run": run_wire(&json!({ "kernelProtocol": protocol })), "code": null
            })));
            let answer = dispatch(&client(&gate), "start", request.clone())
                .await
                .expect("start");
            assert_eq!(answer["outcome"], "accepted", "{protocol}");
            assert_eq!(answer["run"]["kernelProtocol"], protocol);
        }
        // A child run is never the answer to a start.
        let gate = Gate::default();
        gate.reply(answered(&json!({
            "kind": "accepted",
            "run": run_wire(&json!({ "parentRunId": CHILD, "parentStepId": "two" })),
            "code": null
        })));
        let answer = dispatch(&client(&gate), "start", request)
            .await
            .expect("answer");
        assert_eq!(answer["outcome"], "unconfirmed");
    }

    #[tokio::test]
    async fn capabilities_name_the_executors_new_runs_may_use() {
        let fence = fixture()["fence"].clone();
        let wire = json!({
            "contractVersion": 1, "kind": "available",
            "profiles": [{ "harness": "hermes", "permissionModes": ["native"], "models": ["auto"] }],
            "code": null,
            "defaultProfile": { "harness": "hermes", "permissionMode": "native", "model": "auto" },
            "kernelProtocol": 2,
            "features": { "subpipelines": true, "coordinatorTools": ["orchestration.send"], "executors": ["agent", "llm", "pipeline"] },
            "supportsSchedules": true
        });
        let gate = Gate::default();
        gate.reply(answered(&wire));
        let answer = dispatch(
            &client(&gate),
            "capabilities",
            with_fence(&json!({}), &fence),
        )
        .await
        .expect("capabilities");
        assert_eq!(
            answer["capabilities"],
            json!({
                "contractVersion": 1, "kind": "available", "kernelProtocol": 2,
                "profiles": [{ "harness": "hermes", "permissionModes": ["native"], "models": ["auto"] }],
                "defaultProfile": { "harness": "hermes", "permissionMode": "native", "model": "auto" },
                "features": { "subpipelines": true, "coordinatorTools": ["orchestration.send"], "executors": ["agent", "llm", "pipeline"] }
            })
        );
        // Features without their executors, or with a blank name, are outside the contract.
        for features in [
            json!({ "subpipelines": true, "coordinatorTools": [] }),
            json!({ "subpipelines": true, "coordinatorTools": [], "executors": [" "] }),
        ] {
            let mut wire = wire.clone();
            wire["features"] = features;
            let gate = Gate::default();
            gate.reply(answered(&wire));
            let error = dispatch(
                &client(&gate),
                "capabilities",
                with_fence(&json!({}), &fence),
            )
            .await
            .expect_err("outside the contract");
            assert_eq!(error.code, NanoCloudErrorCodeV1::UnsupportedServer);
        }
    }

    #[tokio::test]
    async fn a_result_is_the_shared_record_in_one_of_its_two_forms() {
        let fence = fixture()["fence"].clone();
        let request = with_fence(
            &json!({ "runId": RUN, "stepId": "one", "taskRevision": 3 }),
            &fence,
        );
        let result = |kind: &str, outputs: Value, text: Value, code: Value| {
            json!({ "contractVersion": 1, "runId": RUN, "stepId": "one", "taskRevision": 3,
                    "kind": kind, "outputs": outputs, "text": text, "code": code })
        };
        let gate = Gate::default();
        gate.reply(answered(&result(
            "available",
            json!([{ "name": "summary", "text": "S" }]),
            json!("T"),
            Value::Null,
        )));
        let answer = dispatch(&client(&gate), "result", request.clone())
            .await
            .expect("result");
        assert_eq!(
            answer["result"],
            result(
                "available",
                json!([{ "name": "summary", "text": "S" }]),
                json!("T"),
                Value::Null
            )
        );
        for outside in [
            result("available", json!([]), Value::Null, Value::Null),
            result("available", json!([]), json!("T"), json!("x")),
            result("unavailable", json!([]), Value::Null, Value::Null),
            result(
                "unavailable",
                json!([{ "name": "a", "text": "b" }]),
                Value::Null,
                json!("x"),
            ),
            result("unavailable", json!([]), json!("T"), json!("x")),
        ] {
            let gate = Gate::default();
            gate.reply(answered(&outside));
            let error = dispatch(&client(&gate), "result", request.clone())
                .await
                .expect_err("outside the contract");
            assert_eq!(
                error.code,
                NanoCloudErrorCodeV1::UnsupportedServer,
                "{outside}"
            );
        }
    }
}
