//! Updates of installed harness CLIs (ADR-105).
//!
//! A newer release is offered only for a copy the app can name exactly: a
//! global npm package the app launches from, or Claude Code's own native
//! install. The version comes from `npm view`, the update is `npm install -g`
//! into that same prefix (or `claude update`). Package names and arguments are
//! fixed here; no shell is used.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use piui_platform::{ProcessContainment, ProcessId};
#[cfg(unix)]
use piui_platform::{ProcessGroupId, UnixProcessGroup};
#[cfg(windows)]
use piui_platform::{SuspendedProcess, WindowsJob};

use crate::native_version::NativeVersion;
use crate::workspace_runtime::{HarnessKind, native_sign_in_environment};

const CLAUDE_PACKAGE: &str = "@anthropic-ai/claude-code";
const CODEX_PACKAGE: &str = "@openai/codex";
const PI_PACKAGE: &str = "@earendil-works/pi-coding-agent";
const OPENCODE_PACKAGE: &str = "opencode-ai";

const VIEW_TIMEOUT: Duration = Duration::from_secs(20);
const UPDATE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// How long a looked-up release is reused.
const LATEST_TTL: Duration = Duration::from_secs(60 * 60);
const OUTPUT_LIMIT: usize = 16 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
enum Method {
    Npm { prefix: PathBuf },
    Native { program: PathBuf },
}

/// An installed harness the app knows how to update.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessInstall {
    pub harness: HarnessKind,
    pub installed: String,
    package: &'static str,
    method: Method,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HarnessUpdateError {
    /// Node.js or npm was not found.
    NpmMissing,
    /// The program's files are held by a running process.
    Busy,
    Failed,
    TimedOut,
}

/// The install behind a launch location (an executable, entry script or shim).
/// `roots` are the global npm `node_modules` folders; `home` the user's.
#[must_use]
pub fn install_at(
    harness: HarnessKind,
    location: &Path,
    version: Option<&str>,
) -> Option<HarnessInstall> {
    let roots = crate::real_rpc::global_package_roots();
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    install_in(
        harness,
        location,
        version,
        &roots,
        home.map(PathBuf::from).as_deref(),
    )
}

fn install_in(
    harness: HarnessKind,
    location: &Path,
    version: Option<&str>,
    roots: &[PathBuf],
    home: Option<&Path>,
) -> Option<HarnessInstall> {
    let package = match harness {
        HarnessKind::ClaudeCode => CLAUDE_PACKAGE,
        HarnessKind::Codex => CODEX_PACKAGE,
        HarnessKind::Pi => PI_PACKAGE,
        HarnessKind::Acp(_) => OPENCODE_PACKAGE,
        _ => return None,
    };
    let is_acp = matches!(harness, HarnessKind::Acp(_));
    for root in roots {
        let Some(prefix) = npm_prefix(root) else {
            continue;
        };
        let folder = root.join(package);
        // An ACP agent may be launched through its npm shim next to the prefix.
        let shim = is_acp
            && location.parent() == Some(prefix.as_path())
            && location
                .file_stem()
                .is_some_and(|stem| stem.eq_ignore_ascii_case("opencode"));
        if !(location.starts_with(&folder) || shim) {
            continue;
        }
        let installed = package_version(&folder)?;
        return Some(HarnessInstall {
            harness,
            installed,
            package,
            method: Method::Npm { prefix },
        });
    }
    if harness == HarnessKind::ClaudeCode && location.starts_with(home?.join(".local/bin")) {
        return Some(HarnessInstall {
            harness,
            installed: version?.to_owned(),
            package,
            method: Method::Native {
                program: location.to_path_buf(),
            },
        });
    }
    None
}

/// The `--prefix` that installs into `root`; `None` for pnpm and bun folders,
/// which npm must not write to.
fn npm_prefix(root: &Path) -> Option<PathBuf> {
    let text = root.to_string_lossy().to_ascii_lowercase();
    if text.contains("pnpm") || text.contains(".bun") {
        return None;
    }
    let parent = root.parent()?;
    if cfg!(windows) {
        Some(parent.to_path_buf())
    } else if parent.file_name().is_some_and(|name| name == "lib") {
        parent.parent().map(Path::to_path_buf)
    } else {
        None
    }
}

