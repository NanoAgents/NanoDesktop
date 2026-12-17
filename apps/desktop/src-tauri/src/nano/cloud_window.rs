//! The Nano Cloud window (ADR-049): the Nano web app in a separate window.
//!
//! - Label `nano-cloud`, title "Облако Нано", no IPC: no capability lists the
//!   label and the command guard (`guarded_commands`) refuses every invoke
//!   that does not come from the main window on an app origin.
//! - Custody (ADR-084, [`CloudWindowCustody`]): the window belongs to the
//!   account generation it was opened in, and each generation has a WebView
//!   profile folder of its own in the cloud root. Only the window and the
//!   folder of an ended generation are closed and removed: sign-out, expiry,
//!   another sign-in, a cancelled one.
//! - Navigation is limited to https Nano hosts (`nanoagents.ru` and its
//!   subdomains; the development issuer's origin in development). Every other
//!   link and every new-window request opens in the system browser. Downloads
//!   are refused.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use piui_nano::status::NanoAccountStateV1;
use piui_nano::{AccountGeneration, NanoError};
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use super::browser;

/// The window label. Never listed in a capability.
pub(crate) const CLOUD_LABEL: &str = "nano-cloud";
/// Where the window starts when the server names no cloud link.
pub(crate) const DEFAULT_CLOUD_URL: &str = "https://hermes.nanoagents.ru/";
const NANO_SITE: &str = "nanoagents.ru";
/// A custody's profile folder in the cloud root is this prefix and the 32
/// lowercase hex digits of a random UUID.
const PROFILE_PREFIX: &str = "profile-";
/// What WebView2 creates in its data directory. Builds before the custody
/// used the cloud root itself as that directory, one profile for every
/// account; that flat profile is an owned leftover now.
const FLAT_PROFILE: &str = "EBWebView";

fn is_nano_host(host: &str) -> bool {
    host == NANO_SITE
        || host
            .strip_suffix(NANO_SITE)
            .is_some_and(|prefix| prefix.ends_with('.') && prefix.len() > 1)
}

/// Whether the cloud window may navigate to `url`: an https Nano host on the
/// default port, or the development issuer's origin (`development_origin`,
/// set only while a development issuer is configured). Credentials in the URL
/// are never allowed.
pub(crate) fn navigation_allowed(url: &Url, development_origin: Option<&str>) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if url.scheme() == "https" && url.port().is_none() && url.host_str().is_some_and(is_nano_host) {
        return true;
    }
    development_origin.is_some_and(|origin| url.origin().ascii_serialization() == origin)
}

/// The URL the window opens when the server offers none: the production web
/// app, or the development issuer's `/cloud` page.
pub(crate) fn default_cloud_url(config: &piui_nano::NanoConfig) -> Url {
    if config.development
        && let Ok(url) = config.issuer.join("cloud")
    {
        return url;
    }
    Url::parse(DEFAULT_CLOUD_URL).unwrap_or_else(|_| config.issuer.clone())
}

/// What the window's handlers need, owned by the closures.
#[derive(Clone)]
pub(crate) struct CloudPolicy {
    /// The development issuer's origin; `None` for the production issuer.
    pub(crate) development_origin: Option<String>,
    /// Whether plain-http loopback links may open in the system browser.
    pub(crate) allow_loopback_http: bool,
}

/// One cloud window this host built, as its custody holds it. Every call
/// reaches exactly this instance: a Tauri window handle addresses its own
/// runtime window, never a later window with the same label.
pub(crate) trait CloudWindowInstance: Send {
    /// Whether it is still open: neither closed by the person nor destroyed.
    fn is_open(&self) -> bool;
    /// Shows and focuses it.
    fn focus(&self);
    /// Re-enter the existing isolated browser through an authorized SSO link.
    fn navigate(&self, url: &Url) -> Result<(), NanoError>;
    /// Forgets its browsing data and destroys it.
    fn forget(&self);
}

