//! File transfers of the rich family: what the host reads from a picked
//! file, the bodies it streams to the server, and the partial file a
//! download writes. Every file operation runs on the blocking pool; nothing
//! here holds more than one chunk of a file in memory, and no file goes
//! through IPC.
//!
//! These are the owner-scoped transfer primitives the data family reuses:
//! a picked file is read only under the stamp it was picked with, and a
//! download replaces its dialog-granted target only once it is complete.
//!
//! - A streamed file yields its last piece only after the read of every byte
//!   and the file's final check (stamp, expected digest): a body with a
//!   declared length is complete with its last byte, and the request client
//!   polls it no further, so a check after it would never run.
//! - A gated body ([`Gate`]) asks its custody before every piece and part it
//!   yields; once the custody ended it yields nothing more.
//! - A download replaces its target only inside the decision of its
//!   [`Custodian`], which holds what serializes the end of its custody until
//!   the rename returned; the bytes are synced before, outside it.

use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io::{self, Read as _, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use bytes::Bytes;
use futures_util::stream::{self, Stream, StreamExt as _};
use sha2::{Digest as _, Sha256};

use super::handles::new_upload_key;

/// How many bytes one read of a streamed file takes.
const PIECE: usize = 64 * 1024;

/// A body stream of the request client.
type BodyStream = Pin<Box<dyn Stream<Item = io::Result<Bytes>> + Send>>;

/// Whether the custody of a transfer still holds. A gated body asks it
/// before every piece and part it yields.
pub(crate) type Gate = Arc<dyn Fn() -> bool + Send + Sync>;

/// The custody a download's final rename is decided under.
pub(crate) trait Custodian: Send + 'static {
    /// Runs `replace` only while the custody holds, and holds everything
    /// that ends the custody until `replace` returned; `None`, without
    /// calling it, when the custody ended. `replace` takes no lock.
    fn while_held<T>(self, replace: impl FnOnce() -> T) -> Option<T>;
}

/// The size and modification time of a picked file: the file a later read
/// expects. Another stamp means the user changed the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Stamp {
    pub(crate) size: u64,
    pub(crate) modified: Option<SystemTime>,
}

/// Why a picked file could not be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileProblem {
    /// Not the file that was picked any more: another size or modification
    /// time, fewer bytes than its size, or other bytes than a send sent
    /// before (`file-changed`).
    Changed,
    /// The file cannot be opened, read or written (`file-unavailable`).
    Unavailable,
}

fn stamp_of(metadata: &std::fs::Metadata) -> Option<Stamp> {
    metadata.is_file().then(|| Stamp {
        size: metadata.len(),
        modified: metadata.modified().ok(),
    })
}

/// The stamp of the regular file at `path`; `None` for anything else.
pub(crate) fn stamp(path: &Path) -> Option<Stamp> {
    stamp_of(&std::fs::metadata(path).ok()?)
}

/// [`stamp`] on the blocking pool.
pub(crate) async fn probe(path: PathBuf) -> Option<Stamp> {
    tokio::task::spawn_blocking(move || stamp(&path))
        .await
        .ok()
        .flatten()
}

fn check(file: &File, expected: Stamp) -> Result<(), FileProblem> {
    let metadata = file.metadata().map_err(|_| FileProblem::Unavailable)?;
    match stamp_of(&metadata) {
        Some(stamp) if stamp == expected => Ok(()),
        Some(_) => Err(FileProblem::Changed),
        None => Err(FileProblem::Unavailable),
    }
}

fn open(path: &Path, expected: Stamp) -> Result<File, FileProblem> {
    let file = File::open(path).map_err(|_| FileProblem::Unavailable)?;
    check(&file, expected)?;
    Ok(file)
}

fn read_problem(error: &io::Error) -> FileProblem {
    if error.kind() == io::ErrorKind::UnexpectedEof {
        FileProblem::Changed
    } else {
        FileProblem::Unavailable
    }
}

async fn blocking<T, F>(work: F) -> Result<T, FileProblem>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, FileProblem> + Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or(Err(FileProblem::Unavailable))
}

