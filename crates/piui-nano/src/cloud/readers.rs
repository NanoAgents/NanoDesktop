//! The consumer-driven stream transport of the cloud conversations family
//! (ADR-084 decision 10, `contracts/nano-cloud-v2.ts`): the v2 answers and
//! the host's readers of open turn streams.
//!
//! # Readers
//!
//! A `streaming` answer of [`NanoCloud::send_v2`] or
//! [`NanoCloud::turn_events_v2`] names a reader that was registered before
//! the answer existed. A reader is one task that owns one [`TurnStream`] and
//! pulls from it only for an outstanding read, so it never reads ahead: the
//! host holds at most the frames of one chunk per stream, the WebView
//! receives exactly the frame it asked for, and nothing is delivered unasked
//! (no frame can arrive before the answer that names its stream). At most
//! one read per stream is outstanding; another one is refused with
//! `read-pending` and reads nothing.
//!
//! A reader leaves the registry exactly once and keeps no record, so nothing
//! accumulates and a later read answers `not-open`:
//! - with its end frame, before that frame is answered;
//! - by close ([`NanoCloud::close_stream_v2`]), which makes no server
//!   request: the server turn continues and only an explicit reconnect
//!   resumes it. An outstanding read answers the `closed` end frame;
//! - when a read is cancelled before it took its answer: the frame is lost
//!   to the consumer, so the reader must not go on. That holds both while
//!   its frame is still being read and after the reader's task already
//!   handed the frame over to a read that never resumed to take it; the
//!   read's own drop guard retires the reader in either case;
//! - unasked, when its custody ended while no read was outstanding
//!   ([`TurnStream`]: an account, workspace, entitlement or location change,
//!   also one that changed back, or an account that is not signed in). An
//!   idle reader therefore never holds its upstream response past its
//!   custody. An outstanding read is woken by the same change instead and
//!   answers the `revoked` end;
//! - by release ([`NanoCloud::release_readers`]), when the document that
//!   opened it was replaced. A command that started before a release
//!   registers no reader: its `streaming` outcome becomes `interrupted`, the
//!   unknown outcome, because no reader exists to name.
//!
//! Every leave drops the stream, which cuts its upstream request. The task
//! of a reader holds the registry weakly, so dropping the cloud client ends
//! every reader.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

use serde::{Deserialize, Serialize, Serializer};
use tokio::sync::{mpsc, oneshot};

#[cfg(doc)]
use super::NanoCloud;
use super::stream::{Binding, ChunkSource, Reader};
use super::{
    AccountBinding, NanoCloudErrorCodeV1, NanoCloudErrorV1, NanoCloudHostFenceV1,
    NanoCloudSendOutcomeV1, NanoCloudTurnEventsOutcomeV1, StreamFrame, TurnStream,
};

// ---------------------------------------------------------------------------
// The v2 wire
// ---------------------------------------------------------------------------

/// `NANO_CLOUD_STREAM_PROTOCOL`: the literal `protocol: 2`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct NanoCloudStreamProtocolV2;

impl Serialize for NanoCloudStreamProtocolV2 {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_u8(2)
    }
}

/// `NanoCloudReadStreamRequestV2`: the next frame of a stream this fence
/// opened.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudReadStreamRequestV2 {
    pub fence: NanoCloudHostFenceV1,
    pub stream_id: String,
}

/// `NanoCloudCloseStreamRequestV1`, also the request of
/// `nano_cloud_close_stream_v2`: host-local, it makes no server request.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudCloseStreamRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub stream_id: String,
}

/// `NanoCloudSendAnswerV2`: the outcomes of `nano_cloud_send_v1` with
/// `protocol: 2`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudSendAnswerV2 {
    pub protocol: NanoCloudStreamProtocolV2,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudSendOutcomeV1,
}

/// `NanoCloudTurnEventsAnswerV2`: the outcomes of
/// `nano_cloud_turn_events_v1` with `protocol: 2`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudTurnEventsAnswerV2 {
    pub protocol: NanoCloudStreamProtocolV2,
    pub fence: NanoCloudHostFenceV1,
    #[serde(flatten)]
    pub outcome: NanoCloudTurnEventsOutcomeV1,
}

