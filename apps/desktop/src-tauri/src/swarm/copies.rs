//! Agents' own copies of a project and the branch that collects their work.

use crate::api::verified_project_directory;
use crate::state::HostState;
use crate::workspace_api::swarm_sessions::COPIES_DIRECTORY;
use piui_platform::available_space;
use piui_runtime::git::swarm::{self as git_swarm, Merged};
use piui_runtime::git::{self, ApplyTarget, GitError, GitRunner, RepositoryLocation};
use piui_swarm::host::{Base, Collected, Merge, MergeJob, RunRef};
use piui_swarm::model::Access;
use piui_swarm::{SwarmError, SwarmErrorCode};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::Semaphore;

/// Copies made at the same time; more would only fight over the disk.
const PARALLEL_COPIES: usize = 4;
/// A copy is not started with less than this left on its drive.
const FREE_SPACE: u64 = 2 * 1024 * 1024 * 1024;
const CHECK_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Where merged results are checked; kept between checks so that installed
/// dependencies stay.
const CHECK_COPY: &str = "merge";

static COPIES: Semaphore = Semaphore::const_new(PARALLEL_COPIES);

const fn refused(code: SwarmErrorCode) -> SwarmError {
    SwarmError::new(code)
}

fn git_failed(_: GitError) -> SwarmError {
    refused(SwarmErrorCode::GitFailed)
}

fn io(_: std::io::Error) -> SwarmError {
    refused(SwarmErrorCode::IoError)
}

pub(super) fn project(host: &HostState, workspace_id: &str) -> Result<PathBuf, SwarmError> {
    verified_project_directory(host, workspace_id, true)
        .map(|directory| directory.canonical_path().to_path_buf())
        .map_err(|error| {
            refused(match error.code {
                "NOT_TRUSTED" => SwarmErrorCode::NotTrusted,
                "NOT_FOUND" => SwarmErrorCode::NotFound,
                _ => SwarmErrorCode::IoError,
            })
        })
}

fn component(name: &str) -> Result<&str, SwarmError> {
    let plain = !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
    plain
        .then_some(name)
        .ok_or(refused(SwarmErrorCode::InvalidArgument))
}

fn short(run: &RunRef) -> Result<&str, SwarmError> {
    // Windows paths are short; eight digits tell the runs of one person apart.
    component(run.id.get(..8).unwrap_or(&run.id))
}

fn branch(run: &RunRef) -> Result<String, SwarmError> {
    Ok(format!("nano/swarm-{}", short(run)?))
}

fn run_folder(host: &HostState, run: &RunRef) -> Result<PathBuf, SwarmError> {
    let root = host.workspace.tools().worktree_root();
    Ok(root.join(COPIES_DIRECTORY).join(short(run)?))
}

fn copy_folder(host: &HostState, run: &RunRef, attempt: &str) -> Result<PathBuf, SwarmError> {
    Ok(run_folder(host, run)?.join(component(attempt)?))
}

/// The command that queues a heavy one behind those of the other agents
/// (ADR-113), and the script it needs, beside the copies.
pub(super) fn queue(host: &HostState) -> Option<String> {
    let folder = host
        .workspace
        .tools()
        .worktree_root()
        .join(COPIES_DIRECTORY);
    let script = folder.join("turn.mjs");
    let written = std::fs::read_to_string(&script).is_ok_and(|text| text == git_swarm::TURN_SOURCE);
    if !written {
        std::fs::create_dir_all(&folder).ok()?;
        std::fs::write(&script, git_swarm::TURN_SOURCE).ok()?;
    }
    // Forward slashes are read alike by every shell an agent may use.
    let script = git::plain_path(&script).to_str()?.replace('\\', "/");
    Some(format!("node \"{script}\""))
}

struct Repository {
    git: GitRunner,
    location: RepositoryLocation,
}

async fn repository(host: &HostState, run: &RunRef) -> Result<Repository, SwarmError> {
    let folder = project(host, &run.workspace_id)?;
    let git = host
        .workspace
        .tools()
        .git()
        .map_err(|_| refused(SwarmErrorCode::GitFailed))?;
    let location = git::locate(&git, &folder).await.map_err(git_failed)?;
    Ok(Repository { git, location })
}

/// Whether results could not be put together here: agents would get copies,
/// and this git cannot merge them.
pub(super) async fn git_is_old(host: &HostState, folder: &Path) -> bool {
    let Ok(git) = host.workspace.tools().git() else {
        return false;
    };
    match git::locate(&git, folder).await {
        Ok(location) => !git_swarm::can_merge(&git, &location.top).await,
        Err(_) => false,
    }
}