/// A cloud window built by [`build`], and whether it was destroyed since.
struct TauriCloudWindow<R: Runtime> {
    window: WebviewWindow<R>,
    destroyed: Arc<AtomicBool>,
}

impl<R: Runtime> CloudWindowInstance for TauriCloudWindow<R> {
    fn is_open(&self) -> bool {
        // While this instance is open the label is its own: only the custody
        // builds a window with the label, and Tauri refuses another one until
        // the destroyed instance has released it.
        !self.destroyed.load(Ordering::Acquire)
            && self.window.get_webview_window(CLOUD_LABEL).is_some()
    }

    fn focus(&self) {
        let _ = self.window.unminimize();
        let _ = self.window.show();
        let _ = self.window.set_focus();
    }

    fn navigate(&self, url: &Url) -> Result<(), NanoError> {
        self.window
            .navigate(url.clone())
            .map_err(|_| NanoError::FeatureUnavailable)
    }

    fn forget(&self) {
        let _ = self.window.clear_all_browsing_data();
        let _ = self.window.destroy();
    }
}

/// Builds the cloud window on `url`, with `profile` (its custody's folder,
/// [`CloudWindowCustody::open`]) as its WebView data directory.
///
/// # Errors
/// [`NanoError::Invalid`] when `url` is not an allowed Nano origin;
/// [`NanoError::Busy`] while a destroyed window still holds the label;
/// [`NanoError::FeatureUnavailable`] when the window cannot be created.
pub(crate) fn build<R: Runtime>(
    app: &AppHandle<R>,
    url: Url,
    profile: &Path,
    policy: CloudPolicy,
) -> Result<Box<dyn CloudWindowInstance>, NanoError> {
    if !navigation_allowed(&url, policy.development_origin.as_deref()) {
        return Err(NanoError::Invalid);
    }
    let navigation = policy.clone();
    let new_window = policy;
    let window = WebviewWindowBuilder::new(app, CLOUD_LABEL, WebviewUrl::External(url))
        .title("Облако Нано")
        .inner_size(1100.0, 760.0)
        .min_inner_size(480.0, 360.0)
        .data_directory(profile.to_path_buf())
        .on_navigation(move |target| {
            if navigation_allowed(target, navigation.development_origin.as_deref()) {
                return true;
            }
            // A link to anywhere else leaves the app for the system browser.
            let _ = browser::open_external(target, navigation.allow_loopback_http);
            false
        })
        .on_new_window(move |target, _features| {
            let _ = browser::open_external(&target, new_window.allow_loopback_http);
            NewWindowResponse::Deny
        })
        .on_download(|_, _| false)
        .build()
        .map_err(|error| match error {
            tauri::Error::WindowLabelAlreadyExists(_)
            | tauri::Error::WebviewLabelAlreadyExists(_) => NanoError::Busy,
            _ => NanoError::FeatureUnavailable,
        })?;
    let destroyed = Arc::new(AtomicBool::new(false));
    let seen = Arc::clone(&destroyed);
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            seen.store(true, Ordering::Release);
        }
    });
    Ok(Box::new(TauriCloudWindow { window, destroyed }))
}

/// What the custody reads from the account, under its own lock.
pub(crate) trait AccountCustody {
    /// Workspace/entitlement epoch plus the authorized cloud location epoch.
    fn scope(&self) -> Option<(u64, u64)>;

    /// The account's generation and state now; `None` when the account could
    /// not be built.
    fn current(&self) -> Option<(AccountGeneration, NanoAccountStateV1)>;

    /// Refuses unless the cloud window may open within `generation` now.
    ///
    /// # Errors
    /// The refusal of the cloud gate, or [`NanoError::SignInRequired`] once
    /// `generation` is not the current one.
    fn may_open(&self, generation: AccountGeneration) -> Result<(), NanoError>;
}

