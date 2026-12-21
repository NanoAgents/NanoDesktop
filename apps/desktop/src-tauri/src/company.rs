//! Isolated company Nano web portal window (ADR-099, `contracts/nano-company-v1.ts`).
//!
//! - Separate from `NanoHost`, public `nano-cloud`, `SiteBrowser`, OAuth,
//!   credential storage, relay, remote access, dictation and updater.
//! - Only the local `main` window on an app origin may call these commands
//!   (`navigation_guard`); safe mode, shutdown, remote browsers and platforms
//!   without isolated per-window WebView profiles fail closed with
//!   `unavailable`.
//! - Stores only one validated canonical HTTPS DNS origin in a local
//!   non-synced JSON file (`nano-company-v1.json`), written atomically.
//! - Opens only manually (`nano-company`), with no IPC, all WebView
//!   permissions denied, strict exact-origin HTTPS navigation only, secondary
//!   windows, downloads and drag-and-drop disabled, and no public or
//!   system-browser fallback.
//! - Creates a fresh disposable WebView profile directory directly inside the
//!   host-owned `nano-company` local root on every open; never reuses a
//!   profile after close and cleans up only owned plain directories without
//!   following symlinks or junctions.

use std::ffi::OsStr;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::future::Future;
use std::io::{self, ErrorKind, Read as _, Write as _};
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Manager, Runtime, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    Window, WindowEvent,
};
use tokio::sync::Mutex as AsyncMutex;

use crate::state::HostState;

/// The window label. Never listed in any capability file.
pub(crate) const COMPANY_LABEL: &str = "nano-company";
const MAIN_WINDOW: &str = "main";
const ABOUT_BLANK: &str = "about:blank";
const CONFIG_FILE: &str = "nano-company-v1.json";
const CONFIG_VERSION: u8 = 1;
const MAX_CONFIG_BYTES: usize = 4096;
const MAX_ORIGIN_BYTES: usize = 512;
const MAX_DNS_HOST_BYTES: usize = 253;
const MAX_DNS_LABEL_BYTES: usize = 63;
const PROFILE_ROOT_DIR: &str = "nano-company";
const PROFILE_PREFIX: &str = "profile-";
const NANO_PUBLIC_SITE: &str = "nanoagents.ru";
const HARDEN_TIMEOUT: Duration = Duration::from_secs(5);

/// Only platforms where Tauri/Wry honors per-window `data_directory` isolation
/// and where this host installs an explicit permission-deny handler are
/// admitted. Other platforms (including macOS WKWebView, which ignores
/// `data_directory`) fail closed with [`CompanyError::Unavailable`].
pub(crate) const WEBVIEW_ISOLATION_SUPPORTED: bool = cfg!(any(windows, target_os = "linux"));

/// Defense-in-depth script injected before page scripts in `nano-company` to
/// cancel DOM drag-and-drop alongside Tauri's default native drop interceptor.
const BLOCK_DRAG_DROP_SCRIPT: &str = r#"(() => {
  const stop = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.dataTransfer) {
      try {
        event.dataTransfer.dropEffect = 'none';
      } catch {}
    }
  };
  for (const name of ['dragenter', 'dragover', 'drop']) {
    window.addEventListener(name, stop, true);
    document.addEventListener(name, stop, true);
  }
})();"#;

/// Status returned by every `nano_company_*_v1` command.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCompanyStatusV1 {
    pub origin: Option<String>,
    pub open: bool,
}

/// Serialized string errors of `contracts/nano-company-v1.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CompanyError {
    InvalidAddress,
    Unavailable,
    Changed,
    CloseFirst,
    Storage,
    OpenFailed,
}

/// Raw top-level JSON payload passed to `invoke(command, args)` without a
/// `request` wrapper.
///
/// Capturing the top-level JSON object through a custom `CommandArg` lets the
/// commands enforce safe mode and platform availability first, reject unknown
/// top-level fields, and distinguish an omitted `expected` key from an
/// explicit `expected: null`.
pub struct TopLevelPayload(Option<Value>);

impl std::fmt::Debug for TopLevelPayload {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("TopLevelPayload(<redacted>)")
    }
}

impl<'de, R: Runtime> tauri::ipc::CommandArg<'de, R> for TopLevelPayload {
    fn from_command(
        command: tauri::ipc::CommandItem<'de, R>,
    ) -> Result<Self, tauri::ipc::InvokeError> {
        let value = if let tauri::ipc::InvokeBody::Json(value) = command.message.payload() {
            Some(value.clone())
        } else {
            None
        };
        Ok(Self(value))
    }
}

#[derive(Debug, PartialEq, Eq)]
struct SaveArgs {
    origin: String,
    expected: Option<String>,
}

fn parse_status_args(payload: TopLevelPayload) -> Result<(), CompanyError> {
    match payload.0 {
        Some(Value::Null) => Ok(()),
        Some(Value::Object(map)) if map.is_empty() => Ok(()),
        _ => Err(CompanyError::InvalidAddress),
    }
}

fn parse_save_args(payload: TopLevelPayload) -> Result<SaveArgs, CompanyError> {
    let Some(Value::Object(mut map)) = payload.0 else {
        return Err(CompanyError::InvalidAddress);
    };
    if map.len() != 2 {
        return Err(CompanyError::InvalidAddress);
    }
    let Some(Value::String(origin)) = map.remove("origin") else {
        return Err(CompanyError::InvalidAddress);
    };
    let expected = match map.remove("expected") {
        Some(Value::Null) => None,
        Some(Value::String(value)) => Some(value),
        _ => return Err(CompanyError::InvalidAddress),
    };
    Ok(SaveArgs { origin, expected })
}

fn parse_expected_args(payload: TopLevelPayload) -> Result<String, CompanyError> {
    let Some(Value::Object(mut map)) = payload.0 else {
        return Err(CompanyError::InvalidAddress);
    };
    if map.len() != 1 {
        return Err(CompanyError::InvalidAddress);
    }
    let Some(Value::String(expected)) = map.remove("expected") else {
        return Err(CompanyError::InvalidAddress);
    };
    Ok(expected)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredCompanyConfig {
    version: u8,
    origin: String,
}

fn is_invisible_or_format(character: char) -> bool {
    let code = character as u32;
    matches!(
        character,
        '\u{00AD}'
            | '\u{034F}'
            | '\u{061C}'
            | '\u{115F}'..='\u{1160}'
            | '\u{17B4}'..='\u{17B5}'
            | '\u{180B}'..='\u{180F}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{3164}'
            | '\u{FE00}'..='\u{FE0F}'
            | '\u{FEFF}'
            | '\u{FFA0}'
            | '\u{FFF0}'..='\u{FFFF}'
            | '\u{E0000}'..='\u{E01EF}'
            | '\u{FDD0}'..='\u{FDEF}'
    ) || (code & 0xFFFE) == 0xFFFE
}

fn is_forbidden_host(host: &str) -> bool {
    let host = host.trim_end_matches('.');
    let matches_domain = |domain: &str| {
        host.eq_ignore_ascii_case(domain)
            || host
                .len()
                .checked_sub(domain.len() + 1)
                .is_some_and(|split| {
                    host.as_bytes()[split] == b'.' && host[split + 1..].eq_ignore_ascii_case(domain)
                })
    };
    matches_domain("localhost")
        || matches_domain(NANO_PUBLIC_SITE)
        || matches_domain("tauri.localhost")
        || matches_domain("piui-plugin.localhost")
        || matches_domain("asset.localhost")
        || matches_domain("ipc.localhost")
}

fn is_valid_dns_host(host: &str) -> bool {
    if host.is_empty()
        || host.len() > MAX_DNS_HOST_BYTES
        || host.starts_with('.')
        || host.ends_with('.')
        || host.contains('[')
        || host.contains(']')
        || host.contains(':')
        || host.parse::<Ipv4Addr>().is_ok()
    {
        return false;
    }
    let mut last_label = "";
    for label in host.split('.') {
        if label.is_empty()
            || label.len() > MAX_DNS_LABEL_BYTES
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
        {
            return false;
        }
        last_label = label;
    }
    !last_label.bytes().all(|byte| byte.is_ascii_digit())
}

/// Validates and canonicalizes a company portal origin (`https://<dns-host>[:<port>]`).
///
/// Accepts local DNS names (including single-label internal hostnames and
/// `.local`/`.internal` domains) and an explicit non-zero port. Rejects
/// non-HTTPS schemes, paths beyond an optional single trailing `/`, queries,
/// fragments, userinfo, IPv4/IPv6 literals, whitespace, control or invisible
/// characters, WHATWG parser traps, internal hosts and public `nanoagents.ru`.
pub(crate) fn validate_company_origin(raw: &str) -> Result<Url, CompanyError> {
    if raw.is_empty() || raw.len() > MAX_ORIGIN_BYTES {
        return Err(CompanyError::InvalidAddress);
    }
    if raw.chars().any(|character| {
        character.is_control()
            || character.is_whitespace()
            || is_invisible_or_format(character)
            || matches!(character, '\u{3002}' | '\u{FF0E}' | '\u{FF61}')
    }) {
        return Err(CompanyError::InvalidAddress);
    }
    let bytes = raw.as_bytes();
    if bytes.len() <= 8 || !bytes[..8].eq_ignore_ascii_case(b"https://") {
        return Err(CompanyError::InvalidAddress);
    }
    let rest = &raw[8..];
    let authority = rest.strip_suffix('/').unwrap_or(rest);
    if authority.is_empty()
        || authority
            .bytes()
            .any(|byte| matches!(byte, b'/' | b'\\' | b'?' | b'#' | b'@' | b'%' | b'[' | b']'))
    {
        return Err(CompanyError::InvalidAddress);
    }
    let mut parts = authority.split(':');
    let raw_host = parts.next().unwrap_or("");
    let raw_port = parts.next();
    if parts.next().is_some()
        || raw_host.is_empty()
        || raw_host.starts_with('.')
        || raw_host.ends_with('.')
        || raw_host.contains("..")
    {
        return Err(CompanyError::InvalidAddress);
    }
    let parsed_port = match raw_port {
        None => None,
        Some(port_str) => {
            if port_str.is_empty()
                || port_str.len() > 5
                || port_str.starts_with('0')
                || !port_str.bytes().all(|byte| byte.is_ascii_digit())
            {
                return Err(CompanyError::InvalidAddress);
            }
            let port = port_str
                .parse::<u16>()
                .map_err(|_| CompanyError::InvalidAddress)?;
            if port == 0 {
                return Err(CompanyError::InvalidAddress);
            }
            Some(port)
        }
    };
    let candidate = format!("https://{authority}");
    let url = Url::parse(&candidate).map_err(|_| CompanyError::InvalidAddress)?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(CompanyError::InvalidAddress);
    }
    let Some(host) = url.host_str() else {
        return Err(CompanyError::InvalidAddress);
    };
    if !is_valid_dns_host(host)
        || is_forbidden_host(host)
        || crate::navigation_guard::is_plugin_url(&url)
    {
        return Err(CompanyError::InvalidAddress);
    }
    match parsed_port {
        Some(port) if url.port_or_known_default() != Some(port) => {
            return Err(CompanyError::InvalidAddress);
        }
        None if url.port().is_some() => return Err(CompanyError::InvalidAddress),
        _ => {}
    }
    let canonical = url.origin().ascii_serialization();
    if !canonical.starts_with("https://") {
        return Err(CompanyError::InvalidAddress);
    }
    Ok(url)
}

