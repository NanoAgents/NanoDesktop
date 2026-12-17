//! The upload of one picked file (`NanoCloudUploadStateV1`): which request
//! of the web chat's resumable protocol its next step makes, and what each
//! answer leaves. Pure; `rich.rs` makes the requests.
//!
//! An answer that does not establish what the server did pauses the upload
//! with its identity (the start key or the server session), and only an
//! explicit step continues it: a lost start repeats the start with the same
//! key (the server answers the session it opened, if it did), a lost chunk
//! or a busy upload reads the server's offset first.

use std::path::PathBuf;

use super::transfer::Stamp;
use super::wire::UploadSession;
use super::{NanoCloudFileRouteV1, NanoCloudPauseReasonV1, NanoCloudUploadStateV1};

/// The host's record of one picked file. The path never leaves the host.
#[derive(Debug)]
pub(crate) struct LocalFile {
    pub(crate) path: PathBuf,
    /// The file name without any directory.
    pub(crate) name: String,
    /// The size and modification time when it was picked.
    pub(crate) stamp: Stamp,
    pub(crate) route: NanoCloudFileRouteV1,
    /// The policy's MIME type of an `upload` document.
    pub(crate) mime_type: Option<String>,
    pub(crate) upload: Upload,
    /// A step or send of this file is outstanding (`step-pending`).
    pub(crate) outstanding: bool,
}

impl LocalFile {
    pub(crate) fn state(&self) -> NanoCloudUploadStateV1 {
        self.upload.state(self.stamp.size)
    }
}

/// How a paused upload continues.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Resume {
    /// The start's answer was lost: start again with the same key.
    Start { key: String },
    /// A whole-file upload's answer was lost: the route has no identity, so
    /// the explicit retry uploads the file again.
    Whole,
    /// A chunk's answer was lost or another request writes the upload: read
    /// the server's offset first.
    State { session: String, chunk: u64 },
}

/// Where the upload of one picked file stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Upload {
    /// An `inline` file: it travels inside the turn.
    Inline,
    /// Nothing was sent yet. `key` is the idempotency key of the start;
    /// `whole`: the runtime has no resumable uploads.
    Pending { key: String, whole: bool },
    /// The server holds `offset` bytes of `session`, which takes chunks of
    /// up to `chunk` bytes.
    Uploading {
        session: String,
        offset: u64,
        chunk: u64,
    },
    /// The server holds the whole file. `session` is `None` for a
    /// whole-file upload.
    Uploaded {
        session: Option<String>,
        upload_id: String,
    },
    /// The last answer was lost (`busy: false`) or another request writes
    /// the upload (`busy: true`). `sent`: the last offset the server
    /// reported.
    Paused {
        busy: bool,
        resume: Resume,
        sent: Option<u64>,
    },
}

/// The one request the next step of an upload makes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Step {
    /// No request: the file is `inline` or uploaded.
    None,
    /// `POST chat/uploads/sessions?name&size&key`.
    Start { key: String },
    /// `POST chat/uploads?name` with the whole file.
    Whole,
    /// `GET chat/uploads/sessions/{session}`.
    State { session: String, chunk: u64 },
    /// `PUT chat/uploads/sessions/{session}?offset` with `length` bytes.
    Chunk {
        session: String,
        offset: u64,
        length: u64,
        chunk: u64,
    },
}

/// What the server answered one step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Answered {
    /// A start, state or chunk answer.
    Session(UploadSession),
    /// The upload reference of a whole-file upload.
    Whole(String),
    /// No answer, an answer that does not establish what the server did, or
    /// a malformed answer of an accepted request.
    Lost,
    /// `409 upload_offset` (`busy: false`) or `409 upload_busy` with the
    /// server's offset.
    Offset { busy: bool, offset: u64 },
    /// `404 upload_gone`: the server dropped the partial upload.
    Gone,
    /// `400 attachment_format` of a chunk or whole upload: the first bytes do
    /// not match the format, and the server dropped the upload.
    Format,
    /// `503 runtime_outdated`: the runtime has no resumable uploads.
    Outdated,
    /// Any other typed refusal: nothing changed.
    Refused,
}

impl Upload {
    /// What the WebView learns of the upload of a file of `size` bytes.
    pub(crate) fn state(&self, size: u64) -> NanoCloudUploadStateV1 {
        match self {
            Self::Inline => NanoCloudUploadStateV1::Inline { size },
            Self::Pending { .. } => NanoCloudUploadStateV1::Pending { size },
            Self::Uploading { offset, .. } => NanoCloudUploadStateV1::Uploading {
                sent: *offset,
                size,
            },
            Self::Uploaded { .. } => NanoCloudUploadStateV1::Uploaded { size },
            Self::Paused { busy, sent, .. } => NanoCloudUploadStateV1::Paused {
                reason: if *busy {
                    NanoCloudPauseReasonV1::Busy
                } else {
                    NanoCloudPauseReasonV1::Interrupted
                },
                sent: *sent,
                size,
            },
        }
    }