/// The outcome of `nano_cloud_read_stream_v2`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "outcome",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NanoCloudReadOutcomeV2 {
    /// The next frame. After an `end` frame the reader is gone.
    Frame {
        turn_id: String,
        frame: Box<StreamFrame>,
    },
    /// No reader of this id was opened under this fence, or it left.
    NotOpen,
}

/// `NanoCloudReadStreamAnswerV2`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudReadStreamAnswerV2 {
    pub protocol: NanoCloudStreamProtocolV2,
    pub fence: NanoCloudHostFenceV1,
    pub stream_id: String,
    #[serde(flatten)]
    pub outcome: NanoCloudReadOutcomeV2,
}

/// `NanoCloudCloseStreamAnswerV2`. `closed` is false when no such reader was
/// open under this fence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudCloseStreamAnswerV2 {
    pub protocol: NanoCloudStreamProtocolV2,
    pub fence: NanoCloudHostFenceV1,
    pub closed: bool,
}

/// `NanoCloudErrorCodeV2`: the v1 codes and `read-pending`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NanoCloudErrorCodeV2 {
    V1(NanoCloudErrorCodeV1),
    /// A read while another read of the same stream has not been answered.
    /// Nothing was read; the outstanding read still answers.
    ReadPending,
}

impl NanoCloudErrorCodeV2 {
    /// The wire name of [`NanoCloudErrorCodeV2::ReadPending`].
    pub const READ_PENDING: &'static str = "read-pending";
}

impl Serialize for NanoCloudErrorCodeV2 {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::V1(code) => code.serialize(serializer),
            Self::ReadPending => serializer.serialize_str(Self::READ_PENDING),
        }
    }
}

/// A refused v2 command: `{ "code": ... }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
pub struct NanoCloudErrorV2 {
    pub code: NanoCloudErrorCodeV2,
}

impl From<NanoCloudErrorCodeV2> for NanoCloudErrorV2 {
    fn from(code: NanoCloudErrorCodeV2) -> Self {
        Self { code }
    }
}

impl From<NanoCloudErrorCodeV1> for NanoCloudErrorV2 {
    fn from(code: NanoCloudErrorCodeV1) -> Self {
        Self {
            code: NanoCloudErrorCodeV2::V1(code),
        }
    }
}

impl From<NanoCloudErrorV1> for NanoCloudErrorV2 {
    fn from(error: NanoCloudErrorV1) -> Self {
        error.code.into()
    }
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

/// Where the reader's task hands the frame of the outstanding read.
type Delivery = oneshot::Sender<StreamFrame>;

/// What a reader's task owns: a started stream reader and what names it.
pub(crate) struct Opened<S, B> {
    pub(crate) id: String,
    /// The fence that opened the stream.
    pub(crate) fence: NanoCloudHostFenceV1,
    pub(crate) turn_id: String,
    /// Past its turn frame.
    pub(crate) reader: Reader<S, B>,
}

impl From<TurnStream> for Opened<reqwest::Response, AccountBinding> {
    fn from(stream: TurnStream) -> Self {
        Self {
            id: stream.id,
            fence: stream.fence,
            turn_id: stream.turn_id,
            reader: stream.reader,
        }
    }
}

/// An open reader.
struct Entry {
    /// The fence that opened the stream; only it reads or closes it.
    fence: NanoCloudHostFenceV1,
    turn_id: String,
    /// Hands the outstanding read to the reader's task. Capacity one: there
    /// is never more than one.
    reads: mpsc::Sender<Delivery>,
    /// A read has not been answered yet.
    pending: bool,
    /// Sent by close; dropped by release and whenever the entry leaves
    /// otherwise. The task ends either way.
    close: oneshot::Sender<()>,
}

#[derive(Default)]
struct Registry {
    open: HashMap<String, Entry>,
    /// Bumped by every release; a reader opened by a command that started
    /// before it is not registered.
    document: u64,
}

fn lock(registry: &Mutex<Registry>) -> MutexGuard<'_, Registry> {
    registry.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The outcome of a read the registry answered.
pub(crate) enum Read {
    Frame {
        turn_id: String,
        frame: Box<StreamFrame>,
    },
    NotOpen,
    /// Another read of the stream is outstanding.
    Pending,
}

/// The host's open v2 readers. Cheap to clone; every clone is the same
/// registry.
#[derive(Clone, Default)]
pub(crate) struct Readers {
    registry: Arc<Mutex<Registry>>,
}

impl Readers {
    fn lock(&self) -> MutexGuard<'_, Registry> {
        lock(&self.registry)
    }