/// Whether `nano-company` may navigate to `url`: strictly `about:blank` or
/// `https` on the exact saved canonical origin (same host and port, no
/// subdomains, no credentials, no internal or public Nano hosts).
pub(crate) fn navigation_allowed(url: &Url, allowed_origin: &str) -> bool {
    if url.as_str() == ABOUT_BLANK {
        return true;
    }
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if !is_valid_dns_host(host)
        || is_forbidden_host(host)
        || crate::navigation_guard::is_plugin_url(url)
    {
        return false;
    }
    url.origin().ascii_serialization() == allowed_origin
}

fn window_title(url: &Url) -> String {
    let host = url.host_str().unwrap_or("");
    match url.port() {
        Some(port) => format!("Нано · {host}:{port}"),
        None => format!("Нано · {host}"),
    }
}

/// Whether `path` is itself a plain directory (never a symlink, junction or
/// other reparse point).
fn is_plain_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| {
        metadata.is_dir() && !metadata.file_type().is_symlink() && !is_reparse_point(&metadata)
    })
}

/// Whether `path` is itself a plain regular file (never a symlink, junction or
/// directory).
fn is_plain_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| {
        metadata.is_file() && !metadata.file_type().is_symlink() && !is_reparse_point(&metadata)
    })
}

#[cfg(windows)]
fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt as _;
    /// `FILE_ATTRIBUTE_REPARSE_POINT`.
    const REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &fs::Metadata) -> bool {
    false
}