/// Whether the custody of `owner` (the generation a window was opened in, or
/// a folder created for) has ended: another generation is current, or the
/// account is signed out, expired or absent. Offline and unsupported keep it.
fn custody_ended(
    owner: AccountGeneration,
    current: Option<(AccountGeneration, NanoAccountStateV1)>,
) -> bool {
    current.is_none_or(|(generation, state)| {
        generation != owner
            || matches!(
                state,
                NanoAccountStateV1::SignedOut | NanoAccountStateV1::Expired
            )
    })
}

/// The cloud window and the profile folder of each account custody
/// (ADR-084). A custody is one account generation and workspace/profile scope.
///
/// One lock covers the window this host built last (its serial, the
/// generation it was opened in and the instance itself) and the custody's
/// profile folder (the generation it was created for and its exact path).
/// Every open, focus and close takes it:
/// - only an open window of the current generation is focused or kept;
/// - the window and the folder of any other generation, or of a signed-out or
///   expired account, are closed and named for removal by whichever step sees
///   them first: the status forwarder, a sign-out command, an open;
/// - each generation opens on a folder of its own, created fresh directly in
///   the root and reused while the generation lasts. The removal of an ended
///   folder, which retries on a detached thread while the WebView releases
///   its files, therefore never reaches a newer custody's folder.
pub(crate) struct CloudWindowCustody {
    /// The cloud root: every profile folder lives directly in it.
    root: PathBuf,
    state: Mutex<Custody>,
}

#[derive(Default)]
struct Custody {
    /// How many windows this host built: the serial of the last one.
    built: u64,
    scope: Option<(u64, u64)>,
    window: Option<OwnedWindow>,
    profile: Option<OwnedProfile>,
}

/// A window this host built.
struct OwnedWindow {
    serial: u64,
    generation: AccountGeneration,
    instance: Box<dyn CloudWindowInstance>,
}

/// A custody's profile folder.
struct OwnedProfile {
    generation: AccountGeneration,
    dir: PathBuf,
}

/// What a custody step ended: the serials of the windows it closed, and the
/// owned folders to remove ([`CloudWindowCustody::finish`]). The current
/// custody's folder is never among them.
#[must_use]
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct CloudEnding {
    pub(crate) closed: Vec<u64>,
    pub(crate) remove: Vec<PathBuf>,
}

impl CloudEnding {
    fn remove_folder(&mut self, dir: PathBuf) {
        if !self.remove.contains(&dir) {
            self.remove.push(dir);
        }
    }

    pub(crate) fn absorb(&mut self, other: Self) {
        self.closed.extend(other.closed);
        for dir in other.remove {
            self.remove_folder(dir);
        }
    }
}

impl Custody {
    fn reconcile(&mut self, account: &dyn AccountCustody, ending: &mut CloudEnding) {
        let scope = account.scope();
        let current = if self.scope == scope {
            account.current()
        } else {
            None
        };
        self.scope = scope;
        self.end_ended(current, ending);
    }

    /// Closes the recorded window and gives up the recorded folder when their
    /// custody has ended.
    fn end_ended(
        &mut self,
        current: Option<(AccountGeneration, NanoAccountStateV1)>,
        ending: &mut CloudEnding,
    ) {
        if let Some(window) = self
            .window
            .take_if(|window| custody_ended(window.generation, current))
        {
            window.instance.forget();
            ending.closed.push(window.serial);
        }
        if let Some(profile) = self
            .profile
            .take_if(|profile| custody_ended(profile.generation, current))
        {
            ending.remove_folder(profile.dir);
        }
    }

    /// Focuses the recorded window when it was opened in `generation` and is
    /// still open. One the person closed is dropped from the record here; its
    /// custody keeps the folder for the next open.
    fn focus_open(&mut self, generation: AccountGeneration) -> bool {
        let Some(window) = self
            .window
            .as_ref()
            .filter(|window| window.generation == generation)
        else {
            return false;
        };
        if window.instance.is_open() {
            window.instance.focus();
            return true;
        }
        self.window = None;
        false
    }
}

