//! The typed forwarding seam between the graphs family and the cloud
//! location's custody (`NanoCloud`). The family never authorizes: it asks
//! the gate to admit a fence for its family pair, forwards exactly one
//! facade request per command through the admission, and asks whether the
//! admission still holds when the answer arrives.

use std::future::Future;

use serde_json::Value;

use crate::cloud::{NanoCloudErrorCodeV1, NanoCloudHostFenceV1};

/// The method of a facade route the host sends. The owner's `DELETE` of a
/// draft is not among them: a native client deletes nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GraphMethod {
    Get,
    Put,
    Post,
}

impl GraphMethod {
    /// The method's name as the fixtures spell it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Get => "GET",
            Self::Put => "PUT",
            Self::Post => "POST",
        }
    }
}

/// What a success status of a request carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GraphBody {
    /// One JSON document, read within the host's existing cap for account
    /// documents (`MAX_API_BODY`).
    Json,
    /// The stored draft document itself (`GET graphs/{draftId}`): UTF-8
    /// text read within [`super::NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT`], the
    /// owner's existing request limit, with its revision in
    /// [`super::NANO_CLOUD_GRAPHS_REVISION_HEADER`]. Never parsed by the host.
    Document,
}

/// One request of `NANO_CLOUD_GRAPHS_ROUTES_V1`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GraphRequest {
    pub method: GraphMethod,
    /// Path segments under `.../workspaces/{workspaceId}/cloud/`, each one
    /// segment: the gate percent-encodes it as one (`NanoConfig::api_url`).
    pub path: Vec<String>,
    /// Query pairs in order; the gate encodes them.
    pub query: Vec<(&'static str, String)>,
    /// The JSON body of a `PUT` or `POST`, sent as exactly
    /// `serde_json::to_vec(body)` ([`Self::body_len`] bytes).
    pub body: Option<Value>,
    /// What a success status carries.
    pub expects: GraphBody,
}

impl GraphRequest {
    pub(crate) fn get<const N: usize>(path: [&str; N]) -> Self {
        Self::new(GraphMethod::Get, path, None)
    }

    pub(crate) fn new<const N: usize>(
        method: GraphMethod,
        path: [&str; N],
        body: Option<Value>,
    ) -> Self {
        Self {
            method,
            path: path.iter().map(|segment| (*segment).to_owned()).collect(),
            query: Vec::new(),
            body,
            expects: GraphBody::Json,
        }
    }

    pub(crate) fn with_query(mut self, name: &'static str, value: String) -> Self {
        self.query.push((name, value));
        self
    }

    /// A success status carries the stored document, not JSON.
    pub(crate) const fn document(mut self) -> Self {
        self.expects = GraphBody::Document;
        self
    }

    /// The exact length of the body the gate sends for this request
    /// (`serde_json::to_vec(body)`, the bytes `RequestBuilder::json` would
    /// send), counted without building it; `0` without a body.
    #[must_use]
    pub fn body_len(&self) -> usize {
        let Some(body) = &self.body else { return 0 };
        let mut counted = Counted(0);
        // A `Value` always serializes and `Counted` never fails; were either to,
        // the body counts as unbounded and the request is never sent.
        serde_json::to_writer(&mut counted, body).map_or(usize::MAX, |()| counted.0)
    }

    /// Whether both bodies of this request stay within the host's cap for
    /// account documents (`MAX_API_BODY`): such a request keeps the existing
    /// API deadline. A stored document, or a request larger than that cap, is
    /// a transfer: only the client's connect and read timeouts apply.
    #[must_use]
    pub fn is_small(&self) -> bool {
        self.expects == GraphBody::Json && self.body_len() <= crate::net::MAX_API_BODY
    }
}

/// A writer that only counts what it is given.
struct Counted(usize);

impl std::io::Write for Counted {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0 = self.0.saturating_add(bytes.len());
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// What the facade answered to one request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GraphReply {
    /// A success status of a [`GraphBody::Json`] request with its body: one
    /// JSON document, as bytes, so a number keeps the exact text the server
    /// wrote (a run's confirmed credits) until the family reads it.
    Answered(Vec<u8>),
    /// A success status of a [`GraphBody::Document`] request: the body as
    /// text and the revision header as sent (`None` when absent).
    Document {
        revision: Option<String>,
        text: String,
    },
    /// A success status whose body could not be read as it was expected (not
    /// one JSON document, not UTF-8, or beyond its bound): the request
    /// reached the server, so an effect's outcome is unknown.
    Unreadable,
    /// An error status with its body, read within the host's existing error
    /// cap (an unreadable body is empty).
    Refused { status: u16, body: Vec<u8> },
}

/// What the graphs family needs from the cloud location, and nothing more.
///
/// Implemented by `NanoCloud` (root wiring in `cloud.rs`, over its private
/// `admit_family`); tests implement it with a scripted gate. The contract of
/// an implementation:
///
/// - [`GraphGate::admit`] performs the location's own admission with the
///   family pair (`NANO_CLOUD_GRAPHS_FAMILY_ID`/`_VERSION`): `safe-mode` in
///   safe mode; `stale-fence` unless `fence` is the current location and
///   account generation in the custody it was read under; then
///   `feature-unavailable` unless the location's normalized set of
///   implemented-and-declared family pairs holds the pair, checked under the
///   same lock. It makes no request and keeps no state of its own.
/// - [`GraphGate::send`] makes exactly one authorized request of the
///   admission's account generation (`NanoAccount::send_authorized`: one
///   refresh and retry on `401`), naming the admission's profile in
///   `X-Nano-Cloud-Profile`, with `Accept: application/json`, the body as
///   [`GraphRequest::body`] says (`Content-Type: application/json`) and the
///   existing API deadline only when [`GraphRequest::is_small`]. A success
///   body is read as [`GraphRequest::expects`] says: one JSON document within
///   `MAX_API_BODY` ([`GraphReply::Answered`]), or the stored document's
///   UTF-8 text within [`super::NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT`] with
///   its revision header ([`GraphReply::Document`]); anything else is
///   [`GraphReply::Unreadable`], a body that broke off `offline`. An account
///   failure is its cloud code (`NanoCloudErrorCodeV1::from_account`);
///   `offline` means the request may have been sent. It never retries,
///   classifies or interprets an answer.
/// - [`GraphGate::holds`] is the location's own custody check of an
///   admission (account custody and location epoch unchanged).
/// - [`GraphGate::end_location`] ends the admission's location if it is
///   still current: the server answered `409 profile_changed`.
pub trait GraphGate: Send + Sync {
    /// An admission of one command; opaque to the graphs family.
    type Admission: Send + Sync;

    /// # Errors
    /// The location's refusal; no request was made.
    fn admit(&self, fence: &NanoCloudHostFenceV1) -> Result<Self::Admission, NanoCloudErrorCodeV1>;

    /// One request under `admission`.
    fn send(
        &self,
        admission: &Self::Admission,
        request: GraphRequest,
    ) -> impl Future<Output = Result<GraphReply, NanoCloudErrorCodeV1>> + Send;

    fn holds(&self, admission: &Self::Admission) -> bool;

    fn end_location(&self, admission: &Self::Admission);
}