fn package_version(folder: &Path) -> Option<String> {
    let text = std::fs::read_to_string(folder.join("package.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let version = value.get("version")?.as_str()?;
    NativeVersion::parse(version)?;
    Some(version.to_owned())
}

/// The release to offer: `latest` only when it is above what is installed.
#[must_use]
pub fn newer_release(installed: &str, latest: &str) -> bool {
    match (
        NativeVersion::parse(installed),
        NativeVersion::parse(latest),
    ) {
        (Some(installed), Some(latest)) => latest.is_release_after(installed),
        _ => false,
    }
}

fn latest_cache() -> &'static Mutex<HashMap<&'static str, (Instant, String)>> {
    static CACHE: OnceLock<Mutex<HashMap<&'static str, (Instant, String)>>> = OnceLock::new();
    CACHE.get_or_init(Mutex::default)
}

/// The newest published release of an install, asked through the user's npm.
pub fn latest_release(install: &HarnessInstall) -> Result<String, HarnessUpdateError> {
    if let Some((at, version)) = latest_cache()
        .lock()
        .ok()
        .and_then(|cache| cache.get(install.package).cloned())
        && at.elapsed() < LATEST_TTL
    {
        return Ok(version);
    }
    let (node, npm) = npm()?;
    let arguments = [
        npm.into_os_string(),
        "view".into(),
        install.package.into(),
        "version".into(),
    ];
    let output = run(install.harness, &node, &arguments, VIEW_TIMEOUT)?;
    let version = output
        .stdout
        .lines()
        .map(str::trim)
        .find(|line| NativeVersion::parse(line).is_some())
        .ok_or(HarnessUpdateError::Failed)?
        .to_owned();
    if let Ok(mut cache) = latest_cache().lock() {
        cache.insert(install.package, (Instant::now(), version.clone()));
    }
    Ok(version)
}

/// Installs the newest release over `install`.
pub fn update(install: &HarnessInstall) -> Result<(), HarnessUpdateError> {
    let (program, arguments): (PathBuf, Vec<OsString>) = match &install.method {
        Method::Npm { prefix } => {
            let (node, npm) = npm()?;
            (
                node,
                vec![
                    npm.into_os_string(),
                    "install".into(),
                    "--global".into(),
                    "--prefix".into(),
                    prefix.clone().into_os_string(),
                    "--no-fund".into(),
                    "--no-audit".into(),
                    format!("{}@latest", install.package).into(),
                ],
            )
        }
        Method::Native { program } => (program.clone(), vec!["update".into()]),
    };
    run(install.harness, &program, &arguments, UPDATE_TIMEOUT).map(|_| ())
}

/// Node.js and the npm that comes with it.
fn npm() -> Result<(PathBuf, PathBuf), HarnessUpdateError> {
    let node =
        crate::workspace_runtime::resolve_node().map_err(|_| HarnessUpdateError::NpmMissing)?;
    let beside = node.parent().into_iter().flat_map(|bin| {
        [
            bin.join("node_modules/npm/bin/npm-cli.js"),
            bin.join("../lib/node_modules/npm/bin/npm-cli.js"),
        ]
    });
    let global = crate::real_rpc::global_package_roots()
        .into_iter()
        .map(|root| root.join("npm/bin/npm-cli.js"));
    let cli = beside
        .chain(global)
        .find(|path| path.is_file())
        .ok_or(HarnessUpdateError::NpmMissing)?;
    Ok((node, cli))
}

struct Output {
    stdout: String,
}

fn drain(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let Some(mut pipe) = pipe else {
            return String::new();
        };
        let mut chunk = [0_u8; 4096];
        while let Ok(read) = pipe.read(&mut chunk) {
            if read == 0 {
                break;
            }
            kept.extend_from_slice(&chunk[..read]);
            let excess = kept.len().saturating_sub(OUTPUT_LIMIT);
            kept.drain(..excess);
        }
        String::from_utf8_lossy(&kept).into_owned()
    })
}

