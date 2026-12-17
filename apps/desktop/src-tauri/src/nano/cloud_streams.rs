//! The host's open cloud turn streams (ADR-084, `contracts/nano-cloud-v1.ts`):
//! the registry behind `nano_cloud_close_stream_v1` and the pump that delivers
//! each stream's frames as `piui://nano-cloud-v1` events.
//!
//! # Reader lifetime
//!
//! A stream is registered when `nano_cloud_send_v1` or
//! `nano_cloud_turn_events_v1` answers `streaming`, before that answer is
//! returned, and leaves the registry exactly once:
//!
//! - with its end frame (`complete`, `failed`, `ended`, `interrupted`,
//!   `protocol-error`, or `revoked` once its account generation, workspace or
//!   cloud location ended), or
//! - by `nano_cloud_close_stream_v1`, which detaches the reader without any
//!   server request and delivers the `closed` end frame. The server turn
//!   continues; only an explicit `nano_cloud_turn_events_v1` resumes it.
//!
//! A replaced document relinquishes all its readers, including late opens.
//! Every stream of a live document delivers exactly one end frame. Nothing here reconnects,
//! retries, resends or replays: every end is reported and the WebView decides.
//!
//! The pump always waits in [`TurnStream::next`] (except while it hands one
//! frame to the emitter), so an open stream is never held idle: the library's
//! reader wakes on every account status or location change and drops the
//! upstream response before it delivers anything more. Nothing is buffered
//! here; a frame is emitted as soon as the reader yields it.
//!
//! # What this does not bound
//!
//! `piui://nano-cloud-v1` is a push channel. Emitting an event does not wait
//! for the WebView to handle it, so the pump pulls the next frame at once: the
//! pull-based reader bounds what the host holds (the frames of one chunk), not
//! what the WebView has yet to handle, which only the server's own pace
//! bounds. A bound needs a pull or acknowledgement command in the contract;
//! none is invented here.
//!
//! The command answer and the stream's events travel separately (Tauri answers
//! a command over its IPC protocol and delivers events by script evaluation),
//! so the WebView may handle a stream's first events before the `streaming`
//! answer that names its `streamId`. The host registers a stream before its
//! answer exists and emits only after that, but it cannot order the two
//! deliveries.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use piui_nano::cloud::{NanoCloudHostFenceV1, NanoCloudStreamEventV1, StreamFrame, TurnStream};
use tokio::sync::oneshot;

/// One open stream as the registry drives it: a [`TurnStream`] of
/// `piui-nano`, or a scripted stream in tests.
pub(crate) trait CloudFrames: Send + 'static {
    /// The host-issued stream id.
    fn id(&self) -> &str;
    /// The fence that opened the stream.
    fn fence(&self) -> &NanoCloudHostFenceV1;
    /// The next frame; `None` after the end frame.
    fn next(&mut self) -> impl Future<Output = Option<NanoCloudStreamEventV1>> + Send;
    /// Drops the upstream response without a request; the `closed` end frame,
    /// or `None` when the stream had already ended.
    fn close(self) -> Option<NanoCloudStreamEventV1>;
}

impl CloudFrames for TurnStream {
    fn id(&self) -> &str {
        TurnStream::id(self)
    }

    fn fence(&self) -> &NanoCloudHostFenceV1 {
        TurnStream::fence(self)
    }

    fn next(&mut self) -> impl Future<Output = Option<NanoCloudStreamEventV1>> + Send {
        TurnStream::next(self)
    }

    fn close(self) -> Option<NanoCloudStreamEventV1> {
        TurnStream::close(self)
    }
}

/// An open stream: the fence that opened it and the way to detach its pump.
struct Open {
    fence: NanoCloudHostFenceV1,
    /// Sending or dropping it detaches the pump.
    detach: oneshot::Sender<()>,
}

/// The open streams by stream id. Cheap to clone; every clone is the same
/// registry.
#[derive(Clone, Default)]
pub(crate) struct CloudStreams {
    open: Arc<Mutex<Registry>>,
}