/// `length` bytes at `offset` of the picked file, which has its stamp before
/// and after the read.
pub(crate) async fn read_range(
    path: PathBuf,
    expected: Stamp,
    offset: u64,
    length: u64,
) -> Result<Bytes, FileProblem> {
    blocking(move || {
        let length = usize::try_from(length).map_err(|_| FileProblem::Unavailable)?;
        let mut file = open(&path, expected)?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|_| FileProblem::Unavailable)?;
        let mut buffer = vec![0_u8; length];
        file.read_exact(&mut buffer)
            .map_err(|error| read_problem(&error))?;
        check(&file, expected)?;
        Ok(Bytes::from(buffer))
    })
    .await
}

fn digest(hasher: Sha256) -> [u8; 32] {
    let mut out = [0_u8; 32];
    out.copy_from_slice(&hasher.finalize());
    out
}

/// The SHA-256 of the whole picked file, which has its stamp before and
/// after the read.
pub(crate) async fn sha256(path: PathBuf, expected: Stamp) -> Result<[u8; 32], FileProblem> {
    blocking(move || {
        let mut file = open(&path, expected)?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0_u8; PIECE];
        let mut left = expected.size;
        while left > 0 {
            let want = usize::try_from(left.min(PIECE as u64)).unwrap_or(PIECE);
            file.read_exact(&mut buffer[..want])
                .map_err(|error| read_problem(&error))?;
            hasher.update(&buffer[..want]);
            left -= want as u64;
        }
        check(&file, expected)?;
        Ok(digest(hasher))
    })
    .await
}

// ---------------------------------------------------------------------------
// Streamed bodies
// ---------------------------------------------------------------------------

/// Why a streamed body broke off, when the host broke it off itself: the
/// server never received the whole body, so it cannot have acted on it.
#[derive(Debug, Clone, Default)]
pub(crate) struct BodyProblem(Arc<Mutex<Option<FileProblem>>>);

impl BodyProblem {
    fn set(&self, problem: FileProblem) {
        let mut slot = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        slot.get_or_insert(problem);
    }

