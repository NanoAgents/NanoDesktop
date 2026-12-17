//! The pull-based reader of one turn stream.
//!
//! Nothing runs in the background: bytes are read from the source only when
//! the consumer asks for the next frame and no decoded frame is waiting, so a
//! slow consumer holds at most the frames of the last chunk and the server's
//! own back pressure does the rest. Every step first asks its [`Binding`]
//! whether the stream may still deliver; when it may not, the source is
//! dropped (which cuts the upstream request) and the stream ends with
//! `revoked` before anything already read is delivered. While a pull waits
//! for bytes the reader also wakes on every binding change, so a revocation
//! cuts a silent stream at once — for a pending pull only. Between pulls
//! nothing runs: an idle reader holds its source until the next pull or until
//! it is dropped, so its owner must keep a pull pending, or wait for
//! [`Reader::unbound`] and drop it then.
//!
//! An end without the turn's outcome (`ended`: the body ended cleanly before
//! `complete`; `interrupted`: the transport failed) is reported only after
//! the source was dropped and the binding checked its custody once
//! ([`Binding::revalidate`]): when that check ended the custody, the end is
//! `revoked`. Nothing the stream carried takes part in that decision.
//!
//! The reader never reconnects, retries or resends: every end is reported and
//! the consumer decides.

use std::collections::VecDeque;
use std::future::Future;

use bytes::Bytes;

use super::cursor::{CursorStep, TurnCursor, TurnStart};
use super::sse::{SseDecoder, SseError, SseFrame};
use super::wire::{JournalEvent, ProtocolProblem, StreamEnd, StreamFrame};

/// The body of a turn stream.
pub(crate) trait ChunkSource: Send {
    /// The next chunk; `Ok(None)` at the clean end, `Err(())` when the
    /// transport failed (reset, truncated body, the client's read timeout).
    fn next_chunk(&mut self) -> impl Future<Output = Result<Option<Bytes>, ()>> + Send;
}

impl ChunkSource for reqwest::Response {
    async fn next_chunk(&mut self) -> Result<Option<Bytes>, ()> {
        self.chunk().await.map_err(|_| ())
    }
}

/// What a stream is bound to (the custody of its admission).
pub(crate) trait Binding: Send {
    /// Whether the stream may still deliver. The first `false` ends the
    /// stream (the account binding compares epochs, which never come back).
    fn current(&self) -> bool;
    /// Completes when [`Binding::current`] may have changed. Wakeups may
    /// coalesce; [`Binding::current`] is what decides.
    fn changed(&mut self) -> impl Future<Output = ()> + Send;
    /// The one check of the custody with its owner after the stream ended
    /// without the turn's outcome; [`Binding::current`] then tells whether
    /// it still holds. The check owns what it needs: the reader stops
    /// waiting for it when the binding changes first. Nothing to check by
    /// default.
    fn revalidate(&self) -> impl Future<Output = ()> + Send + 'static {
        async {}
    }
}

/// One step of a reader.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Item {
    Start(TurnStart),
    Event(JournalEvent),
    End(StreamEnd),
}

impl From<SseError> for ProtocolProblem {
    fn from(error: SseError) -> Self {
        match error {
            SseError::InvalidUtf8 => Self::InvalidUtf8,
            SseError::FrameTooLarge => Self::FrameTooLarge,
        }
    }
}

pub(crate) struct Reader<S, B> {
    /// `None` once nothing more may be read.
    source: Option<S>,
    binding: B,
    decoder: SseDecoder,
    cursor: TurnCursor,
    /// Frames decoded from the last chunk and not yet stepped.
    pending: VecDeque<SseFrame>,
    /// A decoding failure, reported after the frames decoded before it.
    broken: Option<ProtocolProblem>,
    /// The end was reported; nothing more is read or delivered.
    ended: bool,
}

impl<S: ChunkSource, B: Binding> Reader<S, B> {
    /// A reader of `source` that refuses frames over `cap` bytes, for the
    /// turn `expected` (`None` for a send) after the cursor `after`.
    pub(crate) fn new(
        source: S,
        binding: B,
        cap: usize,
        expected: Option<String>,
        after: u64,
    ) -> Self {
        Self {
            source: Some(source),
            binding,
            decoder: SseDecoder::new(cap),
            cursor: TurnCursor::new(expected, after),
            pending: VecDeque::new(),
            broken: None,
            ended: false,
        }
    }

    /// The last accepted `seq`.
    pub(crate) const fn cursor(&self) -> u64 {
        self.cursor.last()
    }

    /// Whether the end was reported.
    pub(crate) const fn ended(&self) -> bool {
        self.ended
    }

    /// Frames decoded but not yet stepped (at most those of one chunk).
    #[cfg(test)]
    pub(crate) fn buffered(&self) -> usize {
        self.pending.len()
    }

    /// Whether the source is still held (the upstream request is open).
    #[cfg(test)]
    pub(crate) const fn reading(&self) -> bool {
        self.source.is_some()
    }