    /// The document generation a command starts under (see [`Self::open`]).
    pub(crate) fn document(&self) -> u64 {
        self.lock().document
    }

    /// Registers `stream` and starts its reader on the current Tokio
    /// runtime, unless a release happened since `document`: the stream is
    /// then dropped, which cuts its upstream request. Whether it was
    /// registered.
    pub(crate) fn open<S, B>(&self, stream: Opened<S, B>, document: u64) -> bool
    where
        S: ChunkSource + 'static,
        B: Binding + 'static,
    {
        let (reads, received) = mpsc::channel(1);
        let (close, closed) = oneshot::channel();
        {
            let mut registry = self.lock();
            if registry.document != document {
                return false;
            }
            registry.open.insert(
                stream.id.clone(),
                Entry {
                    fence: stream.fence.clone(),
                    turn_id: stream.turn_id.clone(),
                    reads,
                    pending: false,
                    close,
                },
            );
        }
        tokio::spawn(run(
            Arc::downgrade(&self.registry),
            stream.id,
            stream.reader,
            received,
            closed,
        ));
        true
    }

    /// The next frame of the reader `id` opened under `fence`, read for this
    /// read only.
    pub(crate) async fn read(&self, id: &str, fence: &NanoCloudHostFenceV1) -> Read {
        let (delivery, delivered) = oneshot::channel();
        let turn_id = {
            let mut registry = self.lock();
            let Some(entry) = registry
                .open
                .get_mut(id)
                .filter(|entry| entry.fence == *fence)
            else {
                return Read::NotOpen;
            };
            if entry.pending {
                return Read::Pending;
            }
            // No read is outstanding, so the channel has room; it refuses
            // only when the task already ended.
            if entry.reads.try_send(delivery).is_err() {
                return Read::NotOpen;
            }
            entry.pending = true;
            entry.turn_id.clone()
        };
        let outstanding = Outstanding {
            registry: &self.registry,
            id,
            answered: false,
        };
        let frame = delivered.await;
        outstanding.answered();
        match frame {
            Ok(frame) => Read::Frame {
                turn_id,
                frame: Box::new(frame),
            },
            // The reader left without a frame for this read.
            Err(_) => Read::NotOpen,
        }
    }

    /// Removes the reader `id` opened under `fence`; an outstanding read
    /// answers the `closed` end frame. Whether such a reader was open.
    pub(crate) fn close(&self, id: &str, fence: &NanoCloudHostFenceV1) -> bool {
        let entry = {
            let mut registry = self.lock();
            if registry
                .open
                .get(id)
                .is_none_or(|entry| entry.fence != *fence)
            {
                return false;
            }
            registry.open.remove(id)
        };
        entry.is_some_and(|entry| {
            // A task that already holds its own end frame never sees the
            // signal; that end frame is then the stream's last.
            let _ = entry.close.send(());
            true
        })
    }

    /// Removes every reader: the document that opened them was replaced.
    /// Commands that started before register none. How many left.
    pub(crate) fn release(&self) -> usize {
        let open = {
            let mut registry = self.lock();
            registry.document += 1;
            std::mem::take(&mut registry.open)
        };
        // Dropping the entries drops their close signals: every task ends,
        // and an outstanding read answers `not-open`.
        open.len()
    }