    pub(crate) fn get(&self) -> Option<FileProblem> {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The streamed read of one picked file.
struct Reading {
    path: PathBuf,
    stamp: Stamp,
    file: Option<File>,
    left: u64,
    hasher: Sha256,
    /// The SHA-256 the bytes must have (an `inline` file of a send).
    expected: Option<[u8; 32]>,
    /// Every byte was read and checked: nothing more comes.
    finished: bool,
}

impl Reading {
    /// The next piece; `None` after the last. The last piece (and the end
    /// of an empty file) comes only once every byte was read and the file
    /// still has its stamp and expected digest, so a changed file breaks
    /// the body before it is complete.
    fn next_piece(&mut self) -> Result<Option<Bytes>, FileProblem> {
        if self.finished {
            return Ok(None);
        }
        if self.file.is_none() {
            self.file = Some(open(&self.path, self.stamp)?);
        }
        let Some(file) = self.file.as_mut() else {
            return Err(FileProblem::Unavailable);
        };
        let piece = if self.left == 0 {
            None
        } else {
            let want = usize::try_from(self.left.min(PIECE as u64)).unwrap_or(PIECE);
            let mut piece = vec![0_u8; want];
            file.read_exact(&mut piece)
                .map_err(|error| read_problem(&error))?;
            self.hasher.update(&piece);
            self.left -= want as u64;
            Some(Bytes::from(piece))
        };
        if self.left == 0 {
            check(file, self.stamp)?;
            let found = digest(std::mem::take(&mut self.hasher));
            if self.expected.is_some_and(|expected| expected != found) {
                return Err(FileProblem::Changed);
            }
            self.finished = true;
        }
        Ok(piece)
    }
}

/// Whether `gate` (if any) is closed.
fn closed(gate: Option<&Gate>) -> bool {
    gate.is_some_and(|open| !open())
}

/// The error of a gated body whose custody ended. Not a [`BodyProblem`]:
/// whether the server acted is for the custody's rules to answer.
fn custody_ended() -> io::Error {
    io::Error::other("the transfer's custody ended")
}

/// The bytes of the picked file at `path`, read lazily on the blocking pool.
/// When the file is not the picked one any more (or not `expected`), the
/// stream ends with an error before the body is complete and records why in
/// `problem`; the request then breaks off. A closed `gate` ends it with an
/// error before the next piece, recording nothing.
fn file_stream(
    path: PathBuf,
    stamp: Stamp,
    expected: Option<[u8; 32]>,
    problem: BodyProblem,
    gate: Option<Gate>,
) -> BodyStream {
    let reading = Reading {
        path,
        stamp,
        file: None,
        left: stamp.size,
        hasher: Sha256::new(),
        expected,
        finished: false,
    };
    stream::unfold(Some(reading), move |state| {
        let problem = problem.clone();
        let gate = gate.clone();
        async move {
            let mut reading = state?;
            let joined = tokio::task::spawn_blocking(move || {
                let piece = reading.next_piece();
                (reading, piece)
            })
            .await;
            match joined {
                Ok((_, Ok(Some(_)))) if closed(gate.as_ref()) => Some((Err(custody_ended()), None)),
                Ok((reading, Ok(Some(piece)))) => Some((Ok(piece), Some(reading))),
                Ok((_, Ok(None))) => None,
                Ok((_, Err(found))) => {
                    problem.set(found);
                    Some((Err(io::Error::other("the picked file changed")), None))
                }
                Err(_) => {
                    problem.set(FileProblem::Unavailable);
                    Some((Err(io::Error::other("the picked file read failed")), None))
                }
            }
        }
    })
    .boxed()
}

/// The body of a whole-file upload: the picked file as it is. Ungated: the
/// data family's prepared port streams it under its own boundary; outside
/// the tests no compiled caller keeps it yet.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn file_body(path: PathBuf, stamp: Stamp, problem: &BodyProblem) -> reqwest::Body {
    reqwest::Body::wrap_stream(file_stream(path, stamp, None, problem.clone(), None))
}

/// [`file_body`] while `gate` holds: no piece once it closed.
pub(crate) fn file_body_while(
    path: PathBuf,
    stamp: Stamp,
    problem: &BodyProblem,
    gate: &Gate,
) -> reqwest::Body {
    reqwest::Body::wrap_stream(file_stream(
        path,
        stamp,
        None,
        problem.clone(),
        Some(gate.clone()),
    ))
}

/// `pieces` up to and with its first error.
fn until_error(pieces: impl Stream<Item = io::Result<Bytes>> + Send + 'static) -> BodyStream {
    pieces
        .scan(false, |failed, piece| {
            let next = (!*failed).then(|| {
                *failed = piece.is_err();
                piece
            });
            std::future::ready(next)
        })
        .boxed()
}

/// One `inline` file of a send.
#[derive(Debug, Clone)]
pub(crate) struct InlineFile {
    pub(crate) name: String,
    pub(crate) path: PathBuf,
    pub(crate) stamp: Stamp,
    /// The SHA-256 the host read before the send; the streamed bytes must
    /// have it.
    pub(crate) sha256: [u8; 32],
}

enum Part {
    Bytes(Bytes),
    File {
        path: PathBuf,
        stamp: Stamp,
        sha256: [u8; 32],
    },
}

/// A `multipart/form-data` body (RFC 7578) built by the host: text fields,
/// then files, each file streamed from disk. Its length is known before it
/// is sent.
pub(crate) struct Form {
    boundary: String,
    parts: Vec<Part>,
    length: u64,
}

/// `attr-char` of RFC 8187: what `filename*` keeps unescaped.
fn is_attr_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric()
        || matches!(
            byte,
            b'!' | b'#' | b'$' | b'&' | b'+' | b'-' | b'.' | b'^' | b'_' | b'`' | b'|' | b'~'
        )
}

