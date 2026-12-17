//! The cloud window's custody (ADR-084) without a Tauri application.
//!
//! The custody decides and closes through [`CloudWindowInstance`]; here each
//! instance is a recorded fake, and the account is a fake whose generation and
//! state the test sets at the exact step it needs, so every interleaving below
//! is deterministic. The generations come from a real account (local
//! sign-outs, no network call). The profile folders are real folders in a
//! temporary directory; on Windows a held handle without `FILE_SHARE_DELETE`
//! stands for a WebView that has not let go of its files yet, and directory
//! junctions (`mklink /J`, no privilege needed) for links into other places.
//!
//! What stays outside these tests: the Tauri window itself. Its handle
//! addresses its own runtime window (`WryWindowDispatcher { window_id }` in
//! tauri-runtime-wry 2.11.4), and Tauri keeps one window per label until the
//! destroyed one is gone (`WindowManager::prepare_window`, `on_window_close`);
//! [`TauriCloudWindow`] relies on both, and no unit test creates one on
//! Windows.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use piui_nano::status::NanoAccountStateV1::{
    self, Expired, Offline, SignedIn, SignedOut, SigningIn, Unsupported,
};
use piui_nano::{AccountGeneration, NanoAccount, NanoConfig, NanoError};

use super::*;
use crate::nano::tests::test_dir;