    /// How many readers are open.
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.lock().open.len()
    }
}

/// The outstanding read of one reader while its future waits for the answer.
///
/// Answered, it lets the next read of the stream follow. Dropped before that
/// (the read was cancelled), it retires the reader: its task may already have
/// handed the frame over, and that frame is then lost to the consumer, so the
/// reader must not go on. Removing the entry drops its close signal and its
/// read channel; the task then ends and drops the stream, which cuts its
/// upstream request. Ids are never reused, so the entry is always this
/// reader's.
struct Outstanding<'a> {
    registry: &'a Mutex<Registry>,
    id: &'a str,
    answered: bool,
}

impl Outstanding<'_> {
    /// The read resumed with its answer.
    fn answered(mut self) {
        self.answered = true;
    }
}

impl Drop for Outstanding<'_> {
    fn drop(&mut self) {
        let mut registry = lock(self.registry);
        if self.answered {
            // A reader that left (its end frame, a close, a release) has no
            // entry any more.
            if let Some(entry) = registry.open.get_mut(self.id) {
                entry.pending = false;
            }
            return;
        }
        let entry = registry.open.remove(self.id);
        drop(registry);
        drop(entry);
    }
}

/// What woke an idle reader.
enum Idle {
    Read(Delivery),
    /// Closed (`true`) or released (`false`): the entry is gone.
    Gone(bool),
    /// Its custody ended while no read was outstanding.
    Unbound,
}

/// What ended the wait for the frame of an outstanding read.
enum Pulled {
    Frame(Option<StreamFrame>),
    /// Closed (`true`) or released (`false`): the entry is gone.
    Gone(bool),
    /// The read was cancelled: nobody takes the frame.
    Cancelled,
}

/// One reader: reads `reader` for each outstanding read until it leaves.
async fn run<S: ChunkSource, B: Binding>(
    registry: Weak<Mutex<Registry>>,
    id: String,
    mut reader: Reader<S, B>,
    mut reads: mpsc::Receiver<Delivery>,
    mut closed: oneshot::Receiver<()>,
) {
    // A close or release removed the entry already; any other end removes it
    // here. Ids are never reused, so this is always this reader's entry.
    let leave = || {
        if let Some(registry) = registry.upgrade() {
            lock(&registry).open.remove(&id);
        }
    };
    loop {
        let idle = tokio::select! {
            biased;
            closing = &mut closed => Idle::Gone(closing.is_ok()),
            read = reads.recv() => read.map_or(Idle::Gone(false), Idle::Read),
            () = reader.unbound() => Idle::Unbound,
        };
        let mut delivery = match idle {
            Idle::Read(delivery) => delivery,
            Idle::Gone(by_close) => {
                // A read handed over just before the close is outstanding
                // too: it answers the `closed` end.
                if by_close
                    && let Ok(delivery) = reads.try_recv()
                    && let Some(end) = reader.close()
                {
                    let _ = delivery.send(end);
                }
                return;
            }
            Idle::Unbound => return leave(),
        };
        let pulled = tokio::select! {
            biased;
            closing = &mut closed => Pulled::Gone(closing.is_ok()),
            () = delivery.closed() => Pulled::Cancelled,
            frame = reader.pull() => Pulled::Frame(frame),
        };
        let frame = match pulled {
            Pulled::Frame(Some(frame)) => frame,
            // `None` follows the end frame, after which the reader is gone.
            Pulled::Frame(None) | Pulled::Cancelled => return leave(),
            Pulled::Gone(by_close) => {
                if by_close && let Some(end) = reader.close() {
                    let _ = delivery.send(end);
                }
                return;
            }
        };
        let last = matches!(frame, StreamFrame::End { .. });
        if last {
            // Leave before the end frame is answered, so a read after it
            // answers `not-open`.
            leave();
        }
        if delivery.send(frame).is_err() {
            // The read was cancelled as its frame was ready: the consumer
            // misses it, so the reader must not go on.
            return leave();
        }
        if last {
            return;
        }
    }
}