/// Whether `name` is a disposable profile folder created by this module:
/// `profile-<32 lowercase hex digits>`.
fn is_owned_name(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    name.strip_prefix(PROFILE_PREFIX).is_some_and(|id| {
        id.len() == 32
            && id
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

fn is_owned_plain_folder(root: &Path, folder: &Path) -> bool {
    folder.parent() == Some(root)
        && folder.file_name().is_some_and(is_owned_name)
        && is_plain_directory(root)
        && is_plain_directory(folder)
}

fn create_private_dir_all(path: &Path) -> io::Result<()> {
    let mut builder = DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn create_private_dir(path: &Path) -> io::Result<()> {
    let builder = &mut DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(path)
}

/// Creates a brand-new disposable profile directory directly inside `root`,
/// verifying that `root` (and its existing parent) are plain directories.
fn create_profile(root: &Path) -> Result<PathBuf, CompanyError> {
    if let Some(parent) = root.parent()
        && parent.exists()
        && !is_plain_directory(parent)
    {
        return Err(CompanyError::OpenFailed);
    }
    create_private_dir_all(root).map_err(|_| CompanyError::OpenFailed)?;
    if !is_plain_directory(root) {
        return Err(CompanyError::OpenFailed);
    }
    let dir = root.join(format!("{PROFILE_PREFIX}{}", uuid::Uuid::new_v4().simple()));
    create_private_dir(&dir).map_err(|_| CompanyError::OpenFailed)?;
    if !is_owned_plain_folder(root, &dir) {
        return Err(CompanyError::OpenFailed);
    }
    Ok(dir)
}

/// Owned disposable profile folders directly inside plain directory `root`,
/// excluding `keep`.
fn owned_folders(root: &Path, keep: Option<&Path>) -> Vec<PathBuf> {
    if !is_plain_directory(root) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter(|entry| is_owned_name(&entry.file_name()))
        .map(|entry| entry.path())
        .filter(|path| Some(path.as_path()) != keep && is_plain_directory(path))
        .collect()
}

/// Safely removes owned plain folders directly inside plain directory `root`,
/// re-verifying ownership and reparse status on every retry attempt.
fn remove_owned(root: &Path, folders: &[PathBuf]) {
    let mut remaining: Vec<&Path> = folders.iter().map(PathBuf::as_path).collect();
    for attempt in 0..5 {
        remaining.retain(|&folder| {
            if !is_owned_plain_folder(root, folder) {
                return false;
            }
            matches!(
                fs::remove_dir_all(folder),
                Err(error) if error.kind() != ErrorKind::NotFound
            )
        });
        if remaining.is_empty() || attempt + 1 == 5 {
            break;
        }
        std::thread::sleep(Duration::from_millis(300 * (attempt + 1)));
    }
}

fn spawn_remove_owned(root: PathBuf, folders: Vec<PathBuf>) {
    if folders.is_empty() {
        return;
    }
    std::thread::spawn(move || remove_owned(&root, &folders));
}

fn load_stored_origin(config_path: &Path) -> Result<Option<String>, CompanyError> {
    if let Some(parent) = config_path.parent()
        && parent.exists()
        && !is_plain_directory(parent)
    {
        return Err(CompanyError::Storage);
    }
    let metadata = match fs::symlink_metadata(config_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(CompanyError::Storage),
    };
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || is_reparse_point(&metadata)
        || metadata.len() > MAX_CONFIG_BYTES as u64
    {
        return Err(CompanyError::Storage);
    }
    let file = File::open(config_path).map_err(|_| CompanyError::Storage)?;
    let mut bytes = Vec::new();
    file.take((MAX_CONFIG_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| CompanyError::Storage)?;
    if bytes.len() > MAX_CONFIG_BYTES {
        return Err(CompanyError::Storage);
    }
    let stored: StoredCompanyConfig =
        serde_json::from_slice(&bytes).map_err(|_| CompanyError::Storage)?;
    if stored.version != CONFIG_VERSION {
        return Err(CompanyError::Storage);
    }
    let validated = validate_company_origin(&stored.origin).map_err(|_| CompanyError::Storage)?;
    if validated.origin().ascii_serialization() != stored.origin {
        return Err(CompanyError::Storage);
    }
    Ok(Some(stored.origin))
}

fn write_new_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

fn save_stored_origin(config_path: &Path, origin: &str) -> Result<(), CompanyError> {
    let parent = config_path
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .ok_or(CompanyError::Storage)?;
    create_private_dir_all(parent).map_err(|_| CompanyError::Storage)?;
    if !is_plain_directory(parent) {
        return Err(CompanyError::Storage);
    }
    match fs::symlink_metadata(config_path) {
        Ok(metadata)
            if !metadata.is_file()
                || metadata.file_type().is_symlink()
                || is_reparse_point(&metadata) =>
        {
            return Err(CompanyError::Storage);
        }
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(_) => return Err(CompanyError::Storage),
    }
    let bytes = serde_json::to_vec_pretty(&StoredCompanyConfig {
        version: CONFIG_VERSION,
        origin: origin.to_owned(),
    })
    .map_err(|_| CompanyError::Storage)?;
    let temp = parent.join(format!(
        ".{CONFIG_FILE}.{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));
    let written = write_new_private(&temp, &bytes).and_then(|()| fs::rename(&temp, config_path));
    if written.is_err() {
        let _ = fs::remove_file(&temp);
        return Err(CompanyError::Storage);
    }
    #[cfg(unix)]
    if let Ok(dir) = File::open(parent) {
        let _ = dir.sync_all();
    }
    Ok(())
}

fn remove_stored_origin(config_path: &Path) -> Result<(), CompanyError> {
    if let Some(parent) = config_path.parent()
        && parent.exists()
        && !is_plain_directory(parent)
    {
        return Err(CompanyError::Storage);
    }
    match fs::symlink_metadata(config_path) {
        Ok(_) if !is_plain_file(config_path) => return Err(CompanyError::Storage),
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(CompanyError::Storage),
    }
    match fs::remove_file(config_path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err(CompanyError::Storage),
    }
}

/// One live `nano-company` window created by this host.
pub(crate) trait CompanyWindowInstance: Send {
    fn is_open(&self) -> bool;
    fn focus(&self);
    fn close_and_forget(&self);
}

struct TauriCompanyWindow<R: Runtime> {
    window: WebviewWindow<R>,
    destroyed: Arc<AtomicBool>,
}

impl<R: Runtime> CompanyWindowInstance for TauriCompanyWindow<R> {
    fn is_open(&self) -> bool {
        !self.destroyed.load(Ordering::Acquire)
            && self.window.get_webview_window(COMPANY_LABEL).is_some()
    }

    fn focus(&self) {
        let _ = self.window.unminimize();
        let _ = self.window.show();
        let _ = self.window.set_focus();
    }

    fn close_and_forget(&self) {
        self.destroyed.store(true, Ordering::Release);
        let _ = self.window.clear_all_browsing_data();
        let _ = self.window.destroy();
    }
}

/// Installs platform-level permission denials on the freshly created
/// `nano-company` WebView before any remote URL is loaded. Fails closed on any
/// error or timeout.
async fn harden_platform_webview<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_STATE_DENY;
        use webview2_com::PermissionRequestedEventHandler;

        let (send, receive) = tokio::sync::oneshot::channel();
        let dispatch = window.with_webview(move |platform| {
            let handler =
                PermissionRequestedEventHandler::create(Box::new(move |_sender, args| {
                    if let Some(args) = args {
                        // SAFETY: `args` is a valid WebView2 COM interface pointer for
                        // the duration of this PermissionRequested callback.
                        unsafe {
                            args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                        }
                    }
                    Ok(())
                }));
            // SAFETY: `with_webview` runs on WebView2's UI thread and keeps
            // `platform.controller()` alive for this callback.
            let installed = unsafe {
                platform
                    .controller()
                    .CoreWebView2()
                    .is_ok_and(|core| core.add_PermissionRequested(&handler, &mut 0).is_ok())
            };
            let _ = send.send(installed);
        });
        if dispatch.is_err() {
            return false;
        }
        matches!(
            tokio::time::timeout(HARDEN_TIMEOUT, receive).await,
            Ok(Ok(true))
        )
    }
    #[cfg(target_os = "linux")]
    {
        use webkit2gtk::{PermissionRequestExt, SettingsExt, WebViewExt};

        let (send, receive) = tokio::sync::oneshot::channel();
        let dispatch = window.with_webview(move |platform| {
            let view = platform.inner();
            if let Some(settings) = view.settings() {
                settings.set_enable_media_stream(false);
            }
            view.connect_permission_request(|_view, request| {
                request.deny();
                true
            });
            let _ = send.send(true);
        });
        if dispatch.is_err() {
            return false;
        }
        matches!(
            tokio::time::timeout(HARDEN_TIMEOUT, receive).await,
            Ok(Ok(true))
        )
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = window;
        false
    }
}

struct WindowLaunchSpec {
    target_url: Url,
    allowed_origin: String,
    profile_dir: PathBuf,
    serial: u64,
    open_generation: u64,
}

async fn build_tauri_window<R: Runtime>(
    app: &AppHandle<R>,
    state: Arc<Mutex<CompanyState>>,
    profile_root: PathBuf,
    spec: WindowLaunchSpec,
) -> Result<Box<dyn CompanyWindowInstance>, CompanyError> {
    if !WEBVIEW_ISOLATION_SUPPORTED {
        return Err(CompanyError::Unavailable);
    }
    if !navigation_allowed(&spec.target_url, &spec.allowed_origin) {
        return Err(CompanyError::InvalidAddress);
    }
    if app.get_webview_window(COMPANY_LABEL).is_some() {
        return Err(CompanyError::CloseFirst);
    }
    let blank_url = Url::parse(ABOUT_BLANK).map_err(|_| CompanyError::OpenFailed)?;
    let page_load_blank = blank_url.clone();
    let allowed_nav = spec.allowed_origin.clone();
    let allowed_load = spec.allowed_origin.clone();
    let data_dir = piui_runtime::script_runner::process_directory(&spec.profile_dir);

    let builder = WebviewWindowBuilder::new(app, COMPANY_LABEL, WebviewUrl::External(blank_url))
        .title(window_title(&spec.target_url))
        .inner_size(1100.0, 760.0)
        .min_inner_size(480.0, 360.0)
        .devtools(false)
        .data_directory(data_dir)
        .initialization_script(BLOCK_DRAG_DROP_SCRIPT)
        .on_navigation(move |target| navigation_allowed(target, &allowed_nav))
        .on_page_load(move |view, payload| {
            if !navigation_allowed(payload.url(), &allowed_load) {
                let _ = view.navigate(page_load_blank.clone());
            }
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false);
    #[cfg(windows)]
    // Wry disables SmartScreen by default. Keep it enabled on external sites.
    let builder = builder.additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI");

    let window = builder.build().map_err(|error| match error {
        tauri::Error::WindowLabelAlreadyExists(_) | tauri::Error::WebviewLabelAlreadyExists(_) => {
            CompanyError::CloseFirst
        }
        _ => CompanyError::OpenFailed,
    })?;
    let destroyed = Arc::new(AtomicBool::new(false));
    let destroyed_flag = Arc::clone(&destroyed);
    let close_view = window.clone();
    let event_state = Arc::clone(&state);
    let event_root = profile_root;
    let event_profile = spec.profile_dir;
    let serial = spec.serial;
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { .. } => {
            let _ = close_view.clear_all_browsing_data();
        }
        WindowEvent::Destroyed => {
            destroyed_flag.store(true, Ordering::Release);
            {
                let mut guard = event_state.lock().unwrap_or_else(PoisonError::into_inner);
                if guard
                    .window
                    .as_ref()
                    .is_some_and(|active| active.serial == serial)
                {
                    guard.window = None;
                    guard.generation = guard.generation.saturating_add(1);
                }
            }
            spawn_remove_owned(event_root.clone(), vec![event_profile.clone()]);
        }
        _ => {}
    });

    if !harden_platform_webview(&window).await {
        destroyed.store(true, Ordering::Release);
        let _ = window.clear_all_browsing_data();
        let _ = window.destroy();
        return Err(CompanyError::OpenFailed);
    }

    let pre_nav_refusal = {
        let guard = state.lock().unwrap_or_else(PoisonError::into_inner);
        if guard.shutting_down {
            Some(CompanyError::Unavailable)
        } else if destroyed.load(Ordering::Acquire) {
            Some(CompanyError::OpenFailed)
        } else if guard.generation != spec.open_generation
            || guard.origin.as_deref() != Some(spec.allowed_origin.as_str())
        {
            Some(CompanyError::Changed)
        } else {
            None
        }
    };
    if let Some(error) = pre_nav_refusal {
        destroyed.store(true, Ordering::Release);
        let _ = window.clear_all_browsing_data();
        let _ = window.destroy();
        return Err(error);
    }

    if window.navigate(spec.target_url).is_err() {
        destroyed.store(true, Ordering::Release);
        let _ = window.clear_all_browsing_data();
        let _ = window.destroy();
        return Err(CompanyError::OpenFailed);
    }

    Ok(Box::new(TauriCompanyWindow { window, destroyed }))
}

struct ActiveWindow {
    serial: u64,
    origin: String,
    profile_dir: PathBuf,
    instance: Box<dyn CompanyWindowInstance>,
}

#[derive(Default)]
struct CompanyState {
    generation: u64,
    built: u64,
    origin: Option<String>,
    window: Option<ActiveWindow>,
    shutting_down: bool,
}

impl CompanyState {
    fn reconcile_closed(&mut self) -> Vec<PathBuf> {
        let mut remove = Vec::new();
        if let Some(active) = self.window.take_if(|active| !active.instance.is_open()) {
            self.generation = self.generation.saturating_add(1);
            remove.push(active.profile_dir);
        }
        remove
    }
}

/// Host state for the isolated company Nano portal window.
pub struct CompanyHost {
    supported: bool,
    config_path: PathBuf,
    profile_root: PathBuf,
    operation: AsyncMutex<()>,
    state: Arc<Mutex<CompanyState>>,
}

impl CompanyHost {
    fn new(local_root: Option<PathBuf>, safe_mode: bool, platform_supported: bool) -> Self {
        let supported = platform_supported && !safe_mode && local_root.is_some();
        let base = local_root.unwrap_or_default();
        let config_path = base.join(CONFIG_FILE);
        let profile_root = base.join(PROFILE_ROOT_DIR);
        let initial_origin = if supported {
            load_stored_origin(&config_path).ok().flatten()
        } else {
            None
        };
        let state = CompanyState {
            origin: initial_origin,
            ..CompanyState::default()
        };
        Self {
            supported,
            config_path,
            profile_root,
            operation: AsyncMutex::new(()),
            state: Arc::new(Mutex::new(state)),
        }
    }

    fn lock(&self) -> MutexGuard<'_, CompanyState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn sweep_stale_on_startup(&self) {
        if !self.supported {
            return;
        }
        let stale = owned_folders(&self.profile_root, None);
        spawn_remove_owned(self.profile_root.clone(), stale);
    }

    fn begin_shutdown(&self) -> (bool, Option<ExitCleanup>) {
        let active = {
            let mut state = self.lock();
            state.shutting_down = true;
            state.generation = state.generation.saturating_add(1);
            state.window.take()
        };
        let mut folders = Vec::new();
        let closed_active = active.is_some();
        if let Some(active) = active {
            active.instance.close_and_forget();
            folders.push(active.profile_dir);
        }
        let cleanup = self.supported.then(|| ExitCleanup {
            profile_root: self.profile_root.clone(),
            folders,
        });
        (closed_active, cleanup)
    }

    fn sync_disk_origin(
        &self,
        state: &mut CompanyState,
    ) -> Result<(Option<String>, Option<ActiveWindow>), CompanyError> {
        let disk_origin = load_stored_origin(&self.config_path)?;
        if state.origin != disk_origin {
            state.origin.clone_from(&disk_origin);
            state.generation = state.generation.saturating_add(1);
        }
        let stale = state
            .window
            .take_if(|active| disk_origin.as_deref() != Some(active.origin.as_str()));
        if stale.is_some() {
            state.generation = state.generation.saturating_add(1);
        }
        Ok((disk_origin, stale))
    }

    fn close_stale_and_sweep(&self, stale: Option<ActiveWindow>, mut to_remove: Vec<PathBuf>) {
        if let Some(stale) = stale {
            stale.instance.close_and_forget();
            if !to_remove.contains(&stale.profile_dir) {
                to_remove.push(stale.profile_dir);
            }
        }
        spawn_remove_owned(self.profile_root.clone(), to_remove);
    }

    async fn status(&self, blocked: bool) -> Result<NanoCompanyStatusV1, CompanyError> {
        if !self.supported || blocked {
            return Err(CompanyError::Unavailable);
        }
        let (result, stale, to_remove) = {
            let mut state = self.lock();
            let to_remove = state.reconcile_closed();
            if state.shutting_down {
                (Err(CompanyError::Unavailable), None, to_remove)
            } else {
                match self.sync_disk_origin(&mut state) {
                    Ok((origin, stale)) => {
                        let open = state.window.is_some();
                        (Ok(NanoCompanyStatusV1 { origin, open }), stale, to_remove)
                    }
                    Err(error) => (Err(error), None, to_remove),
                }
            }
        };
        self.close_stale_and_sweep(stale, to_remove);
        result
    }

    async fn save(
        &self,
        args: SaveArgs,
        blocked: impl Fn() -> bool,
    ) -> Result<NanoCompanyStatusV1, CompanyError> {
        if !self.supported || blocked() {
            return Err(CompanyError::Unavailable);
        }
        let normalized = validate_company_origin(&args.origin)?
            .origin()
            .ascii_serialization();
        let _op = self.operation.lock().await;
        if !self.supported || blocked() {
            return Err(CompanyError::Unavailable);
        }
        let (result, stale, to_remove) = {
            let mut state = self.lock();
            let to_remove = state.reconcile_closed();
            let (outcome, stale) = if state.shutting_down {
                (Err(CompanyError::Unavailable), None)
            } else {
                match self.sync_disk_origin(&mut state) {
                    Err(error) => (Err(error), None),
                    Ok((current, stale)) if current.as_deref() != args.expected.as_deref() => {
                        (Err(CompanyError::Changed), stale)
                    }
                    Ok((_, stale)) if stale.is_some() || state.window.is_some() => {
                        (Err(CompanyError::CloseFirst), stale)
                    }
                    Ok((_, stale)) => {
                        let outcome =
                            save_stored_origin(&self.config_path, &normalized).map(|()| {
                                state.origin = Some(normalized.clone());
                                state.generation = state.generation.saturating_add(1);
                                NanoCompanyStatusV1 {
                                    origin: Some(normalized),
                                    open: false,
                                }
                            });
                        (outcome, stale)
                    }
                }
            };
            (outcome, stale, to_remove)
        };
        self.close_stale_and_sweep(stale, to_remove);
        result
    }

    async fn forget(
        &self,
        expected: String,
        blocked: impl Fn() -> bool,
    ) -> Result<NanoCompanyStatusV1, CompanyError> {
        if !self.supported || blocked() {
            return Err(CompanyError::Unavailable);
        }
        let _op = self.operation.lock().await;
        if !self.supported || blocked() {
            return Err(CompanyError::Unavailable);
        }
        let (result, stale, mut to_remove) = {
            let mut state = self.lock();
            let to_remove = state.reconcile_closed();
            let (outcome, stale) = if state.shutting_down {
                (Err(CompanyError::Unavailable), None)
            } else {
                match self.sync_disk_origin(&mut state) {
                    Err(error) => (Err(error), None),
                    Ok((current, stale)) if current.as_deref() != Some(expected.as_str()) => {
                        (Err(CompanyError::Changed), stale)
                    }
                    Ok((_, stale)) if stale.is_some() || state.window.is_some() => {
                        (Err(CompanyError::CloseFirst), stale)
                    }
                    Ok((_, stale)) => {
                        let outcome = remove_stored_origin(&self.config_path).map(|()| {
                            state.origin = None;
                            state.generation = state.generation.saturating_add(1);
                            NanoCompanyStatusV1 {
                                origin: None,
                                open: false,
                            }
                        });
                        (outcome, stale)
                    }
                }
            };
            (outcome, stale, to_remove)
        };
        if result.is_ok() {
            for leftover in owned_folders(&self.profile_root, None) {
                if !to_remove.contains(&leftover) {
                    to_remove.push(leftover);
                }
            }
        }
        self.close_stale_and_sweep(stale, to_remove);
        result
    }

    async fn open_with<F, Fut>(
        &self,
        expected: String,
        blocked: impl Fn() -> bool,
        build: F,
    ) -> Result<NanoCompanyStatusV1, CompanyError>
    where
        F: FnOnce(WindowLaunchSpec) -> Fut,
        Fut: Future<Output = Result<Box<dyn CompanyWindowInstance>, CompanyError>>,
    {
        if !self.supported || blocked() {
            return Err(CompanyError::Unavailable);
        }
        let _op = self.operation.lock().await;
        if !self.supported || blocked() {
            return Err(CompanyError::Unavailable);
        }

        enum OpenPlan {
            Focused(NanoCompanyStatusV1),
            Launch {
                url: Url,
                origin: String,
                serial: u64,
                generation: u64,
            },
        }

        let (plan, stale, to_remove) = {
            let mut state = self.lock();
            let mut to_remove = state.reconcile_closed();
            let (outcome, stale) = if state.shutting_down {
                (Err(CompanyError::Unavailable), None)
            } else {
                match self.sync_disk_origin(&mut state) {
                    Err(error) => (Err(error), None),
                    Ok((current, stale)) if current.as_deref() != Some(expected.as_str()) => {
                        (Err(CompanyError::Changed), stale)
                    }
                    Ok((_, stale)) if stale.is_some() => (Err(CompanyError::CloseFirst), stale),
                    Ok((_, stale)) => {
                        let outcome = match validate_company_origin(&expected) {
                            Err(error) => Err(error),
                            Ok(url) => {
                                let canonical = url.origin().ascii_serialization();
                                if canonical != expected {
                                    Err(CompanyError::Changed)
                                } else if let Some(active) = state.window.as_ref()
                                    && active.origin == expected
                                    && active.instance.is_open()
                                {
                                    active.instance.focus();
                                    Ok(OpenPlan::Focused(NanoCompanyStatusV1 {
                                        origin: Some(expected),
                                        open: true,
                                    }))
                                } else {
                                    if let Some(closed) = state.window.take() {
                                        to_remove.push(closed.profile_dir);
                                        state.generation = state.generation.saturating_add(1);
                                    }
                                    state.built = state.built.saturating_add(1);
                                    Ok(OpenPlan::Launch {
                                        url,
                                        origin: expected,
                                        serial: state.built,
                                        generation: state.generation,
                                    })
                                }
                            }
                        };
                        (outcome, stale)
                    }
                }
            };
            (outcome, stale, to_remove)
        };
        self.close_stale_and_sweep(stale, to_remove);

        let (url, origin, serial, open_gen) = match plan? {
            OpenPlan::Focused(status) => return Ok(status),
            OpenPlan::Launch {
                url,
                origin,
                serial,
                generation,
            } => (url, origin, serial, generation),
        };

        let profile_dir = create_profile(&self.profile_root)?;
        let leftovers = owned_folders(&self.profile_root, Some(&profile_dir));
        spawn_remove_owned(self.profile_root.clone(), leftovers);

        let spec = WindowLaunchSpec {
            target_url: url,
            allowed_origin: origin.clone(),
            profile_dir: profile_dir.clone(),
            serial,
            open_generation: open_gen,
        };
        let instance = match build(spec).await {
            Ok(instance) => instance,
            Err(error) => {
                spawn_remove_owned(self.profile_root.clone(), vec![profile_dir]);
                return Err(error);
            }
        };

        let (error, should_close, stale) = {
            let mut state = self.lock();
            if state.shutting_down || blocked() {
                (CompanyError::Unavailable, true, None)
            } else if state.generation != open_gen
                || state.origin.as_deref() != Some(origin.as_str())
            {
                (CompanyError::Changed, true, None)
            } else {
                match self.sync_disk_origin(&mut state) {
                    Err(error) => (error, true, None),
                    Ok((current, stale)) if current.as_deref() != Some(origin.as_str()) => {
                        (CompanyError::Changed, true, stale)
                    }
                    Ok((_, stale)) if stale.is_some() => (CompanyError::CloseFirst, true, stale),
                    Ok(_) if !instance.is_open() => (CompanyError::OpenFailed, false, None),
                    Ok(_) => {
                        state.window = Some(ActiveWindow {
                            serial,
                            origin: origin.clone(),
                            profile_dir: profile_dir.clone(),
                            instance,
                        });
                        return Ok(NanoCompanyStatusV1 {
                            origin: Some(origin),
                            open: true,
                        });
                    }
                }
            }
        };

        if should_close {
            instance.close_and_forget();
        }
        self.close_stale_and_sweep(stale, vec![profile_dir]);
        Err(error)
    }
}

/// Deferred disposable-profile cleanup prepared during host shutdown so
/// `RunEvent::ExitRequested` can await it alongside runtime shutdown.
pub(crate) struct ExitCleanup {
    profile_root: PathBuf,
    folders: Vec<PathBuf>,
}

impl ExitCleanup {
    fn run(self) {
        let mut folders = self.folders;
        for leftover in owned_folders(&self.profile_root, None) {
            if !folders.contains(&leftover) {
                folders.push(leftover);
            }
        }
        if !folders.is_empty() {
            remove_owned(&self.profile_root, &folders);
        }
    }
}

/// Initializes the company window host and schedules startup sweep of
/// leftover disposable profiles. Main-window destruction is bound globally
/// via [`on_window_event`] so asynchronously created `main` windows are
/// always covered.
pub(crate) fn install<R: Runtime>(
    app: &tauri::App<R>,
    app_data_dir: &Path,
    safe_mode: bool,
    e2e_isolated: bool,
) {
    let local_root = if e2e_isolated {
        Some(app_data_dir.to_path_buf())
    } else {
        app.path().app_local_data_dir().ok()
    };
    let host = CompanyHost::new(local_root, safe_mode, WEBVIEW_ISOLATION_SUPPORTED);
    host.sweep_stale_on_startup();
    app.manage(host);
}

fn should_shutdown_on_window_event(label: &str, event: &WindowEvent) -> bool {
    label == MAIN_WINDOW && matches!(event, WindowEvent::Destroyed)
}

/// Closes any open `nano-company` window when the `main` window is destroyed
/// so `nano-company` never keeps the process alive without `main`.
pub(crate) fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if should_shutdown_on_window_event(window.label(), event) {
        shutdown(window.app_handle());
    }
}

/// Closes any open `nano-company` window, refuses new opens and schedules
/// removal of its disposable profile directory.
pub(crate) fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    if let Some(cleanup) = prepare_exit_cleanup(app)
        && !cleanup.folders.is_empty()
    {
        spawn_remove_owned(cleanup.profile_root, cleanup.folders);
    }
}

/// Closes any open `nano-company` window, refuses new opens and returns
/// the disposable-profile cleanup to await before the process exits.
pub(crate) fn prepare_exit_cleanup<R: Runtime>(app: &AppHandle<R>) -> Option<ExitCleanup> {
    let company = app.try_state::<CompanyHost>()?;
    let (closed_active, cleanup) = company.begin_shutdown();
    if !closed_active && let Some(window) = app.get_webview_window(COMPANY_LABEL) {
        let _ = window.clear_all_browsing_data();
        let _ = window.destroy();
    }
    cleanup
}

/// Runs the prepared shutdown cleanup off the event loop so disposable
/// company profiles are removed before `app.exit(...)` terminates the process.
pub(crate) async fn finish_exit_cleanup(cleanup: Option<ExitCleanup>) {
    let Some(cleanup) = cleanup else {
        return;
    };
    let _ = tokio::task::spawn_blocking(move || cleanup.run()).await;
}

#[tauri::command]
pub async fn nano_company_status_v1(
    host: State<'_, HostState>,
    company: State<'_, CompanyHost>,
    payload: TopLevelPayload,
) -> Result<NanoCompanyStatusV1, CompanyError> {
    if host.safe_mode || host.is_shutting_down() {
        return Err(CompanyError::Unavailable);
    }
    parse_status_args(payload)?;
    company
        .status(host.safe_mode || host.is_shutting_down())
        .await
}

#[tauri::command]
pub async fn nano_company_save_v1(
    host: State<'_, HostState>,
    company: State<'_, CompanyHost>,
    payload: TopLevelPayload,
) -> Result<NanoCompanyStatusV1, CompanyError> {
    if host.safe_mode || host.is_shutting_down() {
        return Err(CompanyError::Unavailable);
    }
    let args = parse_save_args(payload)?;
    company
        .save(args, || host.safe_mode || host.is_shutting_down())
        .await
}

#[tauri::command]
pub async fn nano_company_open_v1<R: Runtime>(
    app: AppHandle<R>,
    host: State<'_, HostState>,
    company: State<'_, CompanyHost>,
    payload: TopLevelPayload,
) -> Result<NanoCompanyStatusV1, CompanyError> {
    if host.safe_mode || host.is_shutting_down() {
        return Err(CompanyError::Unavailable);
    }
    let expected = parse_expected_args(payload)?;
    let state = Arc::clone(&company.state);
    let root = company.profile_root.clone();
    company
        .open_with(
            expected,
            || host.safe_mode || host.is_shutting_down(),
            move |spec| async move { build_tauri_window(&app, state, root, spec).await },
        )
        .await
}

#[tauri::command]
pub async fn nano_company_forget_v1(
    host: State<'_, HostState>,
    company: State<'_, CompanyHost>,
    payload: TopLevelPayload,
) -> Result<NanoCompanyStatusV1, CompanyError> {
    if host.safe_mode || host.is_shutting_down() {
        return Err(CompanyError::Unavailable);
    }
    let expected = parse_expected_args(payload)?;
    company
        .forget(expected, || host.safe_mode || host.is_shutting_down())
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[derive(Clone, Default)]
    struct FakeWindows {
        records: Arc<Mutex<Vec<FakeRecord>>>,
    }

    struct FakeRecord {
        origin: String,
        profile_dir: PathBuf,
        open: Arc<AtomicBool>,
        focused: Arc<AtomicBool>,
        forgotten: Arc<AtomicBool>,
    }

    struct FakeWindow {
        open: Arc<AtomicBool>,
        focused: Arc<AtomicBool>,
        forgotten: Arc<AtomicBool>,
    }

    impl CompanyWindowInstance for FakeWindow {
        fn is_open(&self) -> bool {
            self.open.load(Ordering::SeqCst)
        }

        fn focus(&self) {
            self.focused.store(true, Ordering::SeqCst);
        }

        fn close_and_forget(&self) {
            self.open.store(false, Ordering::SeqCst);
            self.forgotten.store(true, Ordering::SeqCst);
        }
    }

    impl FakeWindows {
        fn spawn(&self, origin: String, profile_dir: PathBuf) -> Box<dyn CompanyWindowInstance> {
            let open = Arc::new(AtomicBool::new(true));
            let focused = Arc::new(AtomicBool::new(false));
            let forgotten = Arc::new(AtomicBool::new(false));
            self.records.lock().expect("records").push(FakeRecord {
                origin,
                profile_dir,
                open: Arc::clone(&open),
                focused: Arc::clone(&focused),
                forgotten: Arc::clone(&forgotten),
            });
            Box::new(FakeWindow {
                open,
                focused,
                forgotten,
            })
        }

        fn close(&self, index: usize) {
            self.records.lock().expect("records")[index]
                .open
                .store(false, Ordering::SeqCst);
        }

        fn profile(&self, index: usize) -> PathBuf {
            self.records.lock().expect("records")[index]
                .profile_dir
                .clone()
        }

        fn origin(&self, index: usize) -> String {
            self.records.lock().expect("records")[index].origin.clone()
        }

        fn was_focused(&self, index: usize) -> bool {
            self.records.lock().expect("records")[index]
                .focused
                .load(Ordering::SeqCst)
        }

        fn is_open(&self, index: usize) -> bool {
            self.records.lock().expect("records")[index]
                .open
                .load(Ordering::SeqCst)
        }

        fn was_forgotten(&self, index: usize) -> bool {
            self.records.lock().expect("records")[index]
                .forgotten
                .load(Ordering::SeqCst)
        }

        fn count(&self) -> usize {
            self.records.lock().expect("records").len()
        }
    }

    fn url(text: &str) -> Url {
        Url::parse(text).expect("url")
    }

    #[test]
    fn errors_serialize_as_exact_kebab_case_strings() {
        let cases = [
            (CompanyError::InvalidAddress, "invalid-address"),
            (CompanyError::Unavailable, "unavailable"),
            (CompanyError::Changed, "changed"),
            (CompanyError::CloseFirst, "close-first"),
            (CompanyError::Storage, "storage"),
            (CompanyError::OpenFailed, "open-failed"),
        ];
        for (error, expected) in cases {
            assert_eq!(serde_json::to_value(error).expect("json"), json!(expected));
        }
    }

    #[test]
    fn status_serializes_with_exact_contract_fields() {
        assert_eq!(
            serde_json::to_value(NanoCompanyStatusV1 {
                origin: None,
                open: false,
            })
            .expect("json"),
            json!({ "origin": null, "open": false })
        );
        assert_eq!(
            serde_json::to_value(NanoCompanyStatusV1 {
                origin: Some("https://nano.corp.local:8443".to_owned()),
                open: true,
            })
            .expect("json"),
            json!({ "origin": "https://nano.corp.local:8443", "open": true })
        );
    }

    #[test]
    fn top_level_payload_parsers_enforce_exact_keys_and_required_expected() {
        assert_eq!(parse_status_args(TopLevelPayload(Some(json!({})))), Ok(()));
        assert_eq!(
            parse_status_args(TopLevelPayload(Some(json!(null)))),
            Ok(())
        );
        assert_eq!(
            parse_status_args(TopLevelPayload(Some(json!({ "extra": true })))),
            Err(CompanyError::InvalidAddress)
        );
        assert_eq!(
            parse_status_args(TopLevelPayload(None)),
            Err(CompanyError::InvalidAddress)
        );

        assert_eq!(
            parse_save_args(TopLevelPayload(Some(json!({
                "origin": "https://nano.corp.local",
                "expected": null
            })))),
            Ok(SaveArgs {
                origin: "https://nano.corp.local".to_owned(),
                expected: None,
            })
        );
        assert_eq!(
            parse_save_args(TopLevelPayload(Some(json!({
                "origin": "https://b.corp.local",
                "expected": "https://a.corp.local"
            })))),
            Ok(SaveArgs {
                origin: "https://b.corp.local".to_owned(),
                expected: Some("https://a.corp.local".to_owned()),
            })
        );
        for bad in [
            json!({ "origin": "https://nano.corp.local" }),
            json!({ "request": { "origin": "https://nano.corp.local", "expected": null } }),
            json!({ "origin": "https://nano.corp.local", "expected": 123 }),
            json!({ "origin": "https://nano.corp.local", "expected": null, "extra": 1 }),
            json!({ "expected": null }),
            json!([]),
        ] {
            assert_eq!(
                parse_save_args(TopLevelPayload(Some(bad.clone()))),
                Err(CompanyError::InvalidAddress),
                "{bad}"
            );
        }

        assert_eq!(
            parse_expected_args(TopLevelPayload(Some(json!({
                "expected": "https://nano.corp.local"
            })))),
            Ok("https://nano.corp.local".to_owned())
        );
        for bad in [
            json!({}),
            json!({ "expected": null }),
            json!({ "expected": 42 }),
            json!({ "expected": "https://nano.corp.local", "extra": true }),
            json!({ "request": { "expected": "https://nano.corp.local" } }),
        ] {
            assert_eq!(
                parse_expected_args(TopLevelPayload(Some(bad.clone()))),
                Err(CompanyError::InvalidAddress),
                "{bad}"
            );
        }
    }

    #[test]
    fn origin_validation_accepts_https_dns_local_dns_and_explicit_ports() {
        let accepted = [
            ("https://nano.corp.example", "https://nano.corp.example"),
            ("https://nano.corp.example/", "https://nano.corp.example"),
            ("HTTPS://NANO.CORP.LOCAL", "https://nano.corp.local"),
            ("https://intranet", "https://intranet"),
            (
                "https://nano-portal.internal:8443",
                "https://nano-portal.internal:8443",
            ),
            ("https://nano.corp.local:443", "https://nano.corp.local"),
            ("https://nano.corp.local:443/", "https://nano.corp.local"),
        ];
        for (input, canonical) in accepted {
            let parsed = validate_company_origin(input)
                .unwrap_or_else(|error| panic!("expected {input} to succeed, got {error:?}"));
            assert_eq!(parsed.origin().ascii_serialization(), canonical, "{input}");
        }

        let idn = validate_company_origin("https://нано.пример.рф").expect("idn");
        let canonical = idn.origin().ascii_serialization();
        assert!(canonical.starts_with("https://xn--"), "{canonical}");
        assert!(canonical.ends_with(".xn--p1ai"), "{canonical}");
        assert!(canonical.is_ascii(), "{canonical}");
        assert_eq!(
            validate_company_origin(&canonical)
                .expect("punycode round-trip")
                .origin()
                .ascii_serialization(),
            canonical
        );
    }

    #[test]
    fn origin_validation_rejects_parsing_traps_invisible_chars_and_forbidden_hosts() {
        let refused = [
            "",
            "nano.corp.example",
            "http://nano.corp.example",
            "https:nano.corp.example",
            "https:///nano.corp.example",
            "https://nano.corp.example/login",
            "https://nano.corp.example//",
            "https://nano.corp.example/.",
            "https://nano.corp.example/..",
            "https://nano.corp.example?",
            "https://nano.corp.example?a=1",
            "https://nano.corp.example#",
            "https://nano.corp.example#hash",
            "https://@nano.corp.example",
            concat!("https://user:pass", "@nano.corp.example"),
            concat!("https://nano.corp.example", "@evil.example"),
            "https://nano.corp.example\\evil.example",
            "https://nano.corp.example\\",
            "https://nano%2ecorp.example",
            "https://nano.corp.example:",
            "https://nano.corp.example:0",
            "https://nano.corp.example:00443",
            "https://nano.corp.example:08443",
            "https://nano.corp.example:99999",
            "https://nano.corp.example:8443:443",
            "https://nano.corp.example.",
            "https://.nano.corp.example",
            "https://nano..corp.example",
            "https://-nano.corp.example",
            "https://nano-.corp.example",
            "https://nano_portal.corp.example",
            " https://nano.corp.example",
            "https://nano.corp.example ",
            "https://nano\t.corp.example",
            "https://nano.corp.example\n",
            "https://nano.corp.example\r",
            "https://nano.corp.example\u{200B}",
            "https://nano.corp.example\u{202E}",
            "https://nano.corp.example\u{FEFF}",
            "https://nano.corp.example\u{00A0}",
            "https://nano\u{FF0E}corp.example",
            "https://127.0.0.1",
            "https://192.168.1.10",
            "https://169.254.169.254",
            "https://0x7f000001",
            "https://2130706433",
            "https://127.1",
            "https://[::1]",
            "https://[::1]:8443",
            "https://12345",
            "https://corp.123",
            "https://localhost",
            "https://sub.localhost",
            "https://tauri.localhost",
            "https://piui-plugin.localhost",
            "https://asset.localhost",
            "https://ipc.localhost",
            "https://nanoagents.ru",
            "https://hermes.nanoagents.ru",
            "https://NANOAGENTS.RU",
            "javascript:alert(1)",
            "file:///C:/secret.txt",
            "data:text/html,hi",
            "tauri://localhost",
        ];
        for input in refused {
            assert_eq!(
                validate_company_origin(input),
                Err(CompanyError::InvalidAddress),
                "{input:?}"
            );
        }
    }

    #[test]
    fn navigation_allows_only_about_blank_and_exact_saved_https_origin() {
        let allowed = "https://nano.corp.local:8443";
        assert!(navigation_allowed(&url("about:blank"), allowed));
        assert!(navigation_allowed(
            &url("https://nano.corp.local:8443/"),
            allowed
        ));
        assert!(navigation_allowed(
            &url("https://nano.corp.local:8443/chat/123?tab=1#top"),
            allowed
        ));

        for refused in [
            "http://nano.corp.local:8443/",
            "https://nano.corp.local/",
            "https://nano.corp.local:443/",
            "https://nano.corp.local:9443/",
            "https://sub.nano.corp.local:8443/",
            "https://corp.local:8443/",
            "https://nanoagents.ru/",
            "https://hermes.nanoagents.ru/",
            "https://tauri.localhost/",
            concat!("https://user:pass", "@nano.corp.local:8443/"),
            "file:///tmp/x",
            "javascript:alert(1)",
            "data:text/html,x",
        ] {
            if let Ok(parsed) = Url::parse(refused) {
                assert!(!navigation_allowed(&parsed, allowed), "{refused}");
            }
        }
    }

    #[tokio::test]
    async fn lifecycle_enforces_expected_close_first_and_fresh_profiles() {
        let dir = tempfile::tempdir().expect("tempdir");
        let host = CompanyHost::new(Some(dir.path().to_path_buf()), false, true);
        let windows = FakeWindows::default();

        assert_eq!(
            host.status(false).await,
            Ok(NanoCompanyStatusV1 {
                origin: None,
                open: false,
            })
        );

        // Stale expected on save is rejected.
        assert_eq!(
            host.save(
                SaveArgs {
                    origin: "https://a.corp.local".to_owned(),
                    expected: Some("https://old.corp.local".to_owned()),
                },
                || false,
            )
            .await,
            Err(CompanyError::Changed)
        );

        // Save with explicit expected: null succeeds atomically.
        assert_eq!(
            host.save(
                SaveArgs {
                    origin: "https://a.corp.local/".to_owned(),
                    expected: None,
                },
                || false,
            )
            .await,
            Ok(NanoCompanyStatusV1 {
                origin: Some("https://a.corp.local".to_owned()),
                open: false,
            })
        );

        // Open with stale expected is rejected.
        let w = windows.clone();
        assert_eq!(
            host.open_with(
                "https://other.corp.local".to_owned(),
                || false,
                move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
            )
            .await,
            Err(CompanyError::Changed)
        );
        assert_eq!(windows.count(), 0);

        // Open with matching expected creates a fresh profile.
        let w = windows.clone();
        assert_eq!(
            host.open_with(
                "https://a.corp.local".to_owned(),
                || false,
                move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
            )
            .await,
            Ok(NanoCompanyStatusV1 {
                origin: Some("https://a.corp.local".to_owned()),
                open: true,
            })
        );
        assert_eq!(windows.count(), 1);
        let first_profile = windows.profile(0);
        assert!(is_owned_plain_folder(&host.profile_root, &first_profile));

        // Second open while already open focuses existing window without new profile.
        let w = windows.clone();
        assert_eq!(
            host.open_with(
                "https://a.corp.local".to_owned(),
                || false,
                move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
            )
            .await,
            Ok(NanoCompanyStatusV1 {
                origin: Some("https://a.corp.local".to_owned()),
                open: true,
            })
        );
        assert_eq!(windows.count(), 1);
        assert!(windows.was_focused(0));

        // Save and forget while open are refused with close-first.
        assert_eq!(
            host.save(
                SaveArgs {
                    origin: "https://b.corp.local".to_owned(),
                    expected: Some("https://a.corp.local".to_owned()),
                },
                || false,
            )
            .await,
            Err(CompanyError::CloseFirst)
        );
        assert_eq!(
            host.forget("https://a.corp.local".to_owned(), || false)
                .await,
            Err(CompanyError::CloseFirst)
        );

        // After the user closes the window, opening again creates a brand-new profile.
        windows.close(0);
        let w = windows.clone();
        assert_eq!(
            host.open_with(
                "https://a.corp.local".to_owned(),
                || false,
                move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
            )
            .await,
            Ok(NanoCompanyStatusV1 {
                origin: Some("https://a.corp.local".to_owned()),
                open: true,
            })
        );
        assert_eq!(windows.count(), 2);
        let second_profile = windows.profile(1);
        assert_ne!(first_profile, second_profile);
        assert_eq!(windows.origin(1), "https://a.corp.local");

        // Closing again allows save and forget.
        windows.close(1);
        assert_eq!(
            host.save(
                SaveArgs {
                    origin: "https://b.corp.local:8443".to_owned(),
                    expected: Some("https://a.corp.local".to_owned()),
                },
                || false,
            )
            .await,
            Ok(NanoCompanyStatusV1 {
                origin: Some("https://b.corp.local:8443".to_owned()),
                open: false,
            })
        );
        assert_eq!(
            host.forget("https://a.corp.local".to_owned(), || false)
                .await,
            Err(CompanyError::Changed)
        );
        assert_eq!(
            host.forget("https://b.corp.local:8443".to_owned(), || false)
                .await,
            Ok(NanoCompanyStatusV1 {
                origin: None,
                open: false,
            })
        );
        assert!(!host.config_path.exists());
    }

    #[tokio::test]
    async fn shutdown_racing_open_closes_window_and_fails_closed() {
        let dir = tempfile::tempdir().expect("tempdir");
        let host = CompanyHost::new(Some(dir.path().to_path_buf()), false, true);
        let windows = FakeWindows::default();
        host.save(
            SaveArgs {
                origin: "https://a.corp.local".to_owned(),
                expected: None,
            },
            || false,
        )
        .await
        .expect("saved");

        let w = windows.clone();
        let state = Arc::clone(&host.state);
        let result = host
            .open_with(
                "https://a.corp.local".to_owned(),
                || false,
                move |spec| async move {
                    let instance = w.spawn(spec.allowed_origin, spec.profile_dir);
                    let mut guard = state.lock().expect("state");
                    guard.shutting_down = true;
                    guard.generation = guard.generation.saturating_add(1);
                    Ok(instance)
                },
            )
            .await;
        assert_eq!(result, Err(CompanyError::Unavailable));
        assert_eq!(windows.count(), 1);
        assert!(windows.was_forgotten(0));
    }

    #[tokio::test]
    async fn safe_mode_and_unsupported_platform_fail_closed_including_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        let safe_host = CompanyHost::new(Some(dir.path().to_path_buf()), true, true);
        let unsupported_host = CompanyHost::new(Some(dir.path().to_path_buf()), false, false);
        let missing_root_host = CompanyHost::new(None, false, true);

        for host in [&safe_host, &unsupported_host, &missing_root_host] {
            assert_eq!(host.status(false).await, Err(CompanyError::Unavailable));
            assert_eq!(
                host.save(
                    SaveArgs {
                        origin: "https://a.corp.local".to_owned(),
                        expected: None,
                    },
                    || false,
                )
                .await,
                Err(CompanyError::Unavailable)
            );
            assert_eq!(
                host.forget("https://a.corp.local".to_owned(), || false)
                    .await,
                Err(CompanyError::Unavailable)
            );
            assert_eq!(
                host.open_with(
                    "https://a.corp.local".to_owned(),
                    || false,
                    |_| async move { panic!("must not build window") },
                )
                .await,
                Err(CompanyError::Unavailable)
            );
        }
    }

    #[tokio::test]
    async fn corrupt_config_file_fails_closed_with_storage_error() {
        let dir = tempfile::tempdir().expect("tempdir");
        let host = CompanyHost::new(Some(dir.path().to_path_buf()), false, true);
        fs::write(
            &host.config_path,
            br#"{"version":1,"origin":"http://evil.example"}"#,
        )
        .expect("write");
        assert_eq!(host.status(false).await, Err(CompanyError::Storage));
        assert_eq!(
            host.open_with(
                "http://evil.example".to_owned(),
                || false,
                |_| async move { panic!("must not open corrupt config") },
            )
            .await,
            Err(CompanyError::Storage)
        );
    }

    #[test]
    fn cleanup_removes_only_owned_plain_folders_and_preserves_user_data_and_links() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join(PROFILE_ROOT_DIR);
        let owned = root.join(format!("{PROFILE_PREFIX}0123456789abcdef0123456789abcdef"));
        let user_dir = root.join("user-data");
        let wrong_hex = root.join(format!("{PROFILE_PREFIX}ABCDEF0123456789ABCDEF0123456789"));
        let flat = root.join("EBWebView");
        for folder in [&owned, &user_dir, &wrong_hex, &flat] {
            fs::create_dir_all(folder).expect("dir");
            fs::write(folder.join("keep.txt"), b"data").expect("file");
        }
        let outside = dir.path().join("outside-user");
        fs::create_dir_all(&outside).expect("outside");
        fs::write(outside.join("secret.txt"), b"keep").expect("outside file");
        let link = root.join(format!("{PROFILE_PREFIX}abababababababababababababababab"));

        #[cfg(unix)]
        let linked = {
            std::os::unix::fs::symlink(&outside, &link).expect("symlink");
            true
        };
        #[cfg(windows)]
        let linked = {
            std::process::Command::new("cmd")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(&link)
                .arg(&outside)
                .stdout(std::process::Stdio::null())
                .status()
                .is_ok_and(|status| status.success())
        };
        #[cfg(not(any(unix, windows)))]
        let linked = false;

        let found = owned_folders(&root, None);
        assert_eq!(found, vec![owned.clone()]);

        let mut candidates = vec![
            owned.clone(),
            user_dir.clone(),
            wrong_hex.clone(),
            flat.clone(),
        ];
        if linked {
            candidates.push(link.clone());
        }
        remove_owned(&root, &candidates);

        assert!(!owned.exists());
        assert_eq!(fs::read(user_dir.join("keep.txt")).expect("user"), b"data");
        assert_eq!(
            fs::read(wrong_hex.join("keep.txt")).expect("wrong hex"),
            b"data"
        );
        assert_eq!(fs::read(flat.join("keep.txt")).expect("flat"), b"data");
        assert_eq!(
            fs::read(outside.join("secret.txt")).expect("outside"),
            b"keep"
        );
        if linked {
            let _ = fs::remove_file(&link);
            let _ = fs::remove_dir(&link);
        }
    }

    #[test]
    fn company_window_has_no_capabilities_no_ipc_and_no_remote_exposure() {
        let app = url("http://tauri.localhost/index.html");
        let company = url("https://nano.corp.local/");
        assert!(crate::navigation_guard::refuses_command_source(
            COMPANY_LABEL,
            Some(&app)
        ));
        assert!(crate::navigation_guard::refuses_command_source(
            COMPANY_LABEL,
            Some(&company)
        ));
        assert!(crate::navigation_guard::refuses_command_source(
            COMPANY_LABEL,
            None
        ));
        assert!(!crate::site_browser::allows_chrome_command(
            COMPANY_LABEL,
            Some(&app),
            "nano_company_status_v1",
            None
        ));

        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        for entry in fs::read_dir(manifest_dir.join("capabilities")).expect("capabilities") {
            let text = fs::read_to_string(entry.expect("entry").path()).expect("capability");
            assert!(
                !text.contains(COMPANY_LABEL),
                "no capability may list {COMPANY_LABEL}"
            );
            assert!(
                !text.contains("\"remote\""),
                "no capability may grant remote origins"
            );
        }
        let remote_dispatch = fs::read_to_string(manifest_dir.join("src/nano/remote_dispatch.rs"))
            .expect("remote_dispatch.rs");
        assert!(
            !remote_dispatch.contains("nano_company_"),
            "remote access must never expose nano_company_* commands"
        );
    }

    #[tokio::test]
    async fn disk_removal_while_window_open_closes_window_and_preserves_status_invariant() {
        let dir = tempfile::tempdir().expect("tempdir");
        let host = CompanyHost::new(Some(dir.path().to_path_buf()), false, true);
        let windows = FakeWindows::default();

        host.save(
            SaveArgs {
                origin: "https://a.corp.local".to_owned(),
                expected: None,
            },
            || false,
        )
        .await
        .expect("saved");

        let w = windows.clone();
        host.open_with(
            "https://a.corp.local".to_owned(),
            || false,
            move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
        )
        .await
        .expect("opened");

        fs::remove_file(&host.config_path).expect("remove config");
        assert_eq!(
            host.status(false).await,
            Ok(NanoCompanyStatusV1 {
                origin: None,
                open: false,
            })
        );
        assert!(windows.was_forgotten(0));
        assert!(!windows.is_open(0));

        // Direct save after external config deletion closes the orphaned window first.
        host.save(
            SaveArgs {
                origin: "https://a.corp.local".to_owned(),
                expected: None,
            },
            || false,
        )
        .await
        .expect("resaved");
        let w = windows.clone();
        host.open_with(
            "https://a.corp.local".to_owned(),
            || false,
            move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
        )
        .await
        .expect("reopened");

        fs::remove_file(&host.config_path).expect("remove config again");
        assert_eq!(
            host.save(
                SaveArgs {
                    origin: "https://b.corp.local".to_owned(),
                    expected: None,
                },
                || false,
            )
            .await,
            Err(CompanyError::CloseFirst)
        );
        assert!(windows.was_forgotten(1));
        assert!(!windows.is_open(1));
        assert!(!host.config_path.exists());

        assert_eq!(
            host.save(
                SaveArgs {
                    origin: "https://b.corp.local".to_owned(),
                    expected: None,
                },
                || false,
            )
            .await,
            Ok(NanoCompanyStatusV1 {
                origin: Some("https://b.corp.local".to_owned()),
                open: false,
            })
        );
    }

    #[tokio::test]
    async fn disk_origin_change_while_window_open_closes_stale_and_refuses_immediate_reopen() {
        let dir = tempfile::tempdir().expect("tempdir");
        let host = CompanyHost::new(Some(dir.path().to_path_buf()), false, true);
        let windows = FakeWindows::default();

        host.save(
            SaveArgs {
                origin: "https://a.corp.local".to_owned(),
                expected: None,
            },
            || false,
        )
        .await
        .expect("saved");

        let w = windows.clone();
        host.open_with(
            "https://a.corp.local".to_owned(),
            || false,
            move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
        )
        .await
        .expect("opened");

        // Replace config on disk while the old window is still open.
        save_stored_origin(&host.config_path, "https://b.corp.local").expect("overwrite");
        let w = windows.clone();
        assert_eq!(
            host.open_with(
                "https://b.corp.local".to_owned(),
                || false,
                move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
            )
            .await,
            Err(CompanyError::CloseFirst)
        );
        assert_eq!(windows.count(), 1);
        assert!(windows.was_forgotten(0));
        assert!(!windows.is_open(0));
        assert_eq!(
            host.status(false).await,
            Ok(NanoCompanyStatusV1 {
                origin: Some("https://b.corp.local".to_owned()),
                open: false,
            })
        );

        // Next open builds the new origin with a fresh profile.
        let w = windows.clone();
        assert_eq!(
            host.open_with(
                "https://b.corp.local".to_owned(),
                || false,
                move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
            )
            .await,
            Ok(NanoCompanyStatusV1 {
                origin: Some("https://b.corp.local".to_owned()),
                open: true,
            })
        );
        assert_eq!(windows.count(), 2);
        assert_ne!(windows.profile(0), windows.profile(1));

        // Status detects a disk origin swap, closes the stale window, and reports open: false.
        save_stored_origin(&host.config_path, "https://c.corp.local").expect("overwrite c");
        assert_eq!(
            host.status(false).await,
            Ok(NanoCompanyStatusV1 {
                origin: Some("https://c.corp.local".to_owned()),
                open: false,
            })
        );
        assert!(windows.was_forgotten(1));
        assert!(!windows.is_open(1));

        // External config deletion racing an in-flight open closes the newly built window.
        let w = windows.clone();
        let config_path = host.config_path.clone();
        assert_eq!(
            host.open_with(
                "https://c.corp.local".to_owned(),
                || false,
                move |spec| async move {
                    let instance = w.spawn(spec.allowed_origin, spec.profile_dir);
                    fs::remove_file(&config_path).expect("remove during build");
                    Ok(instance)
                },
            )
            .await,
            Err(CompanyError::Changed)
        );
        assert_eq!(windows.count(), 3);
        assert!(windows.was_forgotten(2));
        assert!(!windows.is_open(2));
        assert_eq!(
            host.status(false).await,
            Ok(NanoCompanyStatusV1 {
                origin: None,
                open: false,
            })
        );
    }

    #[test]
    fn window_event_triggers_shutdown_only_when_main_is_destroyed() {
        assert!(should_shutdown_on_window_event(
            MAIN_WINDOW,
            &WindowEvent::Destroyed
        ));
        assert!(!should_shutdown_on_window_event(
            MAIN_WINDOW,
            &WindowEvent::Focused(false)
        ));
        assert!(!should_shutdown_on_window_event(
            COMPANY_LABEL,
            &WindowEvent::Destroyed
        ));
        assert!(!should_shutdown_on_window_event(
            "nano-cloud",
            &WindowEvent::Destroyed
        ));
        assert!(!should_shutdown_on_window_event(
            "site-browser",
            &WindowEvent::Destroyed
        ));
    }

    #[tokio::test]
    async fn exit_cleanup_closes_window_and_removes_disposable_profiles_before_return() {
        let dir = tempfile::tempdir().expect("tempdir");
        let host = CompanyHost::new(Some(dir.path().to_path_buf()), false, true);
        let windows = FakeWindows::default();

        host.save(
            SaveArgs {
                origin: "https://a.corp.local".to_owned(),
                expected: None,
            },
            || false,
        )
        .await
        .expect("saved");

        let w = windows.clone();
        host.open_with(
            "https://a.corp.local".to_owned(),
            || false,
            move |spec| async move { Ok(w.spawn(spec.allowed_origin, spec.profile_dir)) },
        )
        .await
        .expect("opened");
        let active_profile = windows.profile(0);
        let leftover_owned = host
            .profile_root
            .join(format!("{PROFILE_PREFIX}0123456789abcdef0123456789abcdef"));
        let user_dir = host.profile_root.join("user-data");
        fs::create_dir_all(&leftover_owned).expect("leftover");
        fs::write(leftover_owned.join("cache.bin"), b"stale").expect("leftover file");
        fs::create_dir_all(&user_dir).expect("user dir");
        fs::write(user_dir.join("keep.txt"), b"data").expect("user file");

        let (closed_active, cleanup) = host.begin_shutdown();
        assert!(closed_active);
        assert!(windows.was_forgotten(0));
        assert!(!windows.is_open(0));
        assert!(cleanup.is_some());
        assert_eq!(host.status(false).await, Err(CompanyError::Unavailable));

        finish_exit_cleanup(cleanup).await;
        assert!(!active_profile.exists());
        assert!(!leftover_owned.exists());
        assert_eq!(fs::read(user_dir.join("keep.txt")).expect("user"), b"data");

        // A second shutdown pass (for example ExitRequested after main Destroyed)
        // still removes any owned profile remaining on disk.
        let leftover_after_main = host
            .profile_root
            .join(format!("{PROFILE_PREFIX}fedcba9876543210fedcba9876543210"));
        fs::create_dir_all(&leftover_after_main).expect("leftover after main");
        let (closed_again, cleanup_again) = host.begin_shutdown();
        assert!(!closed_again);
        assert!(cleanup_again.is_some());
        finish_exit_cleanup(cleanup_again).await;
        assert!(!leftover_after_main.exists());

        // Safe mode never touches disposable profiles during exit cleanup.
        let safe_dir = tempfile::tempdir().expect("safe tempdir");
        let safe_host = CompanyHost::new(Some(safe_dir.path().to_path_buf()), true, true);
        let safe_owned = safe_host
            .profile_root
            .join(format!("{PROFILE_PREFIX}11111111111111111111111111111111"));
        fs::create_dir_all(&safe_owned).expect("safe owned");
        let (closed_safe, cleanup_safe) = safe_host.begin_shutdown();
        assert!(!closed_safe);
        assert!(cleanup_safe.is_none());
        finish_exit_cleanup(cleanup_safe).await;
        assert!(safe_owned.exists());
    }
}