impl CloudWindowCustody {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            state: Mutex::new(Custody::default()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Custody> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The custody step of an account change (the status forwarder and
    /// sign-out command). It closes the window and gives up the folder of an
    /// ended custody. It also names for removal every owned folder in the
    /// root except the current custody's, including those of earlier runs
    /// and builds.
    pub(crate) fn end(&self, account: &dyn AccountCustody) -> CloudEnding {
        let mut custody = self.lock();
        let mut ending = CloudEnding::default();
        custody.reconcile(account, &mut ending);
        let current = custody
            .profile
            .as_ref()
            .map(|profile| profile.dir.as_path());
        for dir in owned_folders(&self.root, current) {
            ending.remove_folder(dir);
        }
        ending
    }

    /// Check scope changes without scanning other profile folders on every
    /// account update. A new owner gets a fresh browser profile.
    pub(crate) fn refresh(&self, account: &dyn AccountCustody) {
        let mut ending = CloudEnding::default();
        self.lock().reconcile(account, &mut ending);
        self.finish(ending);
    }

    /// A deep link never falls back to simply focusing the previous page.
    /// Require a valid target while holding the same lock as every open.
    pub(crate) fn open_target(
        &self,
        account: &dyn AccountCustody,
        generation: AccountGeneration,
        url: &Url,
        current: impl Fn() -> bool,
        build: impl FnOnce(&Path) -> Result<Box<dyn CloudWindowInstance>, NanoError>,
    ) -> (Result<(), NanoError>, CloudEnding) {
        let mut custody = self.lock();
        let mut ending = CloudEnding::default();
        custody.reconcile(account, &mut ending);
        let outcome = (|| {
            account.may_open(generation)?;
            if !current() {
                return Err(NanoError::SignInRequired);
            }
            if let Some(window) = custody
                .window
                .as_ref()
                .filter(|window| window.generation == generation && window.instance.is_open())
            {
                window.instance.navigate(url)?;
                if current() {
                    window.instance.focus();
                }
            } else {
                self.open_locked(
                    &mut custody,
                    account,
                    generation,
                    |dir| {
                        if !current() {
                            return Err(NanoError::SignInRequired);
                        }
                        build(dir)
                    },
                    &mut ending,
                )?;
            }
            custody.reconcile(account, &mut ending);
            if !current() {
                return Err(NanoError::SignInRequired);
            }
            account.may_open(generation)
        })();
        (outcome, ending)
    }

    /// The fast path of an open: focuses the window of `generation` when it is
    /// the current custody's and still open (`true`). The window of an ended
    /// custody is closed first, never shown.
    pub(crate) fn focus(
        &self,
        account: &dyn AccountCustody,
        generation: AccountGeneration,
    ) -> (bool, CloudEnding) {
        let mut custody = self.lock();
        let mut ending = CloudEnding::default();
        custody.reconcile(account, &mut ending);
        let focused = account.may_open(generation).is_ok() && custody.focus_open(generation);
        (focused, ending)
    }

    /// Opens the window of custody `generation`; `build` creates it on the
    /// custody's profile folder. All of it runs under the lock:
    /// 1. it ends an ended custody;
    /// 2. it checks the gate again;
    /// 3. it focuses the custody's open window, when another open built it;
    /// 4. it takes the custody's folder, or creates a fresh one and names every
    ///    other owned folder for removal;
    /// 5. it builds and records the window;
    /// 6. when the custody ended meanwhile (a racing sign-out), it closes that
    ///    window again and refuses.
    pub(crate) fn open(
        &self,
        account: &dyn AccountCustody,
        generation: AccountGeneration,
        build: impl FnOnce(&Path) -> Result<Box<dyn CloudWindowInstance>, NanoError>,
    ) -> (Result<(), NanoError>, CloudEnding) {
        let mut custody = self.lock();
        let mut ending = CloudEnding::default();
        custody.reconcile(account, &mut ending);
        let opened = self.open_locked(&mut custody, account, generation, build, &mut ending);
        (opened, ending)
    }

    fn open_locked(
        &self,
        custody: &mut Custody,
        account: &dyn AccountCustody,
        generation: AccountGeneration,
        build: impl FnOnce(&Path) -> Result<Box<dyn CloudWindowInstance>, NanoError>,
        ending: &mut CloudEnding,
    ) -> Result<(), NanoError> {
        account.may_open(generation)?;
        if custody.focus_open(generation) {
            return Ok(());
        }
        let dir = match &custody.profile {
            Some(profile) if profile.generation == generation => profile.dir.clone(),
            _ => {
                let dir = create_profile(&self.root)?;
                // A new custody: every other owned folder belongs to an ended one.
                for leftover in owned_folders(&self.root, Some(&dir)) {
                    ending.remove_folder(leftover);
                }
                custody.profile = Some(OwnedProfile {
                    generation,
                    dir: dir.clone(),
                });
                dir
            }
        };
        let instance = build(&dir)?;
        custody.built += 1;
        custody.window = Some(OwnedWindow {
            serial: custody.built,
            generation,
            instance,
        });
        let closed = ending.closed.len();
        custody.reconcile(account, ending);
        if ending.closed.len() > closed {
            return Err(NanoError::SignInRequired);
        }
        Ok(())
    }

    /// Removes the folders `ending` names on a detached thread: nothing waits
    /// for the best-effort cleanup.
    pub(crate) fn finish(&self, ending: CloudEnding) {
        if ending.remove.is_empty() {
            return;
        }
        let root = self.root.clone();
        std::thread::spawn(move || remove_owned(&root, &ending.remove));
    }

    /// [`Self::finish`] on the calling thread, for the tests.
    #[cfg(test)]
    pub(crate) fn remove_now(&self, ending: &CloudEnding) {
        remove_owned(&self.root, &ending.remove);
    }

    #[cfg(test)]
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }
}

/// Creates a fresh profile folder directly in `root`, which must be a plain
/// directory.
fn create_profile(root: &Path) -> Result<PathBuf, NanoError> {
    std::fs::create_dir_all(root).map_err(|_| NanoError::FeatureUnavailable)?;
    if !is_plain_directory(root) {
        return Err(NanoError::FeatureUnavailable);
    }
    let dir = root.join(format!("{PROFILE_PREFIX}{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir(&dir).map_err(|_| NanoError::FeatureUnavailable)?;
    Ok(dir)
}

/// Whether `name` is a folder the custody owns in the cloud root: a profile
/// folder, or the flat profile of earlier builds.
fn is_owned_name(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    name == FLAT_PROFILE
        || name.strip_prefix(PROFILE_PREFIX).is_some_and(|id| {
            id.len() == 32
                && id
                    .bytes()
                    .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        })
}

/// Whether `path` is itself a directory: not a symbolic link, a junction or
/// any other reparse point.
fn is_plain_directory(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| {
        metadata.is_dir() && !metadata.file_type().is_symlink() && !is_reparse_point(&metadata)
    })
}

#[cfg(windows)]
fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt as _;
    /// `FILE_ATTRIBUTE_REPARSE_POINT`.
    const REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &std::fs::Metadata) -> bool {
    false
}

/// The owned folders directly in `root`, except `keep`. Each is a plain
/// directory; there are none unless `root` itself is one.
fn owned_folders(root: &Path, keep: Option<&Path>) -> Vec<PathBuf> {
    if !is_plain_directory(root) {
        return Vec::new();
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter(|entry| is_owned_name(&entry.file_name()))
        .map(|entry| entry.path())
        .filter(|path| Some(path.as_path()) != keep && is_plain_directory(path))
        .collect()
}

/// Removes each of `folders` that is still an owned plain folder directly in
/// the plain directory `root`, with the retries of [`remove_profile`].
fn remove_owned(root: &Path, folders: &[PathBuf]) {
    for folder in folders {
        let owned = folder.parent() == Some(root)
            && folder.file_name().is_some_and(is_owned_name)
            && is_plain_directory(root)
            && is_plain_directory(folder);
        if owned {
            remove_profile(folder);
        }
    }
}

/// Removes the profile folder, retrying while the WebView releases its files.
fn remove_profile(profile_dir: &Path) {
    for attempt in 0..5 {
        match std::fs::remove_dir_all(profile_dir) {
            Ok(()) => return,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(300 * (attempt + 1))),
        }
    }
}

#[cfg(test)]
pub(crate) mod custody_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).expect("url")
    }

    #[test]
    fn nano_hosts_are_the_site_and_its_subdomains_only() {
        for allowed in [
            "https://nanoagents.ru/",
            "https://hermes.nanoagents.ru/chat?x=1",
            "https://a.b.nanoagents.ru/",
            "https://NANOAGENTS.RU/",
        ] {
            assert!(navigation_allowed(&url(allowed), None), "{allowed}");
        }
        for refused in [
            "http://nanoagents.ru/",
            "https://nanoagents.ru:8443/",
            "https://evilnanoagents.ru/",
            "https://nanoagents.ru.evil.example/",
            concat!("https://nanoagents.ru", "@evil.example/"),
            concat!("https://user:pass", "@nanoagents.ru/"),
            "https://example.com/?u=nanoagents.ru",
            "https://.nanoagents.ru/",
            "file:///C:/secret.txt",
            "javascript:alert(1)",
            "data:text/html,x",
            "blob:https://nanoagents.ru/abc",
            "ws://nanoagents.ru/",
        ] {
            if let Ok(parsed) = Url::parse(refused) {
                assert!(!navigation_allowed(&parsed, None), "{refused}");
            }
        }
        assert!(navigation_allowed(&url("about:blank"), None));
    }

    #[test]
    fn the_development_origin_is_allowed_only_when_configured() {
        let origin = "http://127.0.0.1:8787";
        assert!(!navigation_allowed(
            &url("http://127.0.0.1:8787/cloud"),
            None
        ));
        assert!(navigation_allowed(
            &url("http://127.0.0.1:8787/cloud"),
            Some(origin)
        ));
        assert!(!navigation_allowed(
            &url("http://127.0.0.1:9999/cloud"),
            Some(origin)
        ));
        assert!(!navigation_allowed(
            &url("http://localhost:8787/cloud"),
            Some(origin)
        ));
        assert!(navigation_allowed(
            &url("https://nanoagents.ru/"),
            Some(origin)
        ));
    }

    #[test]
    fn the_default_url_follows_the_issuer() {
        let production = piui_nano::NanoConfig::from_parts(None, "0.3.0").expect("production");
        assert_eq!(default_cloud_url(&production).as_str(), DEFAULT_CLOUD_URL);
        let development = piui_nano::NanoConfig::from_parts(Some("http://127.0.0.1:8787"), "0.3.0")
            .expect("development");
        assert_eq!(
            default_cloud_url(&development).as_str(),
            "http://127.0.0.1:8787/cloud"
        );
        assert!(navigation_allowed(&default_cloud_url(&production), None));
    }

    #[test]
    fn no_capability_lists_the_cloud_window() {
        let capabilities = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        for entry in std::fs::read_dir(capabilities).expect("capabilities folder") {
            let text = std::fs::read_to_string(entry.expect("entry").path()).expect("capability");
            assert!(
                !text.contains(CLOUD_LABEL),
                "a capability lists the cloud window"
            );
            assert!(
                !text.contains("\"remote\""),
                "a capability grants a remote origin"
            );
        }
    }
}
