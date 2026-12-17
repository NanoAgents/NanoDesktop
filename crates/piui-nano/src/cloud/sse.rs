//! Incremental decoder of the event-stream framing the server writes
//! (`HermesSubdomainController.Turns.cs` `PumpChatTurnAsync`).
//!
//! It follows the WHATWG HTML "event stream interpretation" rules with two
//! deliberate differences: a frame's `id` is its own and never inherited from
//! an earlier frame (an unnumbered frame cannot pass for a duplicate of the
//! last numbered one), and a block that has an `id` but no `data` is still
//! reported (the cursor refuses it instead of the frame silently vanishing).
//!
//! Lines end at LF, CR or CRLF, also when the CR and the LF arrive in
//! different chunks; never at a Unicode line separator. Each line must be
//! UTF-8 (strict: no replacement characters). One leading U+FEFF is ignored.
//! A frame over the cap is refused before it is buffered completely. The
//! partial frame at the end of the stream is discarded.

use std::collections::VecDeque;

/// One decoded frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SseFrame {
    /// A comment line (`: keepalive`). It carries nothing and is never delivered.
    Comment,
    Event {
        /// The `id` field of this frame only.
        id: Option<String>,
        /// The `event` field, `message` when absent or empty.
        event: String,
        /// The `data` lines joined with LF.
        data: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub(crate) enum SseError {
    #[error("an event-stream line is not UTF-8")]
    InvalidUtf8,
    #[error("an event-stream frame is over the size cap")]
    FrameTooLarge,
}

const BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];

pub(crate) struct SseDecoder {
    cap: usize,
    line: Vec<u8>,
    /// The previous byte was a CR: an LF now belongs to the same line end.
    after_cr: bool,
    /// The first line has not ended yet (it may start with a BOM).
    first_line: bool,
    /// Bytes of the current block's lines, for the cap.
    block_bytes: usize,
    id: Option<String>,
    event: Option<String>,
    data: String,
    has_data: bool,
}

impl SseDecoder {
    /// A decoder that refuses frames over `cap` bytes.
    pub(crate) fn new(cap: usize) -> Self {
        Self {
            cap,
            line: Vec::new(),
            after_cr: false,
            first_line: true,
            block_bytes: 0,
            id: None,
            event: None,
            data: String::new(),
            has_data: false,
        }
    }

    /// Decodes `bytes`, appending the frames they complete to `out`. After an
    /// error the stream is over; the decoder is not fed again.
    pub(crate) fn feed(
        &mut self,
        bytes: &[u8],
        out: &mut VecDeque<SseFrame>,
    ) -> Result<(), SseError> {
        for &byte in bytes {
            if std::mem::take(&mut self.after_cr) && byte == b'\n' {
                continue;
            }
            match byte {
                b'\n' => self.end_line(out)?,
                b'\r' => {
                    self.after_cr = true;
                    self.end_line(out)?;
                }
                _ => {
                    self.block_bytes += 1;
                    if self.block_bytes > self.cap {
                        return Err(SseError::FrameTooLarge);
                    }
                    self.line.push(byte);
                }
            }
        }
        Ok(())
    }

    /// The end of the stream. Returns whether a partial frame was discarded.
    pub(crate) fn finish(&mut self) -> bool {
        let partial =
            !self.line.is_empty() || self.has_data || self.id.is_some() || self.event.is_some();
        self.line.clear();
        self.reset_block();
        partial
    }

    fn end_line(&mut self, out: &mut VecDeque<SseFrame>) -> Result<(), SseError> {
        let mut line = std::mem::take(&mut self.line);
        if std::mem::take(&mut self.first_line) && line.starts_with(&BOM) {
            line.drain(..BOM.len());
        }
        if line.is_empty() {
            self.dispatch(out);
            return Ok(());
        }
        let line = String::from_utf8(line).map_err(|_| SseError::InvalidUtf8)?;
        if line.starts_with(':') {
            out.push_back(SseFrame::Comment);
            return Ok(());
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line.as_str(), ""),
        };
        match field {
            "event" => self.event = Some(value.to_owned()),
            "data" => {
                if self.has_data {
                    self.data.push('\n');
                }
                self.data.push_str(value);
                self.has_data = true;
            }
            // WHATWG: an id containing U+0000 is ignored.
            "id" if !value.contains('\0') => self.id = Some(value.to_owned()),
            // `retry` (no automatic reconnect here) and unknown fields.
            _ => {}
        }
        Ok(())
    }

    fn dispatch(&mut self, out: &mut VecDeque<SseFrame>) {
        let id = self.id.take();
        let event = self.event.take();
        let has_data = std::mem::take(&mut self.has_data);
        let data = std::mem::take(&mut self.data);
        self.block_bytes = 0;
        if !has_data && id.is_none() {
            return;
        }
        out.push_back(SseFrame::Event {
            id,
            event: event
                .filter(|event| !event.is_empty())
                .unwrap_or_else(|| "message".to_owned()),
            data,
        });
    }

    fn reset_block(&mut self) {
        self.id = None;
        self.event = None;
        self.data.clear();
        self.has_data = false;
        self.block_bytes = 0;
    }
}
