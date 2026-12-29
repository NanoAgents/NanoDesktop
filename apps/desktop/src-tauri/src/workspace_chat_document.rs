//! Chat documents v1 (ADR-116): the bytes of a chat's `.docx`/`.xlsx` for the built-in viewer and the atomic
//! write of a `.docx`. Files, scope and checks are those of chat files (ADR-074).

use super::*;

pub const CHAT_DOCUMENTS_PROTOCOL: u8 = 1;
const MAX_DOCUMENT_BYTES: u64 = 20 * 1024 * 1024;
/// A zip local file header. An encrypted Office file is an OLE container and does not start with it.
const ZIP_MAGIC: &[u8] = b"PK\x03\x04";
/// One write at a time: the revision check and the rename stay together.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Debug, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ChatDocumentCommand {
    Read {
        session_id: String,
        file_id: String,
    },
    Write {
        session_id: String,
        file_id: String,
        revision: String,
        data: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatDocumentResult {
    Document {
        protocol: u8,
        session_id: String,
        file_id: String,
        revision: String,
        data: String,
    },
    Written {
        protocol: u8,
        session_id: String,
        file_id: String,
        revision: String,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum DocumentError {
    File(ChatFilesError),
    Unsupported,
    Changed,
}

impl From<ChatFilesError> for DocumentError {
    fn from(error: ChatFilesError) -> Self {
        Self::File(error)
    }
}

impl From<DocumentError> for WorkspaceError {
    fn from(error: DocumentError) -> Self {
        match error {
            DocumentError::File(error) => error.into(),
            DocumentError::Unsupported => Self {
                code: "CHAT_DOCUMENT_UNSUPPORTED",
                message: "This document cannot be shown.",
                recoverable: true,
            },
            DocumentError::Changed => Self {
                code: "CHAT_DOCUMENT_CHANGED",
                message: "The file changed. Check it and decide again.",
                recoverable: true,
            },
        }
    }
}

fn revision_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The checked bytes of a document, its final path and its permissions.
fn load(
    entry: &Entry,
    scope: &FileScope,
    extensions: &[&str],
) -> Result<(Vec<u8>, PathBuf, fs::Permissions), DocumentError> {
    let opened = open_entry(entry, scope)?;
    // The name of the file that was opened decides, not the label.
    let extension = opened
        .canonical
        .file_name()
        .and_then(|name| extension_of(&name.to_string_lossy()));
    if !extension.is_some_and(|extension| extensions.contains(&extension.as_str()))
        || opened.len > MAX_DOCUMENT_BYTES
    {
        return Err(DocumentError::Unsupported);
    }
    let permissions = opened
        .file
        .metadata()
        .map_err(|_| ChatFilesError::Unavailable)?
        .permissions();
    let mut bytes = Vec::new();
    (&opened.file)
        .take(MAX_DOCUMENT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| ChatFilesError::Unavailable)?;
    if bytes.len() as u64 > MAX_DOCUMENT_BYTES || !bytes.starts_with(ZIP_MAGIC) {
        return Err(DocumentError::Unsupported);
    }
    Ok((bytes, opened.canonical, permissions))
}

/// Replaces a `.docx` whose bytes still have `revision`, through a sibling temporary file.
fn replace(
    entry: &Entry,
    scope: &FileScope,
    revision: &str,
    data: &[u8],
) -> Result<String, DocumentError> {
    if data.len() as u64 > MAX_DOCUMENT_BYTES || !data.starts_with(ZIP_MAGIC) {
        return Err(DocumentError::Unsupported);
    }
    let _guard = WRITING.lock().map_err(|_| ChatFilesError::Failed)?;
    let (_, path, permissions) = load(entry, scope, &["docx"])?;
    if permissions.readonly() {
        return Err(ChatFilesError::Failed.into());
    }
    let mut temporary_name: OsString = path
        .file_name()
        .ok_or(ChatFilesError::Failed)?
        .to_os_string();
    temporary_name.push(format!(".{}.part", Uuid::new_v4().simple()));
    let temporary = path.with_file_name(temporary_name);
    let result = swap(entry, scope, &temporary, &path, permissions, revision, data);
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn swap(
    entry: &Entry,
    scope: &FileScope,
    temporary: &Path,
    path: &Path,
    permissions: fs::Permissions,
    revision: &str,
    data: &[u8],
) -> Result<String, DocumentError> {
    use std::io::Write as _;
    let mut output =
        create_temporary(temporary, &permissions).map_err(|_| ChatFilesError::Failed)?;
    output
        .write_all(data)
        .and_then(|()| output.sync_all())
        .and_then(|()| output.set_permissions(permissions))
        .map_err(|_| ChatFilesError::Failed)?;
    drop(output);
    // Checked last, right before the rename.
    let (current, current_path, _) = load(entry, scope, &["docx"])?;
    if !same_path(&current_path, path) || revision_of(&current) != revision {
        return Err(DocumentError::Changed);
    }
    swap_in(temporary, path).map_err(|_| ChatFilesError::Failed)?;
    Ok(revision_of(data))
}

/// On Unix the file never has wider permissions than the original, not even
/// while it is written.
fn create_temporary(path: &Path, permissions: &fs::Permissions) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
        options.mode(permissions.mode() & 0o777);
    }
    #[cfg(not(unix))]
    let _ = permissions;
    options.open(path)
}

/// `ReplaceFileW` keeps the DACL of the replaced file; a rename would take the
/// folder's. The backup name is what keeps the original whole if it fails
/// halfway.
#[cfg(windows)]
fn swap_in(temporary: &Path, path: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt as _;
    use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;

    let wide =
        |path: &Path| -> Vec<u16> { path.as_os_str().encode_wide().chain(Some(0)).collect() };
    let backup = temporary.with_extension("bak");
    let (replaced, replacement, saved) = (wide(path), wide(temporary), wide(&backup));
    // SAFETY: the three paths are NUL-terminated UTF-16 buffers that outlive
    // the call; the two reserved pointers are null. No pointer is retained.
    let done = unsafe {
        ReplaceFileW(
            replaced.as_ptr(),
            replacement.as_ptr(),
            saved.as_ptr(),
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if done == 0 {
        let error = io::Error::last_os_error();
        if !path.exists() {
            let _ = fs::rename(&backup, path);
        }
        return Err(error);
    }
    let _ = fs::remove_file(&backup);
    Ok(())
}

#[cfg(not(windows))]
fn swap_in(temporary: &Path, path: &Path) -> io::Result<()> {
    fs::rename(temporary, path)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, DocumentError> + Send + 'static,
) -> Result<T, WorkspaceError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| WorkspaceError::runtime())?
        .map_err(WorkspaceError::from)
}

pub(crate) async fn run_chat_document(
    host: &HostState,
    command: ChatDocumentCommand,
) -> Result<ChatDocumentResult, WorkspaceError> {
    if host.safe_mode {
        return Err(WorkspaceError::safe_mode());
    }
    let registry = Arc::clone(&host.workspace.inner.chat_files);
    match command {
        ChatDocumentCommand::Read {
            session_id,
            file_id,
        } => {
            let scope = files_scope(host, &session_id)?;
            let entry = known_entry(&registry, &session_id, &file_id)?;
            let (bytes, ..) = blocking(move || load(&entry, &scope, &["docx", "xlsx"])).await?;
            Ok(ChatDocumentResult::Document {
                protocol: CHAT_DOCUMENTS_PROTOCOL,
                session_id,
                file_id,
                revision: revision_of(&bytes),
                data: base64::engine::general_purpose::STANDARD.encode(bytes),
            })
        }
        ChatDocumentCommand::Write {
            session_id,
            file_id,
            revision,
            data,
        } => {
            if data.len() as u64 > MAX_DOCUMENT_BYTES.div_ceil(3) * 4 {
                return Err(DocumentError::Unsupported.into());
            }
            let scope = files_scope(host, &session_id)?;
            let entry = known_entry(&registry, &session_id, &file_id)?;
            let revision = blocking(move || {
                let data = base64::engine::general_purpose::STANDARD
                    .decode(data)
                    .map_err(|_| ChatFilesError::Invalid)?;
                replace(&entry, &scope, &revision, &data)
            })
            .await?;
            Ok(ChatDocumentResult::Written {
                protocol: CHAT_DOCUMENTS_PROTOCOL,
                session_id,
                file_id,
                revision,
            })
        }
    }
}

#[tauri::command]
pub async fn workspace_chat_document_v1(
    host: tauri::State<'_, HostState>,
    command: ChatDocumentCommand,
) -> Result<ChatDocumentResult, WorkspaceError> {
    run_chat_document(&host, command).await
}

#[cfg(test)]
#[path = "workspace_chat_document_tests.rs"]
mod tests;