pub(super) async fn open(
    host: &HostState,
    run: &RunRef,
    access: Access,
) -> Result<Base, SwarmError> {
    let folder = project(host, &run.workspace_id)?;
    if access == Access::Read {
        return Ok(Base::None);
    }
    // Without git, or before a first commit, there is nothing to copy from.
    let Ok(git) = host.workspace.tools().git() else {
        return Ok(Base::Folder);
    };
    let location = match git::locate(&git, &folder).await {
        Ok(location) => location,
        Err(GitError::NotRepository) => return Ok(Base::Folder),
        Err(error) => return Err(git_failed(error)),
    };
    let scratch = run_folder(host, run)?;
    let again = scratch.exists();
    std::fs::create_dir_all(&scratch).map_err(io)?;
    let commit = match git_swarm::snapshot(&git, &location.top, &scratch).await {
        Ok(commit) => commit,
        Err(GitError::NoCommits) => return Ok(Base::Folder),
        Err(error) => return Err(git_failed(error)),
    };
    let branch = branch(run)?;
    // A branch left by a start that ended before it was written down.
    let left = if again {
        git_swarm::branch_tip(&git, &location.top, &branch)
            .await
            .ok()
    } else {
        None
    };
    git_swarm::branch_move(&git, &location.top, &branch, left.as_deref(), &commit)
        .await
        .map_err(git_failed)?;
    Ok(Base::Copies { branch, commit })
}

/// Makes the copy of one attempt and returns the folder its agent works in.
pub(super) async fn add(
    host: &HostState,
    run: &RunRef,
    attempt: &str,
    commit: &str,
) -> Result<PathBuf, &'static str> {
    const FAILED: &str = "Git could not make a copy of the project.";
    let Repository { git, location } = repository(host, run).await.map_err(|_| FAILED)?;
    let copy = copy_folder(host, run, attempt).map_err(|_| FAILED)?;
    if let Some(parent) = copy.parent() {
        std::fs::create_dir_all(parent).map_err(|_| FAILED)?;
        if available_space(parent).is_some_and(|bytes| bytes < FREE_SPACE) {
            return Err("There is not enough disk space for another copy of the project.");
        }
    }
    let _turn = COPIES.acquire().await.map_err(|_| FAILED)?;
    git_swarm::copy_add(&git, &location.top, &copy, commit)
        .await
        .map_err(|_| FAILED)?;
    std::fs::canonicalize(copy.join(&location.prefix)).map_err(|_| FAILED)
}

/// The changes a reviewer reads, as text.
pub(super) async fn diff(
    host: &HostState,
    run: &RunRef,
    from: &str,
    to: &str,
) -> Result<String, SwarmError> {
    let Repository { git, location } = repository(host, run).await?;
    let patch = git_swarm::patch(&git, &location.top, from, to)
        .await
        .map_err(git_failed)?;
    Ok(String::from_utf8_lossy(&patch).into_owned())
}

pub(super) async fn collect(
    host: &HostState,
    run: &RunRef,
    attempt: &str,
    base: &str,
    title: &str,
) -> Result<Collected, SwarmError> {
    let Repository { git, location } = repository(host, run).await?;
    let copy = copy_folder(host, run, attempt)?;
    // A process that just ended may hold its files a moment longer.
    let mut waits = [200, 1000, 3000].into_iter();
    let commit = loop {
        match (
            git_swarm::collect(&git, &copy, base, title).await,
            waits.next(),
        ) {
            (Ok(commit), _) => break commit,
            (Err(_), Some(wait)) => tokio::time::sleep(Duration::from_millis(wait)).await,
            (Err(error), None) => return Err(git_failed(error)),
        }
    };
    let files = match &commit {
        Some(commit) => git_swarm::changed_files(&git, &location.top, base, commit)
            .await
            .map_err(git_failed)?,
        None => 0,
    };
    Ok(Collected { commit, files })
}

pub(super) async fn merge(
    host: &HostState,
    run: &RunRef,
    job: MergeJob,
) -> Result<Merge, SwarmError> {
    let Repository { git, location } = repository(host, run).await?;
    let merged = git_swarm::merge(&git, &location.top, &job.tip, &job.commit, &job.title)
        .await
        .map_err(git_failed)?;
    let commit = match merged {
        Merged::Commit(commit) => commit,
        Merged::Conflict(paths) => return Ok(Merge::Conflict(paths)),
    };
    if let Some(command) = &job.check {
        let copy = copy_folder(host, run, CHECK_COPY)?;
        if copy.join(".git").exists() {
            git_swarm::copy_reset(&git, &copy, &commit)
                .await
                .map_err(git_failed)?;
        } else {
            git_swarm::copy_add(&git, &location.top, &copy, &commit)
                .await
                .map_err(git_failed)?;
        }
        let folder = copy.join(&location.prefix);
        match git_swarm::check(&folder, command, CHECK_TIMEOUT).await {
            Ok(None) => {}
            Ok(Some(output)) => return Ok(Merge::Rejected(output)),
            Err(GitError::Run(git::GitRunError::TimedOut)) => {
                return Ok(Merge::Rejected("The check did not finish.".into()));
            }
            Err(error) => return Err(git_failed(error)),
        }
    }
    let files = git_swarm::changed_files(&git, &location.top, &job.base, &commit)
        .await
        .map_err(git_failed)?;
    Ok(Merge::Ready { commit, files })
}