#[derive(Default)]
struct Registry {
    document: Arc<()>,
    streams: HashMap<String, Open>,
}

impl CloudStreams {
    fn lock(&self) -> MutexGuard<'_, Registry> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Capture before awaiting a send or reconnect. A late reply belongs to
    /// the old document even when the account and location are unchanged.
    pub(crate) fn document(&self) -> Arc<()> {
        Arc::clone(&self.lock().document)
    }

    pub(crate) fn release_document(&self) -> usize {
        let mut registry = self.lock();
        registry.document = Arc::new(());
        let count = registry.streams.len();
        registry.streams.clear(); // Dropping the senders detaches the pumps.
        count
    }

    #[cfg(test)]
    pub(crate) fn start<S, E>(&self, stream: S, emit: E)
    where
        S: CloudFrames,
        E: Fn(&NanoCloudStreamEventV1) + Send + 'static,
    {
        self.start_for(self.document(), stream, emit);
    }

    /// Registers `stream` and starts handing its frames to `emit`, in order,
    /// on the current Tokio runtime (an async command's). The stream is
    /// registered before this returns, so it can be closed as soon as its
    /// answer is known.
    pub(crate) fn start_for<S, E>(&self, document: Arc<()>, stream: S, emit: E)
    where
        S: CloudFrames,
        E: Fn(&NanoCloudStreamEventV1) + Send + 'static,
    {
        let (detach, detached) = oneshot::channel();
        let id = stream.id().to_owned();
        let mut registry = self.lock();
        if !Arc::ptr_eq(&registry.document, &document) {
            return;
        }
        registry.streams.insert(
            id.clone(),
            Open {
                fence: stream.fence().clone(),
                detach,
            },
        );
        drop(registry);
        let readers = self.clone();
        tokio::spawn(pump(self.clone(), id, stream, detached, move |event| {
            if Arc::ptr_eq(&readers.document(), &document) {
                emit(event);
            }
        }));
    }

    /// `nano_cloud_close_stream_v1`: detaches the open stream `id` when it
    /// was opened under `fence`. `false` when no such stream is open.
    pub(crate) fn close(&self, id: &str, fence: &NanoCloudHostFenceV1) -> bool {
        let mut registry = self.lock();
        let open = &mut registry.streams;
        if open.get(id).is_none_or(|stream| &stream.fence != fence) {
            return false;
        }
        let Some(stream) = open.remove(id) else {
            return false;
        };
        // A pump that already holds its own end frame never sees the signal;
        // that end frame is then the stream's last.
        let _ = stream.detach.send(());
        true
    }

    /// How many streams are open.
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.lock().streams.len()
    }

    /// Whether the stream `id` is open.
    #[cfg(test)]
    pub(crate) fn is_open(&self, id: &str) -> bool {
        self.lock().streams.contains_key(id)
    }
}

/// Delivers one stream until its end frame or a detach.
async fn pump<S, E>(
    streams: CloudStreams,
    id: String,
    mut stream: S,
    mut detached: oneshot::Receiver<()>,
    emit: E,
) where
    S: CloudFrames,
    E: Fn(&NanoCloudStreamEventV1),
{
    loop {
        // A detach that is already waiting wins over the next frame.
        let step = tokio::select! {
            biased;
            _ = &mut detached => None,
            next = stream.next() => Some(next),
        };
        let Some(next) = step else {
            // Detached: the entry is gone, the upstream response is dropped
            // without a request and the server turn continues.
            if let Some(end) = stream.close() {
                emit(&end);
            }
            return;
        };
        let last = next
            .as_ref()
            .is_none_or(|event| matches!(event.frame, StreamFrame::End { .. }));
        if last {
            // Leave the registry before the end frame is visible, so a close
            // that follows it answers `closed: false`.
            streams.lock().streams.remove(&id);
        }
        if let Some(event) = next {
            emit(&event);
        }
        if last {
            return;
        }
    }
}