    /// Reads up to the opening `turn` frame. `Err` is how the stream ended
    /// before it; the reader is then over.
    pub(crate) async fn start(&mut self) -> Result<TurnStart, StreamEnd> {
        match self.step().await {
            Some(Item::Start(start)) => Ok(start),
            Some(Item::End(end)) => Err(end),
            // The cursor refuses any event before the turn frame
            // (`missing-turn`), and `None` follows an earlier end.
            Some(Item::Event(_)) | None => Err(StreamEnd::Ended),
        }
    }

    /// The next frame after the turn frame; `None` after the end frame.
    pub(crate) async fn pull(&mut self) -> Option<StreamFrame> {
        loop {
            return match self.step().await? {
                // A second turn frame is unnumbered: the cursor refuses it.
                Item::Start(_) => continue,
                Item::Event(event) => Some(StreamFrame::Event { event }),
                Item::End(end) => Some(StreamFrame::End {
                    end,
                    cursor: self.cursor.last(),
                }),
            };
        }
    }

    /// Completes once the binding does not hold any more: the owner of an
    /// idle reader drops it then. Pending forever after the end. Cancel safe.
    pub(crate) async fn unbound(&mut self) {
        if self.ended {
            return std::future::pending().await;
        }
        while self.binding.current() {
            self.binding.changed().await;
        }
    }

    /// Ends the stream with `closed` without a server request. `None` when
    /// it had already ended.
    pub(crate) fn close(&mut self) -> Option<StreamFrame> {
        if self.ended {
            return None;
        }
        let Item::End(end) = self.finish(StreamEnd::Closed) else {
            return None;
        };
        Some(StreamFrame::End {
            end,
            cursor: self.cursor.last(),
        })
    }

    fn finish(&mut self, end: StreamEnd) -> Item {
        self.ended = true;
        // Dropping the source cuts the upstream request.
        self.source = None;
        self.pending.clear();
        self.broken = None;
        Item::End(end)
    }

    /// How a stream ends at the clean end of its body.
    const fn clean_end(&self) -> StreamEnd {
        if self.cursor.complete() {
            StreamEnd::Complete
        } else if self.cursor.failed() {
            StreamEnd::Failed
        } else {
            StreamEnd::Ended
        }
    }

    /// Ends the stream with `end`. An end without the turn's outcome is
    /// decided after the source was dropped and the binding checked its
    /// custody once: `revoked` when the custody ended meanwhile, which a
    /// binding change reports at once, also before the check answered.
    async fn end(&mut self, end: StreamEnd) -> Item {
        if matches!(end, StreamEnd::Ended | StreamEnd::Interrupted) {
            // Nothing more is read while the custody is checked.
            self.source = None;
            self.pending.clear();
            self.broken = None;
            let check = self.binding.revalidate();
            let mut check = std::pin::pin!(check);
            while self.binding.current() {
                tokio::select! {
                    biased;
                    () = self.binding.changed() => {}
                    () = &mut check => break,
                }
            }
            if !self.binding.current() {
                return self.finish(StreamEnd::Revoked);
            }
        }
        self.finish(end)
    }

    async fn step(&mut self) -> Option<Item> {
        if self.ended {
            return None;
        }
        loop {
            if !self.binding.current() {
                return Some(self.finish(StreamEnd::Revoked));
            }
            if let Some(frame) = self.pending.pop_front() {
                match self.cursor.step(frame) {
                    CursorStep::Ignore | CursorStep::Drop => continue,
                    CursorStep::Start(start) => return Some(Item::Start(start)),
                    CursorStep::Accept(event) => {
                        if self.cursor.complete() {
                            // Nothing after `complete` is read or delivered.
                            self.source = None;
                            self.pending.clear();
                            self.broken = None;
                        }
                        return Some(Item::Event(event));
                    }
                    CursorStep::Problem(problem) => {
                        return Some(self.finish(StreamEnd::ProtocolError { problem }));
                    }
                }
            }
            if let Some(problem) = self.broken {
                return Some(self.finish(StreamEnd::ProtocolError { problem }));
            }
            let Some(source) = self.source.as_mut() else {
                let end = self.clean_end();
                return Some(self.end(end).await);
            };
            let chunk = tokio::select! {
                biased;
                () = self.binding.changed() => continue,
                chunk = source.next_chunk() => chunk,
            };
            match chunk {
                Ok(Some(bytes)) => {
                    if let Err(error) = self.decoder.feed(&bytes, &mut self.pending) {
                        self.source = None;
                        self.broken = Some(error.into());
                    }
                }
                Ok(None) => {
                    // A partial frame at the end is discarded.
                    self.decoder.finish();
                    let end = self.clean_end();
                    return Some(self.end(end).await);
                }
                Err(()) => return Some(self.end(StreamEnd::Interrupted).await),
            }
        }
    }
}
