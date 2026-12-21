//! An in-process fake Nano server (tests only). It speaks the discovery,
//! OAuth, account and gateway parts of `nano-server-v1` on a loopback port
//! with synthetic tokens `access-<n>` / `refresh-<n>`.

use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use http::{Method, Request, Response, StatusCode};
use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt as _, Full, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::{Notify, mpsc, oneshot};

use crate::account::NanoAccount;
use crate::config::NanoConfig;
use crate::secret::SecretString;
use crate::status::{NanoAccountStateV1, NanoAccountStatusV1};
use crate::store::{CredentialStore, MemoryStore};
use crate::wire::tests::server_fixture;

type Body = UnsyncBoxBody<Bytes, Infallible>;

pub(crate) const EXECUTION_CONTROLLER_ID: &str = "dev_EBESExQVFhcYGRobHB0eHw";
pub(crate) const EXECUTION_TARGET_DEVICE_ID: &str = "dev_AAECAwQFBgcICQoLDA0ODw";
pub(crate) const EXECUTION_HOST_ID: &str = "hst_AAECAwQFBgcICQoLDA0ODw";
type RegistrationObserver = Box<dyn Fn(&str) + Send + Sync>;

/// How the fake gateway answers chat completions.
pub(crate) enum Gateway {
    /// A small JSON completion.
    Json,
    /// This JSON body once, then a small JSON completion again.
    Answer(Value),
    /// An SSE body fed by the test through this receiver.
    Stream(mpsc::UnboundedReceiver<Bytes>),
    /// A refusal with this status and server error code.
    Refuse(u16, &'static str),
    /// Never answers (an upstream that is still working).
    Hang,
}

/// One recorded gateway request.
#[derive(Debug, Clone)]
pub(crate) struct GatewayCall {
    pub(crate) path: String,
    pub(crate) authorization: String,
    pub(crate) body: Bytes,
    pub(crate) device: String,
    pub(crate) session: String,
}

pub(crate) struct FakeState {
    pub(crate) counter: u32,
    pub(crate) valid_refresh: String,
    pub(crate) current_access: String,
    pub(crate) entitlements: Value,
    pub(crate) gateway_dialects: Value,
    pub(crate) gateway: Gateway,
    /// The gateway answers 401 `token_expired` for this access token.
    pub(crate) reject_access: Option<String>,
    pub(crate) grants: Vec<String>,
    pub(crate) device_names: Vec<String>,
    pub(crate) revoked: Vec<String>,
    pub(crate) gateway_calls: Vec<GatewayCall>,
    pub(crate) work_text_offer: Option<Value>,
    pub(crate) work_text_posts: Vec<Value>,
    pub(crate) refuse_work_text: bool,
    /// `POST /connect/token` waits for this before answering.
    pub(crate) token_gate: Option<Arc<Notify>>,
    /// Token requests received (counted before the gate).
    pub(crate) token_requests: u32,
    /// The `X-Nano-Client` value of every request (empty when missing).
    pub(crate) clients: Vec<String>,
    pub(crate) avatar: Option<FakeAvatar>,
    pub(crate) avatar_calls: Vec<(String, String)>,
    pub(crate) execution_hosts: bool,
    pub(crate) execution_host_stream: Option<mpsc::UnboundedReceiver<Bytes>>,
    pub(crate) execution_host_posts: Vec<Value>,
    execution_host_device: Option<&'static str>,
    execution_host_peer: Option<mpsc::UnboundedSender<Bytes>>,
    pub(crate) execution_host_registration_observer: Option<RegistrationObserver>,
    pub(crate) execution_host_registration_gate: Option<Arc<Notify>>,
    pub(crate) execution_host_revocations: Vec<String>,
    /// Sends every cloud facade request, and `GET /me` once [`Forward::me`]
    /// is set, to another server instead: the `.NET` loopback host of the
    /// integration check (`cloud/tests/dotnet.rs`).
    pub(crate) forward: Option<Forward>,
    /// Every forwarded request: its method and path.
    pub(crate) forwarded: Vec<(Method, String)>,
    /// The access token every grant issues instead of `access-<n>`.
    pub(crate) access_override: Option<String>,
    /// The `GET /me` document instead of the fixture's.
    pub(crate) me: Option<Value>,
    /// The proposed cloud conversations facade; `None`: the server does not
    /// offer it (its meta document has no `cloudConversations`).
    pub(crate) cloud: Option<FakeCloud>,
}

/// Where [`FakeState::forward`] sends requests.
#[derive(Debug, Clone)]
pub(crate) struct Forward {
    /// The other server's origin, `http://127.0.0.1:<port>`.
    pub(crate) origin: String,
    /// `GET /me` is forwarded too (the account check after an unexpected
    /// end): the other server's refusal is answered as it is, and its success
    /// with this fake's `/me` document.
    pub(crate) me: bool,
}

/// One request to the fake cloud facade.
#[derive(Debug, Clone)]
pub(crate) struct CloudCall {
    pub(crate) method: Method,
    /// The path and the query.
    pub(crate) uri: String,
    pub(crate) authorization: String,
    pub(crate) accept: String,
    /// `X-Nano-Cloud-Profile` (empty when missing).
    pub(crate) profile: String,
    pub(crate) target: String,
    pub(crate) body: Bytes,
}

/// How the fake facade answers one send or reconnect. For a send, every
/// answer but [`CloudStream::Refuse`] and an unaccepted
/// [`CloudStream::Raw`] means the facade accepted the message (an effect,
/// recorded in [`FakeCloud::accepted`]) before the answer was written.
pub(crate) enum CloudStream {
    /// An event stream fed by the test; it ends cleanly when the sender is dropped.
    Body(mpsc::UnboundedReceiver<Bytes>),
    /// The same with a declared `Content-Length` larger than what is sent:
    /// when the sender is dropped the client sees a truncated body.
    Truncated(u64, mpsc::UnboundedReceiver<Bytes>),
    /// A refusal with this status and body, written before anything was accepted.
    Refuse(u16, Value),
    /// A successful JSON answer instead of an event stream.
    Json(Value),
    /// Any status, content type and body: a refusal written before
    /// acceptance (`accepted: false`) or an answer that replaced the real one
    /// after the facade accepted the send (a proxy's `502` page, a typed
    /// failure after acceptance).
    Raw {
        accepted: bool,
        status: u16,
        content_type: &'static str,
        body: Bytes,
    },
    /// Accepted, then the connection is closed without an answer (a lost response).
    Lost,
}

/// Holds the next request of one route after it arrived (`arrived`) until
/// the test releases it (`release`).
#[derive(Clone)]
pub(crate) struct CloudHold {
    pub(crate) arrived: Arc<Notify>,
    pub(crate) release: Arc<Notify>,
}

impl CloudHold {
    pub(crate) fn new() -> Self {
        Self {
            arrived: Arc::new(Notify::new()),
            release: Arc::new(Notify::new()),
        }
    }
}

/// The proposed `/api/desktop/v1/workspaces/{workspaceId}/cloud/` facade
/// (`cloud.rs`), synthetic.
///
/// Every route but the context read compares `X-Nano-Cloud-Profile` with the
/// server's current profile of the account (`context.profileId`) before it
/// reads or changes anything: a missing or non-canonical one answers
/// `400 invalid_request`, another profile `409 profile_changed`.
pub(crate) struct FakeCloud {
    /// The context answer; `workspaceId` becomes the requested workspace and
    /// `profileId` is the server's current profile of the account.
    pub(crate) context: Value,
    /// Fixed `(status, body)` answers by route: `context`, `sessions`,
    /// `messages`, `turns`, `stop`, `approval`.
    pub(crate) answers: HashMap<&'static str, (u16, Value)>,
    /// One answer per send or reconnect, in order. Without one a send is
    /// `500 internal` and a reconnect `404 turn_not_found` (a restarted server).
    pub(crate) streams: VecDeque<CloudStream>,
    /// Every cloud request answers `401` with this code.
    pub(crate) refuse_auth: Option<&'static str>,
    pub(crate) calls: Vec<CloudCall>,
    pub(crate) meta_reads: u32,
    /// Notified on every cloud request.
    pub(crate) requested: Arc<Notify>,
    /// One hold per route key (see [`cloud_key`]), taken by the next request
    /// of that route.
    pub(crate) holds: HashMap<&'static str, CloudHold>,
    /// Every request the facade executed after its checks: the server
    /// profile it ran under and the route key.
    pub(crate) served: Vec<(String, &'static str)>,
    /// The `clientMessageId`s of accepted sends, each once: a send the
    /// facade already accepted resumes that turn (`HermesChatTurnHub`).
    pub(crate) accepted: Vec<String>,
    /// The account's `GET /me` answers `503 upstream_unavailable`: a
    /// transient failure of an account refresh.
    pub(crate) account_unreachable: bool,
    /// `capabilities.cloudConversations` of the meta document.
    pub(crate) meta_offer: Value,
    /// `GET /me` requests received, whatever they answered.
    pub(crate) me_reads: u32,
    /// `GET /me` answers this refusal (a revoked device: `401
    /// device_revoked`).
    pub(crate) me_refusal: Option<(u16, &'static str)>,
    /// `GET /me` is answered by closing the connection (an unreachable
    /// server).
    pub(crate) me_lost: bool,
    /// Holds the next `GET /me` after it arrived until the test releases it.
    pub(crate) me_hold: Option<CloudHold>,
}

impl FakeCloud {
    pub(crate) fn new(context: Value) -> Self {
        Self {
            context,
            answers: HashMap::new(),
            streams: VecDeque::new(),
            refuse_auth: None,
            calls: Vec::new(),
            meta_reads: 0,
            requested: Arc::new(Notify::new()),
            holds: HashMap::new(),
            served: Vec::new(),
            accepted: Vec::new(),
            account_unreachable: false,
            meta_offer: Value::Bool(true),
            me_reads: 0,
            me_refusal: None,
            me_lost: false,
            me_hold: None,
        }
    }
}

/// Marks a response the fake never writes: the connection is closed instead.
#[derive(Debug, Clone, Copy)]
struct DropConnection;

/// Synthetic avatar responses; tests control a held body without real assets.
pub(crate) struct FakeAvatar {
    pub(crate) list: Value,
    pub(crate) manifest: Value,
    pub(crate) media: Bytes,
    pub(crate) mime: &'static str,
    pub(crate) refusal: Option<(u16, &'static str)>,
    pub(crate) stream: Option<mpsc::UnboundedReceiver<Bytes>>,
    pub(crate) requested: Arc<Notify>,
}

pub(crate) struct FakeNano {
    pub(crate) origin: String,
    state: Arc<Mutex<FakeState>>,
    _shutdown: oneshot::Sender<()>,
}

impl FakeNano {
    pub(crate) async fn start() -> Self {
        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .await
            .expect("bind fake");
        let port = listener.local_addr().expect("addr").port();
        let origin = format!("http://127.0.0.1:{port}");
        let state = Arc::new(Mutex::new(FakeState {
            counter: 0,
            valid_refresh: "refresh-0".to_owned(),
            current_access: String::new(),
            entitlements: server_fixture("entitlementsPaid"),
            gateway_dialects: json!({}),
            gateway: Gateway::Json,
            reject_access: None,
            grants: Vec::new(),
            device_names: Vec::new(),
            revoked: Vec::new(),
            gateway_calls: Vec::new(),
            work_text_offer: None,
            work_text_posts: Vec::new(),
            refuse_work_text: false,
            token_gate: None,
            token_requests: 0,
            clients: Vec::new(),
            avatar: None,
            avatar_calls: Vec::new(),
            execution_hosts: false,
            execution_host_stream: None,
            execution_host_posts: Vec::new(),
            execution_host_device: None,
            execution_host_peer: None,
            execution_host_registration_observer: None,
            execution_host_registration_gate: None,
            execution_host_revocations: Vec::new(),
            forward: None,
            forwarded: Vec::new(),
            access_override: None,
            me: None,
            cloud: None,
        }));
        let (tx, mut rx) = oneshot::channel::<()>();
        let served = state.clone();
        let base = origin.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut rx => break,
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { continue };
                        let state = served.clone();
                        let origin = base.clone();
                        tokio::spawn(async move {
                            let service = service_fn(move |request| {
                                let state = state.clone();
                                let origin = origin.clone();
                                async move {
                                    let response = route(&state, &origin, request).await;
                                    if response.extensions().get::<DropConnection>().is_some() {
                                        // hyper closes the connection without an answer.
                                        return Err(std::io::Error::other("synthetic lost response"));
                                    }
                                    Ok(response)
                                }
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
            origin,
            state,
            _shutdown: tx,
        }
    }

    pub(crate) fn state(&self) -> MutexGuard<'_, FakeState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Connect two authenticated fake clients through their actual HTTP/SSE
    /// endpoints. The fixture copies outer frames without inspecting TLS.
    pub(crate) fn connect_execution_hosts(&self, target: &Self) {
        let (controller_sse, controller_events) = mpsc::unbounded_channel();
        let (target_sse, target_events) = mpsc::unbounded_channel();
        send_host_event(&controller_sse, json!({ "type": "ready", "grants": [] }));
        send_host_event(&target_sse, json!({ "type": "ready", "grants": [] }));
        for (server, device, events, peer) in [
            (self, EXECUTION_CONTROLLER_ID, controller_events, target_sse),
            (
                target,
                EXECUTION_TARGET_DEVICE_ID,
                target_events,
                controller_sse,
            ),
        ] {
            let mut state = server.state();
            state.execution_hosts = true;
            state.execution_host_device = Some(device);
            state.execution_host_stream = Some(events);
            state.execution_host_peer = Some(peer);
        }
    }

    pub(crate) fn config(&self) -> NanoConfig {
        NanoConfig::from_parts(Some(&self.origin), "0.3.0").expect("fake config")
    }

    /// A signed-out account whose store holds `refresh-0`.
    pub(crate) fn account_with_stored_token(&self) -> (NanoAccount, Arc<MemoryStore>) {
        let store = Arc::new(MemoryStore::with_token(SecretString::new(
            "refresh-0".to_owned(),
        )));
        let dyn_store: Arc<dyn CredentialStore> = store.clone();
        let account =
            NanoAccount::with_store(self.config(), None, Some(dyn_store)).expect("account");
        (account, store)
    }

    /// A restored, signed-in account (one refresh: `access-1`, `refresh-1`).
    pub(crate) async fn signed_in(&self) -> (NanoAccount, Arc<MemoryStore>) {
        let (account, store) = self.account_with_stored_token();
        account.restore().await;
        assert_eq!(
            account.status().state,
            NanoAccountStateV1::SignedIn,
            "{:?}",
            account.status()
        );
        (account, store)
    }
}

/// Waits until `predicate` holds for a published status.
pub(crate) async fn wait_for(
    account: &NanoAccount,
    predicate: impl Fn(&NanoAccountStatusV1) -> bool,
) -> NanoAccountStatusV1 {
    let mut updates = account.subscribe();
    let waited = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let status = updates.borrow_and_update().clone();
            if predicate(&status) {
                return status;
            }
            if updates.changed().await.is_err() {
                return status;
            }
        }
    })
    .await;
    waited.unwrap_or_else(|_| panic!("status never matched: {:?}", account.status()))
}

/// A test HTTP client with the crate's TLS setup and no proxy.
pub(crate) fn test_client() -> reqwest::Client {
    crate::net::base_builder()
        .expect("builder")
        .no_proxy()
        .build()
        .expect("client")
}

/// One request sent on to `origin` with the headers a Nano server reads, its
/// answer streamed back chunk by chunk as it arrives. A request the other
/// server never answers drops the connection; a body that fails midway ends
/// where it failed.
/// The answer keeps its `Content-Type` and the revision header of a graph
/// document (`crate::graphs::NANO_CLOUD_GRAPHS_REVISION_HEADER`), every value
/// as sent.
async fn forward_to(
    origin: &str,
    method: Method,
    uri: &str,
    headers: [(&'static str, String); 6],
    body: Bytes,
) -> Response<Body> {
    use futures_util::StreamExt as _;

    let mut request = test_client().request(method, format!("{origin}{uri}"));
    for (name, value) in headers {
        if !value.is_empty() {
            request = request.header(name, value);
        }
    }
    let Ok(upstream) = request.body(body).send().await else {
        let mut response = Response::new(full(Bytes::new()));
        response.extensions_mut().insert(DropConnection);
        return response;
    };
    let status = upstream.status();
    let content_type = upstream.headers().get(http::header::CONTENT_TYPE).cloned();
    let revisions: Vec<http::HeaderValue> = upstream
        .headers()
        .get_all(crate::graphs::NANO_CLOUD_GRAPHS_REVISION_HEADER)
        .iter()
        .cloned()
        .collect();
    let stream = upstream
        .bytes_stream()
        .take_while(|chunk| std::future::ready(chunk.is_ok()))
        .filter_map(|chunk| std::future::ready(chunk.ok()))
        .map(|chunk| Ok::<_, Infallible>(Frame::data(chunk)));
    let mut response = Response::new(StreamBody::new(stream).boxed_unsync());
    *response.status_mut() = status;
    if let Some(content_type) = content_type {
        response
            .headers_mut()
            .insert(http::header::CONTENT_TYPE, content_type);
    }
    for revision in revisions {
        response
            .headers_mut()
            .append(crate::graphs::NANO_CLOUD_GRAPHS_REVISION_HEADER, revision);
    }
    response
}

fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into()).boxed_unsync()
}

fn json_response(status: u16, value: &Value) -> Response<Body> {
    let mut response = Response::new(full(value.to_string()));
    *response.status_mut() = StatusCode::from_u16(status).expect("status");
    response.headers_mut().insert(
        http::header::CONTENT_TYPE,
        http::HeaderValue::from_static("application/json"),
    );
    response
}

fn error(status: u16, code: &str) -> Response<Body> {
    json_response(
        status,
        &json!({ "error": { "code": code, "message": "synthetic", "retryable": false } }),
    )
}

fn header(request: &Request<Incoming>, name: &str) -> String {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned()
}

/// What the gateway route decided while holding the state lock.
enum GatewayAnswer {
    Ready(Response<Body>),
    Hang,
}

fn gateway_answer(s: &mut FakeState) -> GatewayAnswer {
    GatewayAnswer::Ready(match std::mem::replace(&mut s.gateway, Gateway::Json) {
        Gateway::Json => json_response(
            200,
            &json!({ "id": "cmpl", "object": "chat.completion", "choices": [] }),
        ),
        Gateway::Answer(body) => json_response(200, &body),
        Gateway::Refuse(status, code) => {
            s.gateway = Gateway::Refuse(status, code);
            error(status, code)
        }
        Gateway::Hang => {
            s.gateway = Gateway::Hang;
            return GatewayAnswer::Hang;
        }
        Gateway::Stream(receiver) => sse_response(receiver),
    })
}

fn sse_response(receiver: mpsc::UnboundedReceiver<Bytes>) -> Response<Body> {
    let stream = futures_util::stream::unfold(receiver, |mut receiver| async move {
        receiver
            .recv()
            .await
            .map(|chunk| (Ok::<_, Infallible>(Frame::data(chunk)), receiver))
    });
    let mut response = Response::new(StreamBody::new(stream).boxed_unsync());
    response.headers_mut().insert(
        http::header::CONTENT_TYPE,
        http::HeaderValue::from_static("text/event-stream"),
    );
    response
}

fn send_host_event(stream: &mpsc::UnboundedSender<Bytes>, event: Value) {
    let _ = stream.send(Bytes::from(format!("data: {event}\n\n")));
}

async fn route(
    state: &Mutex<FakeState>,
    origin: &str,
    request: Request<Incoming>,
) -> Response<Body> {
    let lock = || state.lock().unwrap_or_else(PoisonError::into_inner);
    let method = request.method().clone();
    let path = request.uri().path().to_owned();
    let uri = request.uri().to_string();
    let authorization = header(&request, "authorization");
    let device = header(&request, "x-nano-device");
    let session = header(&request, "x-nano-session");
    let accept = header(&request, "accept");
    let profile = header(&request, "x-nano-cloud-profile");
    let target = header(&request, "x-nano-cloud-target");
    let content_type = header(&request, "content-type");
    let client = header(&request, "x-nano-client");
    lock().clients.push(client.clone());
    let body = request
        .into_body()
        .collect()
        .await
        .map(|c| c.to_bytes())
        .unwrap_or_default();
    let authorized = || authorization == format!("Bearer {}", lock().current_access);
    let cloud = || lock().cloud.is_some();

    let forward = lock().forward.clone();
    let me = path == "/api/desktop/v1/me";
    if let Some(forward) = forward
        && (path.contains("/cloud/") || (forward.me && me))
    {
        lock().forwarded.push((method.clone(), path.clone()));
        let headers = [
            ("authorization", authorization.clone()),
            ("accept", accept.clone()),
            ("x-nano-cloud-profile", profile.clone()),
            ("x-nano-cloud-target", target.clone()),
            ("x-nano-client", client),
            ("content-type", content_type),
        ];
        let response = forward_to(&forward.origin, method, &uri, headers, body).await;
        // The other server decides whether the token still holds; the
        // document it would describe is this fake's.
        if me && response.status().is_success() {
            return json_response(
                200,
                &lock().me.clone().unwrap_or_else(|| server_fixture("me")),
            );
        }
        return response;
    }

    match (method, path.as_str()) {
        (Method::GET, "/api/desktop/v1/workspaces/ws_synthetic01/work-text") if authorized() => {
            let offer = lock().work_text_offer.clone();
            offer.map_or_else(
                || error(404, "workspace_not_found"),
                |value| json_response(200, &value),
            )
        }
        (Method::POST, "/api/desktop/v1/workspaces/ws_synthetic01/work-text/answer")
            if authorized() && session.is_empty() =>
        {
            let mut state = lock();
            state
                .work_text_posts
                .push(serde_json::from_slice(&body).expect("JSON work text"));
            if state.refuse_work_text {
                return error(401, "token_expired");
            }
            json_response(200, &json!({"answer": "synthetic result"}))
        }
        (Method::GET, "/api/desktop/v1/meta") if cloud() => {
            let mut meta = server_fixture("meta");
            for key in ["billing", "devices", "signup", "cloud"] {
                meta["links"][key] = Value::from(format!("{origin}/{key}"));
            }
            if let Some(cloud) = lock().cloud.as_mut() {
                cloud.meta_reads += 1;
                meta["capabilities"]["cloudConversations"] = cloud.meta_offer.clone();
            }
            json_response(200, &meta)
        }
        (method, path) if path.contains("/cloud/") && cloud() => {
            let call = CloudCall {
                method,
                uri,
                authorization,
                accept,
                profile,
                target,
                body,
            };
            if let Some(hold) = cloud_arrival(state, path, &call) {
                hold.arrived.notify_one();
                hold.release.notified().await;
            }
            cloud_route(state, path, call)
        }
        (Method::GET, "/api/desktop/v1/me") if cloud() => {
            let (hold, refusal, lost, unreachable) = {
                let mut s = lock();
                let Some(cloud) = s.cloud.as_mut() else {
                    return error(404, "not_found");
                };
                cloud.me_reads += 1;
                (
                    cloud.me_hold.take(),
                    cloud.me_refusal,
                    cloud.me_lost,
                    cloud.account_unreachable,
                )
            };
            if let Some(hold) = hold {
                hold.arrived.notify_one();
                hold.release.notified().await;
            }
            if lost {
                let mut response = Response::new(full(Bytes::new()));
                response.extensions_mut().insert(DropConnection);
                response
            } else if let Some((status, code)) = refusal {
                error(status, code)
            } else if unreachable {
                error(503, "upstream_unavailable")
            } else if authorized() {
                json_response(
                    200,
                    &lock().me.clone().unwrap_or_else(|| server_fixture("me")),
                )
            } else {
                error(401, "unauthorized")
            }
        }
        (Method::GET, "/.well-known/oauth-authorization-server") => {
            let mut metadata = server_fixture("oauthMetadata");
            for key in [
                "authorization_endpoint",
                "token_endpoint",
                "revocation_endpoint",
                "device_authorization_endpoint",
            ] {
                let value = metadata[key]
                    .as_str()
                    .expect("endpoint")
                    .replace("https://nanoagents.ru", origin);
                metadata[key] = Value::from(value);
            }
            metadata["issuer"] = Value::from(origin);
            json_response(200, &metadata)
        }
        (Method::GET, "/api/desktop/v1/meta") => {
            let mut meta = server_fixture("meta");
            for key in ["billing", "devices", "signup", "cloud"] {
                meta["links"][key] = Value::from(format!("{origin}/{key}"));
            }
            meta["capabilities"]["executionHosts"] = Value::Bool(lock().execution_hosts);
            json_response(200, &meta)
        }
        (Method::GET, "/api/desktop/v1/hosts/stream") if authorized() => {
            match lock().execution_host_stream.take() {
                Some(stream) => sse_response(stream),
                None => error(404, "host_not_found"),
            }
        }
        (Method::POST, "/api/desktop/v1/hosts/channels/test-channel/frames") if authorized() => {
            let value: Value = serde_json::from_slice(&body).expect("synthetic relay POST");
            let mut state = lock();
            if let Some(peer) = &state.execution_host_peer {
                send_host_event(
                    peer,
                    json!({
                        "type": "frames", "channelId": "test-channel", "frames": value["frames"],
                    }),
                );
            }
            state.execution_host_posts.push(value);
            json_response(200, &json!({ "status": "delivered" }))
        }
        (Method::POST, "/api/desktop/v1/hosts/channels") if authorized() => {
            let value: Value = serde_json::from_slice(&body).expect("synthetic channel open");
            let Some(peer) = lock().execution_host_peer.clone() else {
                return error(404, "host_not_found");
            };
            let mut event = json!({
                "type": "channel-open", "channelId": "test-channel", "hostId": value["hostId"],
                "controllerDeviceId": EXECUTION_CONTROLLER_ID, "purpose": value["purpose"],
            });
            if let Some(grant) = value.get("grantId") {
                event["grantId"] = grant.clone();
            }
            send_host_event(&peer, event);
            json_response(200, &json!({ "channelId": "test-channel" }))
        }
        (Method::PUT, path)
            if path.starts_with("/api/desktop/v1/hosts/self/grants/") && authorized() =>
        {
            let gate = {
                let state = lock();
                if let Some(observer) = &state.execution_host_registration_observer {
                    observer(path.trim_start_matches("/api/desktop/v1/hosts/self/grants/"));
                }
                state.execution_host_registration_gate.clone()
            };
            if let Some(gate) = gate {
                gate.notified().await;
            }
            json_response(204, &Value::Null)
        }
        (Method::DELETE, path)
            if path.starts_with("/api/desktop/v1/hosts/self/grants/") && authorized() =>
        {
            lock()
                .execution_host_revocations
                .push(path.rsplit('/').next().unwrap_or_default().to_owned());
            json_response(204, &Value::Null)
        }
        (Method::DELETE, "/api/desktop/v1/hosts/channels/test-channel") if authorized() => {
            if let Some(peer) = &lock().execution_host_peer {
                send_host_event(
                    peer,
                    json!({ "type": "channel-closed", "channelId": "test-channel" }),
                );
            }
            json_response(204, &Value::Null)
        }
        (Method::POST, "/connect/token") => {
            let gate = {
                let mut s = lock();
                s.token_requests += 1;
                s.token_gate.clone()
            };
            if let Some(gate) = gate {
                gate.notified().await;
            }
            let form: Vec<(String, String)> =
                url::form_urlencoded::parse(&body).into_owned().collect();
            let field = |name: &str| form.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());
            let mut s = lock();
            let grant = field("grant_type").unwrap_or_default();
            s.grants.push(grant.clone());
            let accepted = match grant.as_str() {
                "refresh_token" => {
                    field("refresh_token").as_deref() == Some(s.valid_refresh.as_str())
                }
                "authorization_code" => {
                    if let Some(name) = field("device_name") {
                        s.device_names.push(name);
                    }
                    field("code").as_deref() == Some("code-ok") && field("code_verifier").is_some()
                }
                _ => false,
            };
            if !accepted {
                return json_response(400, &json!({ "error": "invalid_grant" }));
            }
            s.counter += 1;
            s.current_access = s
                .access_override
                .clone()
                .unwrap_or_else(|| format!("access-{}", s.counter));
            s.valid_refresh = format!("refresh-{}", s.counter);
            json_response(
                200,
                &json!({
                    "access_token": s.current_access,
                    "token_type": "Bearer",
                    "expires_in": 600,
                    "refresh_token": s.valid_refresh,
                    "scope": "openid profile offline_access nano.desktop",
                }),
            )
        }
        (Method::POST, "/connect/revoke") => {
            let form: Vec<(String, String)> =
                url::form_urlencoded::parse(&body).into_owned().collect();
            if let Some((_, token)) = form.iter().find(|(k, _)| k == "token") {
                lock().revoked.push(token.clone());
            }
            json_response(200, &json!({}))
        }
        (Method::GET, "/api/desktop/v1/me") if authorized() => {
            let mut me = lock().me.clone().unwrap_or_else(|| server_fixture("me"));
            if let Some(device) = lock().execution_host_device {
                me["device"]["id"] = Value::from(device);
            }
            json_response(200, &me)
        }
        (Method::GET, path) if path.contains("/avatars") => {
            let mut s = lock();
            s.avatar_calls.push((uri, authorization.clone()));
            if authorization != format!("Bearer {}", s.current_access) {
                return error(401, "unauthorized");
            }
            let Some(avatar) = s.avatar.as_mut() else {
                return error(404, "not_found");
            };
            avatar.requested.notify_one();
            if let Some((status, code)) = avatar.refusal {
                return error(status, code);
            }
            if path.ends_with("/avatars") {
                return json_response(200, &avatar.list);
            }
            if path.ends_with("/manifest") {
                return json_response(200, &avatar.manifest);
            }
            if path.ends_with("/media/atlas") {
                let body = match avatar.stream.take() {
                    None => full(avatar.media.clone()),
                    Some(receiver) => {
                        let stream =
                            futures_util::stream::unfold(receiver, |mut receiver| async move {
                                receiver.recv().await.map(|chunk| {
                                    (Ok::<_, Infallible>(Frame::data(chunk)), receiver)
                                })
                            });
                        StreamBody::new(stream).boxed_unsync()
                    }
                };
                let mut response = Response::new(body);
                response.headers_mut().insert(
                    http::header::CONTENT_TYPE,
                    http::HeaderValue::from_static(avatar.mime),
                );
                return response;
            }
            error(404, "not_found")
        }
        (Method::GET, path) if path.ends_with("/entitlements") && authorized() => {
            let mut entitlements = lock().entitlements.clone();
            let workspace = path.split('/').nth(5).unwrap_or_default().to_owned();
            entitlements["workspaceId"] = Value::from(workspace);
            json_response(200, &entitlements)
        }
        (Method::GET, path) if path.ends_with("/usage") && authorized() => {
            let mut usage = server_fixture("usage");
            usage["workspaceId"] = Value::from(path.split('/').nth(5).unwrap_or_default());
            json_response(200, &usage)
        }
        (Method::GET, path) if path.ends_with("/gateway/v1/capabilities") && authorized() => {
            json_response(200, &json!({ "dialects": lock().gateway_dialects }))
        }
        (Method::POST, path)
            if path.ends_with("/gateway/v1/chat/completions")
                || path.ends_with("/gateway/v1/responses") =>
        {
            let answer = {
                let mut s = lock();
                s.gateway_calls.push(GatewayCall {
                    path: path.to_owned(),
                    authorization: authorization.clone(),
                    body,
                    device,
                    session,
                });
                if s.reject_access
                    .as_deref()
                    .is_some_and(|token| authorization == format!("Bearer {token}"))
                    || authorization != format!("Bearer {}", s.current_access)
                {
                    GatewayAnswer::Ready(error(401, "token_expired"))
                } else {
                    gateway_answer(&mut s)
                }
            };
            match answer {
                GatewayAnswer::Ready(response) => response,
                GatewayAnswer::Hang => std::future::pending::<Response<Body>>().await,
            }
        }
        _ => error(401, "unauthorized"),
    }
}

/// An event-stream answer whose body the test feeds through `receiver`.
fn cloud_event_stream(
    receiver: mpsc::UnboundedReceiver<Bytes>,
    length: Option<u64>,
) -> Response<Body> {
    let stream = futures_util::stream::unfold(receiver, |mut receiver| async move {
        receiver
            .recv()
            .await
            .map(|chunk| (Ok::<_, Infallible>(Frame::data(chunk)), receiver))
    });
    let mut response = Response::new(StreamBody::new(stream).boxed_unsync());
    response.headers_mut().insert(
        http::header::CONTENT_TYPE,
        http::HeaderValue::from_static("text/event-stream"),
    );
    if let Some(length) = length {
        response.headers_mut().insert(
            http::header::CONTENT_LENGTH,
            http::HeaderValue::from(length),
        );
    }
    response
}

/// The route under `.../cloud/` of a facade path.
fn cloud_subroute(path: &str) -> &str {
    path.split_once("/cloud/")
        .map(|(_, route)| route)
        .unwrap_or_default()
}

/// The key of a facade route, for holds and the served log.
pub(crate) fn cloud_key(method: &Method, route: &str) -> &'static str {
    let turn_route = |suffix: &str| route.starts_with("chat/turns/") && route.ends_with(suffix);
    match (method, route) {
        (&Method::GET, "context") => "context",
        (&Method::GET, "catalog/agents") => "agents",
        (&Method::GET, "catalog/tasks") => "tasks",
        (&Method::GET, "catalog/schedules") => "schedules",
        (&Method::GET, path)
            if path.starts_with("catalog/agents/") && path.ends_with("/skills") =>
        {
            "skills"
        }
        (&Method::POST, path)
            if path.starts_with("catalog/agents/") && path.ends_with("/chat/stream") =>
        {
            "send"
        }
        (&Method::GET, "business/desk") => "desk",
        (&Method::POST, "business/cases") => "create",
        (&Method::POST, r) if r.starts_with("business/cases/") && r.ends_with("/actions") => {
            "action"
        }
        (&Method::GET, r) if r.starts_with("business/receipts/") => "receipt",
        (&Method::GET, r) if r.starts_with("business/cases/") && r.ends_with("/view") => "view",
        (&Method::GET, r) if r.starts_with("business/cases/") && r.ends_with("/changes") => {
            "changes"
        }
        (&Method::GET, r) if r.starts_with("business/cases/") && r.contains("/sources/") => {
            "sources"
        }
        (&Method::GET, r) if r.starts_with("business/cases/") && r.contains("/files/") => {
            "case_file"
        }
        (&Method::GET, "business/cases") => "cases",
        (&Method::GET, route) if route.starts_with("business/cases/") => "case",
        (&Method::POST, "launch") => "launch",
        (&Method::GET, "sessions") => "sessions",
        (&Method::GET, route) if route.starts_with("sessions/") && route.ends_with("/messages") => {
            "messages"
        }
        (&Method::POST, "chat/stream") => "send",
        (&Method::GET, "chat/turns") => "turns",
        (&Method::GET, _) if turn_route("/events") => "events",
        (&Method::POST, _) if turn_route("/stop") => "stop",
        (&Method::POST, _) if turn_route("/approval") => "approval",
        _ => "other",
    }
}

/// Records a facade request when it arrives and takes the hold of its route.
fn cloud_arrival(state: &Mutex<FakeState>, path: &str, call: &CloudCall) -> Option<CloudHold> {
    let mut s = state.lock().unwrap_or_else(PoisonError::into_inner);
    let cloud = s.cloud.as_mut()?;
    let key = cloud_key(&call.method, cloud_subroute(path));
    cloud.calls.push(call.clone());
    cloud.requested.notify_one();
    cloud.holds.remove(key)
}

/// An answer with this status, content type and body.
fn raw_response(status: u16, content_type: &'static str, body: Bytes) -> Response<Body> {
    let mut response = Response::new(full(body));
    *response.status_mut() = StatusCode::from_u16(status).expect("status");
    response.headers_mut().insert(
        http::header::CONTENT_TYPE,
        http::HeaderValue::from_static(content_type),
    );
    response
}

/// The `clientMessageId` of a send body (empty when missing).
fn client_message_id(body: &[u8]) -> String {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|body| body["clientMessageId"].as_str().map(str::to_owned))
        .unwrap_or_default()
}

/// The fake cloud facade under `/api/desktop/v1/workspaces/{workspaceId}/cloud/`.
fn cloud_route(state: &Mutex<FakeState>, path: &str, call: CloudCall) -> Response<Body> {
    let mut s = state.lock().unwrap_or_else(PoisonError::into_inner);
    let current = format!("Bearer {}", s.current_access);
    let Some(cloud) = s.cloud.as_mut() else {
        return error(404, "not_found");
    };
    let workspace = path.split('/').nth(5).unwrap_or_default().to_owned();
    let route = cloud_subroute(path);
    let method = call.method.clone();
    let key = cloud_key(&method, route);
    if let Some(code) = cloud.refuse_auth {
        return error(401, code);
    }
    if call.authorization != current {
        return error(401, "token_expired");
    }
    if key != "context" {
        // The owner is resolved and compared with the profile the client
        // expects before anything is read or changed.
        let profile = cloud.context["profileId"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        if !crate::cloud::is_profile_id(&call.profile) {
            return error(400, "invalid_request");
        }
        if call.profile != profile {
            return error(409, "profile_changed");
        }
        cloud.served.push((profile, key));
    }
    let fixed = |cloud: &FakeCloud, key: &str| {
        cloud
            .answers
            .get(key)
            .map(|(status, body)| json_response(*status, body))
    };
    let stream = |stream: CloudStream| match stream {
        CloudStream::Body(receiver) => cloud_event_stream(receiver, None),
        CloudStream::Truncated(length, receiver) => cloud_event_stream(receiver, Some(length)),
        CloudStream::Refuse(status, body) => json_response(status, &body),
        CloudStream::Json(value) => json_response(200, &value),
        CloudStream::Raw {
            status,
            content_type,
            body,
            ..
        } => raw_response(status, content_type, body),
        CloudStream::Lost => {
            let mut response = Response::new(full(Bytes::new()));
            response.extensions_mut().insert(DropConnection);
            response
        }
    };
    let turn_route = |suffix: &str| route.starts_with("chat/turns/") && route.ends_with(suffix);
    if key == "send" {
        let next = cloud.streams.pop_front();
        let accepted = match &next {
            None | Some(CloudStream::Refuse(..)) => false,
            Some(CloudStream::Raw { accepted, .. }) => *accepted,
            Some(_) => true,
        };
        let id = client_message_id(&call.body);
        if accepted && !cloud.accepted.contains(&id) {
            cloud.accepted.push(id);
        }
        return next.map_or_else(|| error(500, "internal"), stream);
    }
    match (&method, route) {
        _ if matches!(key, "agents" | "skills" | "tasks" | "schedules") => {
            fixed(cloud, key).unwrap_or_else(|| error(404, "not_found"))
        }
        _ if key == "case_file" => cloud
            .streams
            .pop_front()
            .map_or_else(|| error(404, "case_not_found"), stream),
        _ if matches!(
            key,
            "cases"
                | "case"
                | "launch"
                | "desk"
                | "create"
                | "view"
                | "action"
                | "changes"
                | "sources"
                | "receipt"
        ) =>
        {
            fixed(cloud, key).unwrap_or_else(|| error(404, "case_not_found"))
        }
        (&Method::GET, "context") => fixed(cloud, "context").unwrap_or_else(|| {
            let mut context = cloud.context.clone();
            context["workspaceId"] = Value::from(workspace);
            json_response(200, &context)
        }),
        (&Method::GET, "sessions") => {
            fixed(cloud, "sessions").unwrap_or_else(|| json_response(200, &json!([])))
        }
        (&Method::GET, route) if route.starts_with("sessions/") && route.ends_with("/messages") => {
            fixed(cloud, "messages").unwrap_or_else(|| error(404, "session_not_found"))
        }
        (&Method::GET, "chat/turns") => {
            fixed(cloud, "turns").unwrap_or_else(|| json_response(200, &json!([])))
        }
        (&Method::GET, _) if turn_route("/events") => cloud
            .streams
            .pop_front()
            .map_or_else(|| error(404, "turn_not_found"), stream),
        (&Method::POST, _) if turn_route("/stop") => {
            fixed(cloud, "stop").unwrap_or_else(|| error(404, "turn_not_found"))
        }
        (&Method::POST, _) if turn_route("/approval") => {
            fixed(cloud, "approval").unwrap_or_else(|| error(404, "turn_not_found"))
        }
        _ => error(404, "not_found"),
    }
}