    /// The next step of a file of `size` bytes whose chunks are at most
    /// `max_chunk` bytes (the policy's `maxUploadChunkBytes`).
    pub(crate) fn step(&self, size: u64, max_chunk: u64) -> Step {
        match self {
            Self::Inline | Self::Uploaded { .. } => Step::None,
            Self::Pending { key, whole: false } => Step::Start { key: key.clone() },
            Self::Pending { whole: true, .. } => Step::Whole,
            Self::Uploading {
                session,
                offset,
                chunk,
            } if *offset >= size => Step::State {
                session: session.clone(),
                chunk: *chunk,
            },
            Self::Uploading {
                session,
                offset,
                chunk,
            } => Step::Chunk {
                session: session.clone(),
                offset: *offset,
                length: (*chunk).min(max_chunk).min(size.saturating_sub(*offset)),
                chunk: *chunk,
            },
            Self::Paused { resume, .. } => match resume {
                Resume::Start { key } => Step::Start { key: key.clone() },
                Resume::Whole => Step::Whole,
                Resume::State { session, chunk } => Step::State {
                    session: session.clone(),
                    chunk: *chunk,
                },
            },
        }
    }

    /// The upload after `step` was answered `answered`. `fresh` is the key of
    /// an upload that has to start again.
    pub(crate) fn after(&self, step: &Step, answered: &Answered, fresh: &str) -> Self {
        let restart = || Self::Pending {
            key: fresh.to_owned(),
            whole: false,
        };
        match (step, answered) {
            (Step::None, _) | (_, Answered::Refused) => self.clone(),
            (_, Answered::Session(UploadSession::Done { session, upload_id })) => Self::Uploaded {
                session: Some(session.clone()),
                upload_id: upload_id.clone(),
            },
            (
                _,
                Answered::Session(UploadSession::Open {
                    session,
                    offset,
                    chunk,
                }),
            ) => Self::Uploading {
                session: session.clone(),
                offset: *offset,
                chunk: *chunk,
            },
            (_, Answered::Whole(upload_id)) => Self::Uploaded {
                session: None,
                upload_id: upload_id.clone(),
            },
            (Step::Start { key }, Answered::Lost) => Self::Paused {
                busy: false,
                resume: Resume::Start { key: key.clone() },
                sent: None,
            },
            (Step::Whole, Answered::Lost) => Self::Paused {
                busy: false,
                resume: Resume::Whole,
                sent: None,
            },
            (
                Step::Chunk {
                    session,
                    offset,
                    chunk,
                    ..
                },
                Answered::Lost,
            ) => Self::Paused {
                busy: false,
                resume: Resume::State {
                    session: session.clone(),
                    chunk: *chunk,
                },
                sent: Some(*offset),
            },
            // A lost state read changed nothing on the server.
            (Step::State { .. }, Answered::Lost) => self.clone(),
            (
                Step::Chunk { session, chunk, .. } | Step::State { session, chunk },
                Answered::Offset { busy, offset },
            ) => {
                if *busy {
                    Self::Paused {
                        busy: true,
                        resume: Resume::State {
                            session: session.clone(),
                            chunk: *chunk,
                        },
                        sent: Some(*offset),
                    }
                } else {
                    Self::Uploading {
                        session: session.clone(),
                        offset: *offset,
                        chunk: *chunk,
                    }
                }
            }
            // An offset without a session is outside the protocol; `rich.rs`
            // answers it `unsupported-server` and nothing changes.
            (Step::Start { .. } | Step::Whole, Answered::Offset { .. }) => self.clone(),
            (_, Answered::Gone | Answered::Format) => restart(),
            (_, Answered::Outdated) => Self::Pending {
                key: fresh.to_owned(),
                whole: true,
            },
        }
    }

    /// The server session a cancel drops, when the host knows one.
    pub(crate) fn session(&self) -> Option<&str> {
        match self {
            Self::Uploading { session, .. }
            | Self::Uploaded {
                session: Some(session),
                ..
            }
            | Self::Paused {
                resume: Resume::State { session, .. },
                ..
            } => Some(session.as_str()),
            Self::Inline
            | Self::Pending { .. }
            | Self::Uploaded { session: None, .. }
            | Self::Paused { .. } => None,
        }
    }

    /// The upload once cancelled: an `upload` file starts again with `fresh`.
    pub(crate) fn cancelled(&self, fresh: &str) -> Self {
        match self {
            Self::Inline => Self::Inline,
            Self::Pending { whole, .. } => Self::Pending {
                key: fresh.to_owned(),
                whole: *whole,
            },
            Self::Uploaded { session: None, .. }
            | Self::Paused {
                resume: Resume::Whole,
                ..
            } => Self::Pending {
                key: fresh.to_owned(),
                whole: true,
            },
            Self::Uploading { .. } | Self::Uploaded { .. } | Self::Paused { .. } => Self::Pending {
                key: fresh.to_owned(),
                whole: false,
            },
        }
    }
}