pub(super) async fn advance(
    host: &HostState,
    run: &RunRef,
    old: &str,
    new: &str,
) -> Result<(), SwarmError> {
    let Repository { git, location } = repository(host, run).await?;
    let branch = branch(run)?;
    if git_swarm::branch_in_use(&git, &location.top, &branch)
        .await
        .map_err(git_failed)?
    {
        return Err(refused(SwarmErrorCode::Conflict));
    }
    git_swarm::branch_move(&git, &location.top, &branch, Some(old), new)
        .await
        .map_err(git_failed)
}

pub(super) async fn tip(host: &HostState, run: &RunRef) -> Result<String, SwarmError> {
    let branch = branch(run)?;
    // The run ends when this fails, so a loaded computer gets more tries.
    let mut waits = [200, 1000, 3000].into_iter();
    loop {
        let tip = async {
            let Repository { git, location } = repository(host, run).await?;
            git_swarm::branch_tip(&git, &location.top, &branch)
                .await
                .map_err(git_failed)
        };
        match (tip.await, waits.next()) {
            (Err(_), Some(wait)) => tokio::time::sleep(Duration::from_millis(wait)).await,
            (result, _) => return result,
        }
    }
}

pub(super) async fn apply(
    host: &HostState,
    run: &RunRef,
    base: &str,
    tip: &str,
) -> Result<(), SwarmError> {
    let Repository { git, location } = repository(host, run).await?;
    let patch = git_swarm::patch(&git, &location.top, base, tip)
        .await
        .map_err(git_failed)?;
    if patch.is_empty() {
        return Ok(());
    }
    git::apply(&git, &location.top, &patch, ApplyTarget::WorkTree, false)
        .await
        .map_err(|error| {
            refused(match error {
                GitError::DoesNotApply => SwarmErrorCode::ApplyConflict,
                _ => SwarmErrorCode::GitFailed,
            })
        })
}

/// Removes one copy. The folder a chat worked in stays, empty: its history
/// names that folder and is read only while it exists.
pub(super) async fn release(host: &HostState, run: &RunRef, attempt: &str) {
    let Ok(copy) = copy_folder(host, run, attempt) else {
        return;
    };
    if !copy.join(".git").exists() {
        return;
    }
    let Ok(Repository { git, location }) = repository(host, run).await else {
        return;
    };
    remove(&git, &location.top, &copy).await;
    let _ = std::fs::create_dir_all(copy.join(&location.prefix));
}

async fn remove(git: &GitRunner, top: &Path, copy: &Path) {
    // A process that just ended may hold its files a moment longer.
    for wait in [200, 1000, 3000] {
        if git::worktree_remove(git, top, copy, true).await.is_ok() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(wait)).await;
    }
    remove_folder(copy.to_path_buf()).await;
    let _ = git_swarm::copies_prune(git, top).await;
}

async fn remove_folder(folder: PathBuf) {
    let _ = tokio::task::spawn_blocking(move || std::fs::remove_dir_all(folder)).await;
}

pub(super) async fn forget(host: &HostState, run: &RunRef, discard: Option<&str>) {
    let Ok(folder) = run_folder(host, run) else {
        return;
    };
    // The project may be gone; its copies go anyway.
    let repository = repository(host, run).await.ok();
    if let Some(Repository { git, location }) = &repository {
        let copies = std::fs::read_dir(&folder)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|copy| copy.join(".git").exists());
        for copy in copies.collect::<Vec<_>>() {
            remove(git, &location.top, &copy).await;
        }
    }
    remove_folder(folder).await;
    if let Some(Repository { git, location }) = &repository {
        let _ = git_swarm::copies_prune(git, &location.top).await;
        if let (Some(tip), Ok(branch)) = (discard, branch(run))
            && matches!(
                git_swarm::branch_in_use(git, &location.top, &branch).await,
                Ok(false)
            )
        {
            let _ = git_swarm::branch_delete(git, &location.top, &branch, tip).await;
        }
    }
}