/// Runs one fixed command in its own process tree, which is retired whether it
/// finishes or not. The environment is a sign-in terminal's: no operator,
/// lease or non-subscription variables.
fn run(
    harness: HarnessKind,
    program: &Path,
    arguments: &[OsString],
    timeout: Duration,
) -> Result<Output, HarnessUpdateError> {
    let mut environment =
        native_sign_in_environment(harness, crate::search_path::host_environment());
    // npm's install scripts run `node` by name.
    if let Ok(node) = crate::workspace_runtime::resolve_node()
        && let Some(bin) = node.parent()
    {
        let path = environment
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
            .map(|(_, value)| value.clone())
            .unwrap_or_default();
        let folders = std::iter::once(bin.to_path_buf()).chain(std::env::split_paths(&path));
        if let Ok(joined) = std::env::join_paths(folders) {
            environment.retain(|(name, _)| !name.eq_ignore_ascii_case("PATH"));
            environment.push(("PATH".into(), joined));
        }
    }
    let mut command = Command::new(program);
    command
        .args(arguments)
        .env_clear()
        .envs(environment)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_SUSPENDED: u32 = 0x0000_0004;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        command.process_group(0);
    }
    #[cfg(windows)]
    let mut job = WindowsJob::new().map_err(|_| HarnessUpdateError::Failed)?;
    let mut child = command.spawn().map_err(|_| HarnessUpdateError::Failed)?;
    #[cfg(windows)]
    {
        let resumed = ProcessId::new(child.id())
            .ok()
            .and_then(|pid| {
                job.assign_before_resume(SuspendedProcess::from_created_suspended(pid))
                    .ok()
            })
            .and_then(|assignment| job.resume_assigned(assignment).ok());
        if resumed.is_none() {
            let _ = job.force_terminate_tree();
            let _ = child.kill();
            let _ = child.wait();
            return Err(HarnessUpdateError::Failed);
        }
    }
    #[cfg(unix)]
    let mut group = {
        let Some(id) = i32::try_from(child.id())
            .ok()
            .and_then(|pid| ProcessGroupId::new(pid).ok())
        else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(HarnessUpdateError::Failed);
        };
        UnixProcessGroup::from_spawned_group(id)
    };
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => break None,
        }
    };
    #[cfg(windows)]
    {
        let _ = job.force_terminate_tree();
        let _ = job.close();
    }
    #[cfg(unix)]
    {
        let _ = group.force_terminate_tree();
        group.discard_after_supervisor_cleanup();
    }
    if status.is_none() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    let status = status.ok_or(HarnessUpdateError::TimedOut)?;
    if status.success() {
        return Ok(Output { stdout });
    }
    Err(failure(&stderr))
}

fn failure(stderr: &str) -> HarnessUpdateError {
    if ["EBUSY", "EPERM", "ETXTBSY"]
        .iter()
        .any(|code| stderr.contains(code))
    {
        HarnessUpdateError::Busy
    } else {
        HarnessUpdateError::Failed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("piui-update-{name}-{}", std::process::id()));
        let root = if cfg!(windows) {
            base.join("npm/node_modules")
        } else {
            base.join("npm/lib/node_modules")
        };
        let package = root.join(CLAUDE_PACKAGE);
        std::fs::create_dir_all(package.join("bin")).expect("package folder");
        std::fs::write(package.join("package.json"), r#"{"version":"2.1.353"}"#).expect("manifest");
        (base, root)
    }

    #[test]
    fn an_npm_install_is_updated_in_its_own_prefix() {
        let (base, root) = fixture("npm");
        let location = root.join(CLAUDE_PACKAGE).join("bin/claude.exe");
        let found = install_in(
            HarnessKind::ClaudeCode,
            &location,
            None,
            std::slice::from_ref(&root),
            None,
        )
        .expect("install");
        assert_eq!(found.installed, "2.1.353");
        assert_eq!(
            found.method,
            Method::Npm {
                prefix: base.join("npm")
            }
        );
        std::fs::remove_dir_all(base).expect("cleanup");
    }

    #[test]
    fn a_copy_from_elsewhere_is_not_offered() {
        let (base, root) = fixture("other");
        let roots = [root];
        let outside = base.join("vendor/claude.exe");
        assert!(
            install_in(
                HarnessKind::ClaudeCode,
                &outside,
                Some("1.0.0"),
                &roots,
                Some(&base)
            )
            .is_none()
        );
        let native = base.join(".local/bin/claude.exe");
        let found = install_in(
            HarnessKind::ClaudeCode,
            &native,
            Some("2.1.353"),
            &roots,
            Some(&base),
        )
        .expect("native install");
        assert_eq!(found.method, Method::Native { program: native });
        std::fs::remove_dir_all(base).expect("cleanup");
    }

    #[test]
    fn only_a_later_release_is_offered() {
        assert!(newer_release("2.1.353", "2.1.358"));
        assert!(newer_release("2.1.353", "2.2.0"));
        assert!(!newer_release("2.1.358", "2.1.358"));
        assert!(!newer_release("2.2.0", "2.1.358"));
        assert!(!newer_release("2.1.353", "2.1.358-beta.1"));
        assert!(!newer_release("unknown", "2.1.358"));
    }

    #[test]
    fn a_held_file_is_reported_as_busy() {
        assert_eq!(failure("npm error code EBUSY"), HarnessUpdateError::Busy);
        assert_eq!(failure("npm error code E404"), HarnessUpdateError::Failed);
    }
}