/// What the windows of a test saw, in order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Seen {
    Built(&'static str),
    Navigated(&'static str),
    Focused(&'static str),
    Forgotten(&'static str),
}

/// The windows a test builds, all recorded in one log; clones share it.
#[derive(Clone, Default)]
pub(crate) struct Windows {
    recorded: Arc<Mutex<Recorded>>,
}

#[derive(Default)]
struct Recorded {
    seen: Vec<Seen>,
    built: Vec<(&'static str, PathBuf, Arc<AtomicBool>)>,
}

impl Windows {
    /// Builds the window `name` on `profile`, as [`build`] builds one.
    pub(crate) fn window(
        &self,
        name: &'static str,
        profile: &Path,
    ) -> Box<dyn CloudWindowInstance> {
        let open = Arc::new(AtomicBool::new(true));
        let mut recorded = self.lock();
        recorded.seen.push(Seen::Built(name));
        recorded
            .built
            .push((name, profile.to_path_buf(), Arc::clone(&open)));
        Box::new(FakeWindow {
            name,
            open,
            windows: self.clone(),
        })
    }

    pub(crate) fn seen(&self) -> Vec<Seen> {
        self.lock().seen.clone()
    }

    /// The profile folder the window `name` was built on.
    pub(crate) fn profile(&self, name: &str) -> PathBuf {
        self.lock()
            .built
            .iter()
            .find(|(built, _, _)| *built == name)
            .map(|(_, profile, _)| profile.clone())
            .unwrap_or_else(|| panic!("no window {name} was built"))
    }

    /// The person closes the window `name` (its title bar button).
    fn close(&self, name: &str) {
        for (built, _, open) in &self.lock().built {
            if *built == name {
                open.store(false, Ordering::SeqCst);
            }
        }
    }

    fn lock(&self) -> MutexGuard<'_, Recorded> {
        self.recorded.lock().expect("the recorded windows")
    }
}

struct FakeWindow {
    name: &'static str,
    open: Arc<AtomicBool>,
    windows: Windows,
}

impl CloudWindowInstance for FakeWindow {
    fn is_open(&self) -> bool {
        self.open.load(Ordering::SeqCst)
    }

    fn focus(&self) {
        self.windows.lock().seen.push(Seen::Focused(self.name));
    }

    fn navigate(&self, _url: &Url) -> Result<(), NanoError> {
        self.windows.lock().seen.push(Seen::Navigated(self.name));
        Ok(())
    }

    fn forget(&self) {
        self.open.store(false, Ordering::SeqCst);
        self.windows.lock().seen.push(Seen::Forgotten(self.name));
    }
}

/// The account as the custody reads it, set by the test.
struct Account(
    Mutex<Option<(AccountGeneration, NanoAccountStateV1)>>,
    Mutex<Option<(u64, u64)>>,
);

impl Account {
    fn at(generation: AccountGeneration, state: NanoAccountStateV1) -> Self {
        Self(Mutex::new(Some((generation, state))), Mutex::new(None))
    }

    fn set(&self, generation: AccountGeneration, state: NanoAccountStateV1) {
        *self.0.lock().expect("the account") = Some((generation, state));
    }
}

impl AccountCustody for Account {
    fn scope(&self) -> Option<(u64, u64)> {
        *self.1.lock().expect("scope")
    }

    fn current(&self) -> Option<(AccountGeneration, NanoAccountStateV1)> {
        *self.0.lock().expect("the account")
    }

    /// The host's gate: signed in, within that generation.
    fn may_open(&self, generation: AccountGeneration) -> Result<(), NanoError> {
        match self.current() {
            Some((current, SignedIn)) if current == generation => Ok(()),
            _ => Err(NanoError::SignInRequired),
        }
    }
}

/// `N` distinct generations, in order, as a real account hands them out:
/// each local sign-out (no network call) ends one.
fn generations<const N: usize>() -> [AccountGeneration; N] {
    let account = NanoConfig::from_parts(None, "0.3.0")
        .and_then(|config| NanoAccount::with_store(config, None, None))
        .expect("account");
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    std::array::from_fn(|_| {
        let generation = account.generation();
        runtime
            .block_on(account.sign_out(false))
            .expect("local sign-out");
        generation
    })
}

/// A custody whose root is `cloud` in a fresh temporary directory (not yet
/// created), and that directory.
fn custody_in(purpose: &str) -> (CloudWindowCustody, PathBuf) {
    let directory = test_dir(purpose);
    (CloudWindowCustody::new(directory.join("cloud")), directory)
}

/// Holds a file in `folder` as a WebView that has not let go yet holds its
/// files: while the handle is open nobody can delete it (no
/// `FILE_SHARE_DELETE`).
#[cfg(windows)]
fn hold(folder: &Path) -> std::fs::File {
    use std::os::windows::fs::OpenOptionsExt as _;
    /// `FILE_SHARE_READ`.
    const SHARE_READ: u32 = 0x1;
    let data = folder.join(FLAT_PROFILE);
    std::fs::create_dir_all(&data).expect("the WebView's folder");
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .share_mode(SHARE_READ)
        .open(data.join("lockfile"))
        .expect("a held file")
}

/// A directory junction at `link` to `target`.
#[cfg(windows)]
fn junction(link: &Path, target: &Path) {
    let status = std::process::Command::new("cmd")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .stdout(std::process::Stdio::null())
        .status()
        .expect("cmd runs");
    assert!(
        status.success(),
        "mklink /J {} {}",
        link.display(),
        target.display()
    );
    assert!(
        !is_plain_directory(link),
        "a junction is no plain directory"
    );
}

/// Writes what a window's WebView keeps in its profile folder.
fn write_data(profile: &Path, content: &[u8]) {
    let data = profile.join(FLAT_PROFILE).join("Default");
    std::fs::create_dir_all(&data).expect("the WebView's data folder");
    std::fs::write(data.join("Cookies"), content).expect("the WebView's data");
}

fn read_data(profile: &Path) -> Vec<u8> {
    std::fs::read(profile.join(FLAT_PROFILE).join("Default").join("Cookies"))
        .expect("the WebView's data")
}

#[test]
fn a_custody_ends_with_its_generation_or_a_signed_out_or_expired_account() {
    let [a, b] = generations();
    for kept in [SignedIn, Offline, Unsupported] {
        assert!(!custody_ended(a, Some((a, kept))), "{kept:?}");
    }
    for ended in [SignedOut, Expired] {
        assert!(custody_ended(a, Some((a, ended))), "{ended:?}");
    }
    for any in [
        SignedIn,
        Offline,
        Unsupported,
        SigningIn,
        SignedOut,
        Expired,
    ] {
        assert!(custody_ended(a, Some((b, any))), "{any:?}");
    }
    assert!(custody_ended(a, None), "no account");
}

/// Root's hypothesis A. The status forwarder is starved while A signs out and
/// B signs in, so it later sees the coalesced change "A signed in, then B
/// signed in". Before the custody, that step closed whatever window carried
/// the label, B's by then.
#[test]
fn a_starved_forwarder_keeps_the_window_of_the_newer_sign_in() {
    let (custody, directory) = custody_in("cloud-custody-coalesced");
    let [a, signed_out, b] = generations();
    let account = Account::at(a, SignedIn);
    let windows = Windows::default();

    let (opened, ending) = custody.open(&account, a, |profile| Ok(windows.window("A", profile)));
    assert_eq!(opened, Ok(()));
    assert_eq!(ending, CloudEnding::default());
    let profile_a = windows.profile("A");

    // A signs out, B signs in; no custody step runs in between.
    account.set(signed_out, SignedOut);
    account.set(b, SignedIn);

    // B's open never shows A's window: it closes it, and B opens on a folder
    // of its own.
    let (opened, ending) = custody.open(&account, b, |profile| Ok(windows.window("B", profile)));
    assert_eq!(opened, Ok(()));
    assert_eq!(ending.closed, [1]);
    assert_eq!(ending.remove.as_slice(), std::slice::from_ref(&profile_a));
    let profile_b = windows.profile("B");
    assert_ne!(profile_a, profile_b);
    assert!(profile_b.is_dir());

    // The starved forwarder runs now: its trigger fires on the generation
    // change alone, and its step keeps B's window and folder.
    assert!(crate::nano::cloud_custody_ended(
        (a, SignedIn),
        (b, SignedIn)
    ));
    let late = custody.end(&account);
    assert!(late.closed.is_empty(), "{late:?}");
    assert!(!late.remove.contains(&profile_b), "{late:?}");

    // B's next open focuses B's own window.
    let (focused, ending) = custody.focus(&account, b);
    assert!(focused);
    assert_eq!(ending, CloudEnding::default());
    assert_eq!(
        windows.seen(),
        [
            Seen::Built("A"),
            Seen::Forgotten("A"),
            Seen::Built("B"),
            Seen::Focused("B")
        ]
    );
    let _ = std::fs::remove_dir_all(directory);
}

/// The variant of A where the forwarder is starved: the fast path once
/// focused whatever window carried the label, A's window for B.
#[test]
fn target_reopens_exactly_one_authorized_page_and_fences_profile_changes() {
    let (custody, directory) = custody_in("cloud-target");
    let [generation] = generations();
    let account = Account::at(generation, SignedIn);
    *account.1.lock().expect("scope") = Some((1, 1));
    let windows = Windows::default();
    let (opened, _) = custody.open(&account, generation, |dir| Ok(windows.window("A", dir)));
    opened.expect("opened");
    let url =
        Url::parse("https://example.invalid/api/hermes/sso/desktop?code=synthetic").expect("URL");
    let (stale, _) = custody.open_target(&account, generation, &url, || false, |_| panic!("stale"));
    assert_eq!(stale, Err(NanoError::SignInRequired));
    assert_eq!(windows.seen(), [Seen::Built("A")]);
    let (opened, _) = custody.open_target(&account, generation, &url, || true, |_| panic!("reuse"));
    opened.expect("navigated");
    assert_eq!(
        windows.seen(),
        [Seen::Built("A"), Seen::Navigated("A"), Seen::Focused("A")]
    );
    *account.1.lock().expect("scope") = Some((1, 2));
    let (opened, ending) = custody.open_target(
        &account,
        generation,
        &url,
        || true,
        |dir| Ok(windows.window("B", dir)),
    );
    opened.expect("new profile");
    assert_eq!(ending.closed, [1]);
    assert_eq!(ending.remove, [windows.profile("A")]);
    assert_ne!(windows.profile("A"), windows.profile("B"));
    assert_eq!(
        &windows.seen()[3..],
        &[Seen::Forgotten("A"), Seen::Built("B")]
    );
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn the_fast_path_shows_only_the_current_custodys_window() {
    let (custody, directory) = custody_in("cloud-custody-focus");
    let [a, b] = generations();
    let account = Account::at(a, SignedIn);
    let windows = Windows::default();
    let (opened, _) = custody.open(&account, a, |profile| Ok(windows.window("A", profile)));
    assert_eq!(opened, Ok(()));
    let (focused, ending) = custody.focus(&account, a);
    assert!(focused, "A's own window is shown again");
    assert_eq!(ending, CloudEnding::default());

    // B is signed in before any custody step ran: B's fast path closes A's
    // window instead of showing it, and shows nothing itself.
    account.set(b, SignedIn);
    let (focused, ending) = custody.focus(&account, b);
    assert!(!focused);
    assert_eq!(ending.closed, [1]);
    assert_eq!(ending.remove, [windows.profile("A")]);
    assert_eq!(
        windows.seen(),
        [Seen::Built("A"), Seen::Focused("A"), Seen::Forgotten("A")]
    );
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn the_same_custody_keeps_its_window_offline_and_reopens_on_its_own_folder() {
    let (custody, directory) = custody_in("cloud-custody-same");
    let [a] = generations();
    let account = Account::at(a, SignedIn);
    let windows = Windows::default();
    let (opened, _) = custody.open(&account, a, |profile| Ok(windows.window("first", profile)));
    assert_eq!(opened, Ok(()));
    let profile = windows.profile("first");
    write_data(&profile, b"first");

    // Offline and back is no custody change: window and folder stay.
    account.set(a, Offline);
    assert_eq!(custody.end(&account), CloudEnding::default());
    account.set(a, SignedIn);
    assert_eq!(custody.end(&account), CloudEnding::default());

    // The person closes the window: the fast path shows nothing, ends nothing.
    windows.close("first");
    let (focused, ending) = custody.focus(&account, a);
    assert!(!focused);
    assert_eq!(ending, CloudEnding::default());

    // A build that fails (a destroyed window may still hold the label) keeps
    // the folder; the next open builds on the same folder and its data.
    let (opened, ending) = custody.open(&account, a, |_| Err(NanoError::FeatureUnavailable));
    assert_eq!(opened, Err(NanoError::FeatureUnavailable));
    assert_eq!(ending, CloudEnding::default());
    let (opened, ending) =
        custody.open(&account, a, |profile| Ok(windows.window("second", profile)));
    assert_eq!(opened, Ok(()));
    assert_eq!(ending, CloudEnding::default());
    assert_eq!(windows.profile("second"), profile);
    assert_eq!(read_data(&profile), b"first");
    assert_eq!(
        windows.seen(),
        [Seen::Built("first"), Seen::Built("second")]
    );
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn a_sign_out_racing_the_open_closes_the_window_it_just_built() {
    let (custody, directory) = custody_in("cloud-custody-racing");
    let [a, signed_out] = generations();
    let account = Account::at(a, SignedIn);
    let windows = Windows::default();
    let (opened, ending) = custody.open(&account, a, |profile| {
        // The sign-out ends the generation while the window is being built.
        account.set(signed_out, SignedOut);
        Ok(windows.window("A", profile))
    });
    assert_eq!(opened, Err(NanoError::SignInRequired));
    assert_eq!(ending.closed, [1]);
    assert_eq!(ending.remove, [windows.profile("A")]);
    assert_eq!(windows.seen(), [Seen::Built("A"), Seen::Forgotten("A")]);
    custody.remove_now(&ending);
    assert!(!windows.profile("A").exists());
    // Nothing of that custody is left.
    assert_eq!(custody.end(&account), CloudEnding::default());
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn an_open_outside_the_current_custody_builds_nothing() {
    let (custody, directory) = custody_in("cloud-custody-refused");
    let [a, b] = generations();
    for (account, opening) in [
        // The gate passed in an earlier generation.
        (Account::at(b, SignedIn), a),
        (Account::at(a, Offline), a),
        (Account::at(a, SigningIn), a),
        (Account::at(a, SignedOut), a),
        (Account::at(a, Expired), a),
    ] {
        let (opened, ending) = custody.open(&account, opening, |_| panic!("nothing is built"));
        assert_eq!(opened, Err(NanoError::SignInRequired));
        assert_eq!(ending, CloudEnding::default());
        let (focused, ending) = custody.focus(&account, opening);
        assert!(!focused);
        assert_eq!(ending, CloudEnding::default());
    }
    assert!(!custody.root().exists(), "no folder was created");
    let _ = std::fs::remove_dir_all(directory);
}

/// Why each custody needs a folder of its own (root's part B, the layout
/// before the custody). A retried removal takes whatever its folder holds
/// when an attempt finally succeeds. With one shared folder, the removal an
/// ended custody started deleted what a newer custody's window had written
/// there while the old WebView still held its files.
#[cfg(windows)]
#[test]
fn a_retried_removal_takes_whatever_its_folder_holds_when_it_succeeds() {
    let directory = test_dir("cloud-shared-folder");
    let shared = directory.join("nano-cloud");
    let held = hold(&shared);
    write_data(&shared.join("newer"), b"newer");
    let removal = std::thread::spawn({
        let shared = shared.clone();
        move || remove_profile(&shared)
    });
    drop(held);
    removal.join().expect("the removal");
    assert!(
        !shared.join("newer").exists(),
        "the old removal took the newer custody's data"
    );
    let _ = std::fs::remove_dir_all(directory);
}

/// Root's part B with the custody: A's removal retries on its own thread
/// while A's WebView still holds a file, and B opens and writes meanwhile.
#[cfg(windows)]
#[test]
fn an_ended_custodys_removal_never_reaches_the_newer_custodys_folder() {
    let (custody, directory) = custody_in("cloud-custody-folders");
    let [a, signed_out, b, b_signed_out] = generations();
    let account = Account::at(a, SignedIn);
    let windows = Windows::default();
    let (opened, _) = custody.open(&account, a, |profile| Ok(windows.window("A", profile)));
    assert_eq!(opened, Ok(()));
    let profile_a = windows.profile("A");
    let held = hold(&profile_a);

    // A signs out: its custody step names exactly A's window and folder.
    account.set(signed_out, SignedOut);
    let ended = custody.end(&account);
    assert_eq!(ended.closed, [1]);
    assert_eq!(ended.remove.as_slice(), std::slice::from_ref(&profile_a));
    // The removal retries on its own thread, as `finish` runs it.
    let root = custody.root().to_path_buf();
    let removal = std::thread::spawn(move || remove_owned(&root, &ended.remove));

    // Meanwhile B signs in and opens, and its WebView writes its data.
    account.set(b, SignedIn);
    let (opened, opening) = custody.open(&account, b, |profile| Ok(windows.window("B", profile)));
    assert_eq!(opened, Ok(()));
    let profile_b = windows.profile("B");
    assert_ne!(profile_a, profile_b);
    assert!(!opening.remove.contains(&profile_b), "{opening:?}");
    write_data(&profile_b, b"B");
    // B's own open names A's folder too; that removal runs as well.
    let root = custody.root().to_path_buf();
    let sweep = std::thread::spawn(move || remove_owned(&root, &opening.remove));

    // A's WebView lets go.
    drop(held);
    removal.join().expect("the removal");
    sweep.join().expect("the sweep");
    assert!(
        !profile_a.exists(),
        "A's folder is gone once A's WebView let go"
    );
    assert_eq!(read_data(&profile_b), b"B", "B's folder and data stay");

    // A starved forwarder's step after B opened names nothing at all.
    assert_eq!(custody.end(&account), CloudEnding::default());

    // B's own sign-out ends B's window and folder.
    account.set(b_signed_out, SignedOut);
    let ended = custody.end(&account);
    assert_eq!(ended.closed, [2]);
    assert_eq!(ended.remove.as_slice(), std::slice::from_ref(&profile_b));
    custody.remove_now(&ended);
    assert!(!profile_b.exists());
    assert_eq!(
        windows.seen(),
        [
            Seen::Built("A"),
            Seen::Forgotten("A"),
            Seen::Built("B"),
            Seen::Forgotten("B")
        ]
    );
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn only_owned_plain_folders_directly_in_the_root_are_named_and_removed() {
    let directory = test_dir("cloud-sweep");
    let root = directory.join("cloud");
    let owned = root.join(format!("{PROFILE_PREFIX}0123456789abcdef0123456789abcdef"));
    let flat = root.join(FLAT_PROFILE);
    let others: Vec<PathBuf> = [
        "profile-0123456789abcdef0123456789abcde",
        "profile-1123456789abcdef0123456789abcdef0",
        // Upper case (no other name here differs from it in case only).
        "profile-ABCDEF0123456789ABCDEF0123456789",
        "profile-2123456789abcdef0123456789abcdeg",
        "Profile-3123456789abcdef0123456789abcdef",
        "profile-",
        "EBWebView2",
        "other",
    ]
    .iter()
    .map(|name| root.join(name))
    .collect();
    for folder in others.iter().chain([&owned, &flat]) {
        write_data(folder, b"x");
    }
    // A file with a profile folder's name is no folder.
    let file = root.join(format!("{PROFILE_PREFIX}fedcba9876543210fedcba9876543210"));
    std::fs::write(&file, b"not a folder").expect("file");
    // A profile name below the root is not directly in it.
    let nested = root
        .join("other")
        .join(format!("{PROFILE_PREFIX}00000000000000000000000000000000"));
    write_data(&nested, b"x");
    // A junction with a profile folder's name leads elsewhere.
    #[cfg(windows)]
    let (link, outside) = {
        let outside = directory.join("outside");
        write_data(&outside, b"outside");
        let link = root.join(format!("{PROFILE_PREFIX}abababababababababababababababab"));
        junction(&link, &outside);
        (link, outside)
    };

    let custody = CloudWindowCustody::new(root.clone());
    let [a] = generations();
    let account = Account::at(a, SignedOut);
    let mut named = custody.end(&account).remove;
    named.sort();
    let mut expected = vec![owned.clone(), flat.clone()];
    expected.sort();
    assert_eq!(named, expected);
    custody.remove_now(&CloudEnding {
        closed: Vec::new(),
        remove: named,
    });
    assert!(!owned.exists());
    assert!(!flat.exists());
    for folder in &others {
        assert_eq!(read_data(folder), b"x", "{}", folder.display());
    }
    assert!(file.is_file());
    assert_eq!(read_data(&nested), b"x");
    #[cfg(windows)]
    assert_eq!(read_data(&outside), b"outside");

    // Named by hand, nothing but an owned plain folder directly in the root
    // is removed either.
    let mut wrong = vec![root.join("other"), nested.clone(), file.clone()];
    wrong.extend(others.iter().cloned());
    #[cfg(windows)]
    wrong.push(link.clone());
    custody.remove_now(&CloudEnding {
        closed: Vec::new(),
        remove: wrong,
    });
    for folder in &others {
        assert_eq!(read_data(folder), b"x", "{}", folder.display());
    }
    assert_eq!(read_data(&nested), b"x");
    assert!(file.is_file());
    #[cfg(windows)]
    {
        assert_eq!(read_data(&outside), b"outside");
        std::fs::remove_dir(&link).expect("the junction itself");
    }
    let _ = std::fs::remove_dir_all(directory);
}

#[cfg(windows)]
#[test]
fn a_linked_root_is_neither_swept_nor_opened_in() {
    let directory = test_dir("cloud-linked-root");
    let elsewhere = directory.join("elsewhere");
    let leftover = elsewhere.join(format!("{PROFILE_PREFIX}0123456789abcdef0123456789abcdef"));
    write_data(&leftover, b"elsewhere");
    let root = directory.join("cloud");
    junction(&root, &elsewhere);
    let custody = CloudWindowCustody::new(root.clone());
    let [a] = generations();
    let account = Account::at(a, SignedIn);

    assert_eq!(custody.end(&account), CloudEnding::default());
    let (opened, ending) = custody.open(&account, a, |_| panic!("nothing is built"));
    assert_eq!(opened, Err(NanoError::FeatureUnavailable));
    assert_eq!(ending, CloudEnding::default());
    // Named by hand, the folder behind the link stays too.
    custody.remove_now(&CloudEnding {
        closed: Vec::new(),
        remove: vec![root.join(format!("{PROFILE_PREFIX}0123456789abcdef0123456789abcdef"))],
    });
    assert_eq!(read_data(&leftover), b"elsewhere");
    assert_eq!(
        std::fs::read_dir(&elsewhere).expect("elsewhere").count(),
        1,
        "no profile folder was created behind the link"
    );
    std::fs::remove_dir(&root).expect("the junction itself");
    let _ = std::fs::remove_dir_all(directory);
}
