//! The opaque handles of the rich family (`contracts/nano-cloud-rich-v1.ts`,
//! "Fences and ownership"). A picked file, a server file and a delivered
//! document reach the WebView only as 128 random bits; the path, route token
//! and document key stay here. Every handle belongs to the scope of the
//! command that registered it: another custody, location epoch or
//! main-window document drops every handle, and a later command naming one
//! is refused with `handle-unknown`.
//!
//! These are the owner-scoped primitives the data family reuses: it looks up
//! a server file or a document by its handle in the current scope and never
//! learns a handle of another scope.

use std::collections::{HashMap, HashSet};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

use super::super::Custody;
use super::cases::{CsvGrant, WorkMaterialGrant};
use super::upload::LocalFile;

/// What every handle of the registry is bound to: the account custody and
/// the location epoch of the admission that registered it, and the
/// main-window document it was registered for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Scope {
    pub(crate) custody: Custody,
    pub(crate) epoch: u64,
    pub(crate) document: u64,
}

/// A server file of a history attachment: its route token
/// (`GET .../cloud/files/{token}`) and the attachment's name, which the save
/// dialog offers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ServerFile {
    pub(crate) token: String,
    pub(crate) name: Option<String>,
}

enum Entry {
    Local(LocalFile),
    Csv(CsvGrant),
    WorkMaterial(WorkMaterialGrant),
    Server(ServerFile),
    /// The `documentKey` of a delivered document. The data family presents it.
    Document(String),
}

/// The handles of one scope.
#[derive(Default)]
pub(crate) struct Registry {
    scope: Option<Scope>,
    entries: HashMap<String, Entry>,
    /// The handle of each server token and document key already named: a
    /// page read again names the same handles, so the registry grows with
    /// the files the server has, not with the reads.
    tokens: HashMap<String, String>,
    documents: HashMap<String, String>,
    /// An interrupted send keeps its inline digests even if the user removes
    /// and picks a file again, until this owner or document is gone.
    pub(super) sent: HashMap<String, Vec<[u8; 32]>>,
    pub(super) sending: HashSet<String>,
}

impl Registry {
    /// Makes `scope` the registry's scope; a registry of another scope (or of
    /// none) drops every handle first. How many handles it dropped.
    pub(crate) fn enter(&mut self, scope: &Scope) -> usize {
        if self.scope.as_ref() == Some(scope) {
            return 0;
        }
        let dropped = self.clear();
        self.scope = Some(scope.clone());
        dropped
    }

    /// Drops every handle and the scope. How many handles it dropped.
    pub(crate) fn clear(&mut self) -> usize {
        let dropped = self.entries.len();
        self.entries.clear();
        self.tokens.clear();
        self.documents.clear();
        self.sent.clear();
        self.sending.clear();
        self.scope = None;
        dropped
    }

    /// Whether the registry is still the one of `scope`.
    pub(crate) fn in_scope(&self, scope: &Scope) -> bool {
        self.scope.as_ref() == Some(scope)
    }

    /// Keeps every handle while `current` holds for the registry's scope;
    /// otherwise drops them all and the scope. How many handles it dropped.
    pub(crate) fn retain(&mut self, current: impl FnOnce(&Scope) -> bool) -> usize {
        if self.scope.as_ref().is_some_and(current) {
            0
        } else {
            self.clear()
        }
    }

    /// A handle no entry has. `None` when the system generator failed.
    fn fresh(&self) -> Option<String> {
        // 128 random bits do not collide in practice; drawing again keeps
        // every handle unique regardless.
        loop {
            let handle = new_handle()?;
            if !self.entries.contains_key(&handle) {
                return Some(handle);
            }
        }
    }

    pub(crate) fn add_csv(&mut self, file: CsvGrant) -> Option<String> {
        let handle = self.fresh()?;
        self.entries.insert(handle.clone(), Entry::Csv(file));
        Some(handle)
    }

    pub(crate) fn csv(&self, handle: &str) -> Option<&CsvGrant> {
        if let Entry::Csv(file) = self.entries.get(handle)? {
            Some(file)
        } else {
            None
        }
    }

    pub(crate) fn remove_csv(&mut self, handle: &str) {
        if self.csv(handle).is_some() {
            self.entries.remove(handle);
        }
    }