/// The `Content-Disposition` of a file part: an ASCII `filename` for old
/// readers and the exact UTF-8 name in `filename*`, which ASP.NET prefers.
fn file_disposition(field: &str, name: &str) -> String {
    use std::fmt::Write as _;

    let ascii: String = name
        .chars()
        .map(|c| {
            if c.is_ascii() && !c.is_ascii_control() && c != '"' && c != '\\' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut encoded = String::with_capacity(name.len() * 3);
    for byte in name.bytes() {
        if is_attr_char(byte) {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    format!(
        "Content-Disposition: form-data; name=\"{field}\"; filename=\"{ascii}\"; filename*=UTF-8''{encoded}"
    )
}

impl Form {
    /// The form of `fields` (name and value, in order) and `files` (each a
    /// part named `file_field`, in order), under a boundary of 128 random
    /// bits drawn again until it occurs in no field and no file's
    /// disposition. `None` only when the generator failed.
    pub(crate) fn new(
        fields: &[(&str, &str)],
        file_field: &str,
        files: Vec<InlineFile>,
    ) -> Option<Self> {
        let dispositions: Vec<String> = files
            .iter()
            .map(|file| file_disposition(file_field, &file.name))
            .collect();
        loop {
            let boundary = format!("piui-form-{}", new_upload_key()?);
            let collides = fields
                .iter()
                .any(|(name, value)| name.contains(&boundary) || value.contains(&boundary))
                || dispositions
                    .iter()
                    .any(|disposition| disposition.contains(&boundary));
            if collides {
                continue;
            }
            let mut parts = Vec::with_capacity(fields.len() + files.len() * 3 + 1);
            for (name, value) in fields {
                parts.push(Part::Bytes(Bytes::from(format!(
                    "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
                ))));
            }
            for (file, disposition) in files.iter().zip(&dispositions) {
                parts.push(Part::Bytes(Bytes::from(format!(
                    "--{boundary}\r\n{disposition}\r\nContent-Type: application/octet-stream\r\n\r\n"
                ))));
                parts.push(Part::File {
                    path: file.path.clone(),
                    stamp: file.stamp,
                    sha256: file.sha256,
                });
                parts.push(Part::Bytes(Bytes::from_static(b"\r\n")));
            }
            parts.push(Part::Bytes(Bytes::from(format!("--{boundary}--\r\n"))));
            let length: u64 = parts
                .iter()
                .map(|part| match part {
                    Part::Bytes(bytes) => bytes.len() as u64,
                    Part::File { stamp, .. } => stamp.size,
                })
                .sum();
            return Some(Self {
                boundary,
                parts,
                length,
            });
        }
    }

    pub(crate) fn content_type(&self) -> String {
        format!("multipart/form-data; boundary={}", self.boundary)
    }

    /// The exact length of the body.
    pub(crate) fn length(&self) -> u64 {
        self.length
    }

    /// A new body stream of the form while `gate` holds (every request
    /// attempt reads the files again from their start). Every part asks the
    /// gate before it yields, so nothing more (not the closing boundary)
    /// leaves once it closed; the first error ends the body.
    pub(crate) fn body(&self, problem: &BodyProblem, gate: &Gate) -> reqwest::Body {
        let streams: Vec<BodyStream> = self
            .parts
            .iter()
            .map(|part| match part {
                Part::Bytes(bytes) => {
                    let bytes = bytes.clone();
                    let gate = gate.clone();
                    stream::once(async move {
                        if gate() {
                            Ok(bytes)
                        } else {
                            Err(custody_ended())
                        }
                    })
                    .boxed()
                }
                Part::File {
                    path,
                    stamp,
                    sha256,
                } => file_stream(
                    path.clone(),
                    *stamp,
                    Some(*sha256),
                    problem.clone(),
                    Some(gate.clone()),
                ),
            })
            .collect();
        reqwest::Body::wrap_stream(until_error(stream::iter(streams).flatten()))
    }

    /// The whole body in memory (tests only).
    #[cfg(test)]
    pub(crate) async fn collect(&self) -> io::Result<Vec<u8>> {
        let problem = BodyProblem::default();
        let mut out = Vec::new();
        for part in &self.parts {
            let mut stream: BodyStream = match part {
                Part::Bytes(bytes) => {
                    stream::once(std::future::ready(Ok::<_, io::Error>(bytes.clone()))).boxed()
                }
                Part::File {
                    path,
                    stamp,
                    sha256,
                } => file_stream(path.clone(), *stamp, Some(*sha256), problem.clone(), None),
            };
            while let Some(piece) = stream.next().await {
                out.extend_from_slice(&piece?);
            }
        }
        Ok(out)
    }
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

/// A download in progress. The bytes go to a new partial file next to the
/// dialog-granted target, which replaces the target only once complete; a
/// discarded or dropped download removes it and leaves the target as it was.
pub(crate) struct Partial {
    file: Option<File>,
    partial: PathBuf,
    target: PathBuf,
    written: u64,
    /// The partial file is gone (renamed or removed): nothing to clean up.
    settled: bool,
}

impl Partial {
    /// Creates the partial file of `target` in the target's directory, as a
    /// new file (never an existing one): a name another file has is drawn
    /// again.
    pub(crate) async fn create(target: PathBuf) -> Result<Self, FileProblem> {
        blocking(move || {
            let directory = target
                .parent()
                .filter(|directory| !directory.as_os_str().is_empty())
                .ok_or(FileProblem::Unavailable)?
                .to_path_buf();
            let name = target
                .file_name()
                .ok_or(FileProblem::Unavailable)?
                .to_os_string();
            loop {
                let suffix = new_upload_key().ok_or(FileProblem::Unavailable)?;
                let mut partial_name = OsString::from(".");
                partial_name.push(&name);
                partial_name.push(format!(".{}.partial", &suffix[..12]));
                let partial = directory.join(partial_name);
                match OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&partial)
                {
                    Ok(file) => {
                        return Ok(Self {
                            file: Some(file),
                            partial,
                            target,
                            written: 0,
                            settled: false,
                        });
                    }
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(_) => return Err(FileProblem::Unavailable),
                }
            }
        })
        .await
    }

    /// Appends `chunk`.
    pub(crate) async fn write(&mut self, chunk: Bytes) -> Result<(), FileProblem> {
        let mut file = self.file.take().ok_or(FileProblem::Unavailable)?;
        let length = chunk.len() as u64;
        let (file, written) = tokio::task::spawn_blocking(move || {
            let written = file.write_all(&chunk);
            (file, written)
        })
        .await
        .map_err(|_| FileProblem::Unavailable)?;
        self.file = Some(file);
        written.map_err(|_| FileProblem::Unavailable)?;
        self.written += length;
        Ok(())
    }

    /// How many bytes were written.
    pub(crate) fn written(&self) -> u64 {
        self.written
    }

    /// Makes the complete partial file the target (replacing a target the
    /// dialog confirmed) while `custodian` holds: how many bytes it has, or
    /// `None` when the custody ended first, which removes the partial file
    /// and leaves the target as it was. One step on the blocking pool that
    /// owns the partial file: the bytes are synced and the file closed
    /// first, outside the custodian, then the rename runs inside its
    /// decision. A caller that stops waiting does not stop it; it still ends
    /// with the rename or the removal.
    pub(crate) async fn commit_while(
        self,
        custodian: impl Custodian,
    ) -> Result<Option<u64>, FileProblem> {
        tokio::task::spawn_blocking(move || self.commit_now(custodian))
            .await
            .unwrap_or(Err(FileProblem::Unavailable))
    }

    /// [`Self::commit_while`] on the calling thread. The partial file is
    /// this host's own `create_new` file in the target's directory, so the
    /// rename stays on one volume and replaces the target at once. Dropping
    /// `self` unsettled removes the partial file (a failed sync, a refusal
    /// or a failed rename).
    fn commit_now(mut self, custodian: impl Custodian) -> Result<Option<u64>, FileProblem> {
        let file = self.file.take().ok_or(FileProblem::Unavailable)?;
        file.sync_all().map_err(|_| FileProblem::Unavailable)?;
        // Windows renames only a closed file.
        drop(file);
        match custodian.while_held(|| std::fs::rename(&self.partial, &self.target)) {
            Some(Ok(())) => {
                self.settled = true;
                Ok(Some(self.written))
            }
            Some(Err(_)) => Err(FileProblem::Unavailable),
            None => Ok(None),
        }
    }

    /// Removes the partial file; the target stays as it was.
    pub(crate) async fn discard(mut self) {
        let file = self.file.take();
        let partial = self.partial.clone();
        self.settled = true;
        let _ = tokio::task::spawn_blocking(move || {
            drop(file);
            let _ = std::fs::remove_file(partial);
        })
        .await;
    }
}

impl Drop for Partial {
    fn drop(&mut self) {
        if !self.settled {
            self.file.take();
            let _ = std::fs::remove_file(&self.partial);
        }
    }
}
