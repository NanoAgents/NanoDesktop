//! A synthetic rich facade for the host tests (tests only): the context read
//! and every route of `NANO_CLOUD_RICH_ROUTES_V1` under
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

use crate::testing::CloudHold;

/// One request the rich facade received.
#[derive(Debug, Clone)]
pub(crate) struct RichCall {
    /// The route key, which names the method too ([`key`]).
    pub(crate) key: &'static str,
    /// The path under `/cloud/`.
    pub(crate) route: String,
    pub(crate) query: String,
    /// `X-Nano-Cloud-Profile` (empty when missing).
    pub(crate) profile: String,
    pub(crate) content_type: String,
    pub(crate) body: Bytes,
}

/// How the facade answers one request of a route.
pub(crate) enum Scripted {
    Json(u16, Value),
    /// Any status, content type and body.
    Raw(u16, &'static str, Bytes),
    /// `204 No Content`.
    NoContent,
    /// The request is read, then the connection closes without an answer
    /// (a lost answer: the facade may have acted).
    Lost,
}

pub(crate) struct RichFakeState {
    /// The context answer; `workspaceId` becomes the requested workspace and
    /// `profileId` is the server's current profile of the account.
    pub(crate) context: Value,
    pub(crate) scripts: HashMap<&'static str, VecDeque<Scripted>>,
    pub(crate) calls: Vec<RichCall>,
    /// One hold per route key, taken by the next request of that route once
    /// the facade accepted it under the current profile.
    pub(crate) holds: HashMap<&'static str, CloudHold>,
}

impl RichFakeState {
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
    pub(crate) fn calls_to(&self, key: &str) -> Vec<RichCall> {
        self.calls
            .iter()
            .filter(|call| call.key == key)
            .cloned()
            .collect()
    }

    /// How many requests other than the context read arrived.
    pub(crate) fn family_calls(&self) -> usize {
        self.calls
            .iter()
            .filter(|call| call.key != "context")
            .count()
    }
}

pub(crate) struct RichFake {
    pub(crate) origin: String,
    state: Arc<Mutex<RichFakeState>>,
    _shutdown: oneshot::Sender<()>,
}

impl RichFake {
    pub(crate) async fn start(context: Value) -> Self {
        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .await
            .expect("bind rich fake");
        let port = listener.local_addr().expect("addr").port();
        let state = Arc::new(Mutex::new(RichFakeState {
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

    pub(crate) fn state(&self) -> MutexGuard<'_, RichFakeState> {
        lock(&self.state)
    }
}

fn lock(state: &Mutex<RichFakeState>) -> MutexGuard<'_, RichFakeState> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The route key of a path under `/cloud/`.
pub(crate) fn key(method: &Method, route: &str) -> &'static str {
    let segments: Vec<&str> = route.split('/').collect();
    match (method, segments.as_slice()) {
        (&Method::GET, ["context"]) => "context",
        (&Method::GET, ["chat", "policy"]) => "policy",
        (&Method::POST, ["chat", "turns", _, "steer"]) => "steer",
        (&Method::POST, ["sessions", "search"]) => "search",
        (&Method::DELETE, ["sessions", _]) => "delete",
        (&Method::POST, ["sessions", _, "branch"]) => "branch",
        (&Method::GET, ["sessions", _, "messages"]) => "messages",
        (&Method::GET, ["sub-sessions"]) => "linked",
        (&Method::POST, ["sub-sessions", _, "accept"]) => "accept",
        (&Method::POST, ["sub-sessions", _, "dismiss"]) => "dismiss",
        (&Method::POST, ["sub-sessions", _, "stop"]) => "stop",
        (&Method::POST, ["chat", "uploads", "sessions"]) => "start",
        (&Method::GET, ["chat", "uploads", "sessions", _]) => "state",
        (&Method::PUT, ["chat", "uploads", "sessions", _]) => "chunk",
        (&Method::DELETE, ["chat", "uploads", "sessions", _]) => "cancel",
        (&Method::POST, ["chat", "uploads"]) => "whole",
        (&Method::POST, ["chat", "with-attachments"]) => "send",
        (&Method::POST, ["catalog", "agents", _, "chat", "with-attachments"]) => "send",
        (&Method::GET, ["files", _]) => "file",
        _ => "other",
    }
}

fn full(status: u16, content_type: Option<&'static str>, body: Bytes) -> Response<Full<Bytes>> {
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
    state: &Mutex<RichFakeState>,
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
        s.calls.push(RichCall {
            key,
            route,
            query,
            profile: profile.clone(),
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
    match lock(state)
        .scripts
        .get_mut(key)
        .and_then(VecDeque::pop_front)
    {
        Some(Scripted::Json(status, value)) => Ok(json_response(status, &value)),
        Some(Scripted::Raw(status, content_type, body)) => {
            Ok(full(status, Some(content_type), body))
        }
        Some(Scripted::NoContent) => Ok(full(204, None, Bytes::new())),
        Some(Scripted::Lost) => Err(std::io::Error::other("synthetic lost answer")),
        None => Ok(json_response(404, &error_body("not_found"))),
    }
}