    pub(crate) fn add_work_material(&mut self, file: WorkMaterialGrant) -> Option<String> {
        let handle = self.fresh()?;
        self.entries
            .insert(handle.clone(), Entry::WorkMaterial(file));
        Some(handle)
    }

    pub(crate) fn work_material(&self, handle: &str) -> Option<&WorkMaterialGrant> {
        if let Entry::WorkMaterial(file) = self.entries.get(handle)? {
            Some(file)
        } else {
            None
        }
    }

    pub(crate) fn remove_work_material(&mut self, handle: &str) {
        if self.work_material(handle).is_some() {
            self.entries.remove(handle);
        }
    }

    /// Registers a picked file under a new handle.
    pub(crate) fn add_local(&mut self, file: LocalFile) -> Option<String> {
        let handle = self.fresh()?;
        self.entries.insert(handle.clone(), Entry::Local(file));
        Some(handle)
    }

    /// The handle of the server file `file`: the one its token already has,
    /// else a new one.
    pub(crate) fn server(&mut self, file: ServerFile) -> Option<String> {
        if let Some(handle) = self.tokens.get(&file.token) {
            return Some(handle.clone());
        }
        let handle = self.fresh()?;
        self.tokens.insert(file.token.clone(), handle.clone());
        self.entries.insert(handle.clone(), Entry::Server(file));
        Some(handle)
    }

    /// The handle of the delivered document `key`: the one it already has,
    /// else a new one.
    pub(crate) fn document(&mut self, key: &str) -> Option<String> {
        if let Some(handle) = self.documents.get(key) {
            return Some(handle.clone());
        }
        let handle = self.fresh()?;
        self.documents.insert(key.to_owned(), handle.clone());
        self.entries
            .insert(handle.clone(), Entry::Document(key.to_owned()));
        Some(handle)
    }

    pub(crate) fn local(&self, handle: &str) -> Option<&LocalFile> {
        match self.entries.get(handle)? {
            Entry::Local(file) => Some(file),
            Entry::Csv(_) | Entry::WorkMaterial(_) | Entry::Server(_) | Entry::Document(_) => None,
        }
    }

    pub(crate) fn local_mut(&mut self, handle: &str) -> Option<&mut LocalFile> {
        match self.entries.get_mut(handle)? {
            Entry::Local(file) => Some(file),
            Entry::Csv(_) | Entry::WorkMaterial(_) | Entry::Server(_) | Entry::Document(_) => None,
        }
    }

    pub(crate) fn server_file(&self, handle: &str) -> Option<&ServerFile> {
        match self.entries.get(handle)? {
            Entry::Server(file) => Some(file),
            Entry::Csv(_) | Entry::WorkMaterial(_) | Entry::Local(_) | Entry::Document(_) => None,
        }
    }

    /// Forgets the picked file `handle`; whether it was one.
    pub(crate) fn remove_local(&mut self, handle: &str) -> bool {
        if self.local(handle).is_none_or(|file| file.outstanding) {
            return false;
        }
        self.entries.remove(handle);
        true
    }

    /// How many handles the registry holds.
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    /// The document key of `handle`: what the data family presents a
    /// delivered document by. No command of this family reads it back yet,
    /// so outside the tests only that seam keeps it.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn document_key(&self, handle: &str) -> Option<&str> {
        match self.entries.get(handle)? {
            Entry::Document(key) => Some(key),
            Entry::Csv(_) | Entry::WorkMaterial(_) | Entry::Local(_) | Entry::Server(_) => None,
        }
    }
}

/// 128 bits of the system generator. `None` when it failed.
fn random() -> Option<[u8; 16]> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes)
}

/// A new handle: 128 random bits as unpadded base64url (22 characters).
pub(crate) fn new_handle() -> Option<String> {
    random().map(|bytes| URL_SAFE_NO_PAD.encode(bytes))
}

/// `NANO_CLOUD_HANDLE`: 22 characters of the base64url alphabet.
pub(crate) fn is_handle(value: &str) -> bool {
    value.len() == 22
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// A new idempotency key of an upload start: 128 random bits as 32
/// lower-case hex digits, the form the server takes (`IsUploadSessionId`).
pub(crate) fn new_upload_key() -> Option<String> {
    use std::fmt::Write as _;

    let bytes = random()?;
    let mut key = String::with_capacity(32);
    for byte in bytes {
        let _ = write!(key, "{byte:02x}");
    }
    Some(key)
}
