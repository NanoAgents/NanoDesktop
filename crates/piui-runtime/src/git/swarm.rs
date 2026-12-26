//! Git behind an agent swarm: a snapshot of the project, one detached copy
//! per agent, and one branch that collects the results. Nothing here touches
//! the person's index, branch or working tree except [`super::apply`].

use super::runner::{GitAccess, GitOutput, GitRequest, GitRunner, plain_path, run_command};
use super::{
    DIFF_OUTPUT_LIMIT, GitError, SMALL_OUTPUT, WORKTREE_ADD_TIMEOUT, WORKTREE_RECORDS,
    WRITE_TIMEOUT, args, head_commit, plain_branch_name, read, registered_worktrees, succeeded,
    write,
};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Runs one heavy command at a time for all agents: `node <file> "<command>"`.
pub const TURN_SOURCE: &str = include_str!("../../bridge/swarm-turn.mjs");

const ZERO: &str = "0000000000000000000000000000000000000000";
/// A binary patch of everything the swarm changed.
const PATCH_LIMIT: usize = 16 * DIFF_OUTPUT_LIMIT;

fn commit_id(output: GitOutput) -> Result<String, GitError> {
    let text = String::from_utf8(succeeded(output)?.stdout).map_err(|_| GitError::Malformed)?;
    let id = text.lines().next().unwrap_or_default().trim();
    if id.len() >= 40 && id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(id.to_owned())
    } else {
        Err(GitError::Malformed)
    }
}

/// The person's own identity when git knows one; commits need some.
async fn identity(runner: &GitRunner, top: &Path) -> Result<Vec<OsString>, GitError> {
    let known = read(
        runner,
        top,
        args(["config", "--get", "user.email"]),
        SMALL_OUTPUT,
    )
    .await?;
    if known.success() && !known.stdout.trim_ascii().is_empty() {
        return Ok(Vec::new());
    }
    Ok(args([
        "-c",
        "user.name=Nano Desktop",
        "-c",
        "user.email=swarm@localhost",
    ]))
}

async fn commit_tree(
    runner: &GitRunner,
    top: &Path,
    tree: &str,
    parent: &str,
    title: &str,
) -> Result<String, GitError> {
    let mut arguments = identity(runner, top).await?;
    arguments.extend(args(["commit-tree", tree, "-p", parent, "-F", "-"]));
    commit_id(write(runner, top, arguments, title.as_bytes(), WRITE_TIMEOUT).await?)
}

/// A commit of the work tree as it is now, uncommitted and untracked files
/// included; ignored ones are not. The person's index is only read.
///
/// # Errors
///
/// [`GitError::NoCommits`] before the first commit; a run or git failure.
pub async fn snapshot(runner: &GitRunner, top: &Path, scratch: &Path) -> Result<String, GitError> {
    let head = head_commit(runner, top).await?;
    let tree = tree_now(runner, top, &scratch.join("index")).await?;
    if tree == tree_of(runner, top, &head).await? {
        return Ok(head);
    }
    commit_tree(runner, top, &tree, &head, "Project before the swarm").await
}

/// Where the work of this folder began, for a change nobody took a snapshot
/// before: the fork from the default branch, or on that branch itself the last
/// commit, or the pushed one when everything is committed.
///
/// # Errors
///
/// [`GitError::NoCommits`] before the first commit; a run or git failure.
pub async fn work_base(runner: &GitRunner, top: &Path) -> Result<String, GitError> {
    let head = head_commit(runner, top).await?;
    let fork = async |other: &str| {
        let output = read(
            runner,
            top,
            args(["merge-base", "HEAD", other]),
            SMALL_OUTPUT,
        )
        .await
        .ok()?;
        commit_id(output).ok()
    };
    for branch in [
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
        "refs/remotes/origin/master",
        "refs/heads/main",
        "refs/heads/master",
    ] {
        let Some(base) = fork(branch).await else {
            continue;
        };
        let clean = succeeded(
            read(
                runner,
                top,
                args(["status", "--porcelain", "--untracked-files=normal"]),
                DIFF_OUTPUT_LIMIT,
            )
            .await?,
        )?
        .stdout
        .is_empty();
        let current = read(
            runner,
            top,
            args(["symbolic-ref", "--short", "-q", "HEAD"]),
            SMALL_OUTPUT,
        )
        .await?;
        let on_default = matches!(current.stdout.trim_ascii(), b"main" | b"master");
        return Ok(if on_default && !clean { head } else { base });
    }
    Ok(head)
}

/// The index file of a work tree.
async fn index_of(runner: &GitRunner, top: &Path) -> Result<PathBuf, GitError> {
    let output = succeeded(
        read(
            runner,
            top,
            args(["rev-parse", "--git-path", "index"]),
            SMALL_OUTPUT,
        )
        .await?,
    )?;
    let index = String::from_utf8(output.stdout).map_err(|_| GitError::Malformed)?;
    Ok(top.join(index.trim_end_matches(['\r', '\n'])))
}

/// Writes the work tree as it is now as one tree, through its own index at
/// `copy`: a lock another git left on the real one does not matter.
async fn tree_now(runner: &GitRunner, top: &Path, copy: &Path) -> Result<String, GitError> {
    let index = index_of(runner, top).await?;
    // A repository without an index yet starts from an empty one.
    let _ = std::fs::remove_file(copy);
    let _ = std::fs::remove_file(copy.with_extension("lock"));
    let _ = std::fs::copy(&index, copy);
    // By this time git finds files changed in the second the index was written.
    if let Ok(time) = std::fs::metadata(&index).and_then(|index| index.modified())
        && let Ok(file) = std::fs::File::options().write(true).open(copy)
    {
        let _ = file.set_modified(time);
    }
    let with_index = async |arguments: Vec<OsString>| {
        let request = GitRequest {
            cwd: top,
            args: arguments,
            stdin: &[],
            stdout_limit: SMALL_OUTPUT,
            timeout: WORKTREE_ADD_TIMEOUT,
            access: GitAccess::Write,
        };
        runner.run_with_index(request, copy).await
    };
    let result = async {
        succeeded(with_index(args(["add", "-A", "--", "."])).await?)?;
        commit_id(with_index(args(["write-tree"])).await?)
    }
    .await;
    let _ = std::fs::remove_file(copy);
    result
}

async fn tree_of(runner: &GitRunner, top: &Path, commit: &str) -> Result<String, GitError> {
    let spec = format!("{commit}^{{tree}}");
    commit_id(
        read(
            runner,
            top,
            args(["rev-parse", "--verify", &spec]),
            SMALL_OUTPUT,
        )
        .await?,
    )
}

/// `git worktree add --detach`; the folder must not exist.
///
/// # Errors
///
/// A run or git failure.
pub async fn copy_add(
    runner: &GitRunner,
    top: &Path,
    path: &Path,
    commit: &str,
) -> Result<(), GitError> {
    {
        let _records = WORKTREE_RECORDS.lock().await;
        let mut arguments = args(["worktree", "add", "--detach", "--no-checkout", "--"]);
        arguments.push(plain_path(path).into_os_string());
        arguments.push(commit.into());
        succeeded(write(runner, top, arguments, &[], WORKTREE_ADD_TIMEOUT).await?)?;
    }
    // The files take the time, and several copies may be filled at once.
    let fill = args(["reset", "--hard", "--quiet", commit]);
    succeeded(write(runner, path, fill, &[], WORKTREE_ADD_TIMEOUT).await?).map(|_| ())
}

/// Forgets copies whose folders are gone.
///
/// # Errors
///
/// A run or git failure.
pub async fn copies_prune(runner: &GitRunner, top: &Path) -> Result<(), GitError> {
    let _records = WORKTREE_RECORDS.lock().await;
    succeeded(write(runner, top, args(["worktree", "prune"]), &[], WRITE_TIMEOUT).await?)
        .map(|_| ())
}

/// Commits everything a copy holds on top of `base`, whatever the agent did
/// to its own branch or index. `None`: nothing differs.
///
/// # Errors
///
/// A run or git failure.
pub async fn collect(
    runner: &GitRunner,
    copy: &Path,
    base: &str,
    title: &str,
) -> Result<Option<String>, GitError> {
    let own = index_of(runner, copy).await?.with_file_name("index-nano");
    let tree = tree_now(runner, copy, &own).await?;
    if tree == tree_of(runner, copy, base).await? {
        return Ok(None);
    }
    commit_tree(runner, copy, &tree, base, title)
        .await
        .map(Some)
}

/// How many files differ between two commits.
///
/// # Errors
///
/// A run or git failure.
pub async fn changed_files(
    runner: &GitRunner,
    top: &Path,
    from: &str,
    to: &str,
) -> Result<u32, GitError> {
    let arguments = args([
        "diff-tree",
        "-r",
        "-z",
        "--name-only",
        "--no-renames",
        from,
        to,
    ]);
    let output = succeeded(read(runner, top, arguments, DIFF_OUTPUT_LIMIT).await?)?;
    let files = output.stdout.iter().filter(|byte| **byte == 0).count();
    Ok(u32::try_from(files).unwrap_or(u32::MAX))
}

/// The commits `from..to` as one patch text, for reading or [`super::apply`].
///
/// # Errors
///
/// A run or git failure, or a patch over the bound.
pub async fn patch(
    runner: &GitRunner,
    top: &Path,
    from: &str,
    to: &str,
) -> Result<Vec<u8>, GitError> {
    diff(runner, top, &["--binary", "--full-index"], from, to).await
}

/// The same for reading only: a binary file is named without its bytes.
///
/// # Errors
///
/// A run or git failure, or a patch over the bound.
pub async fn readable_patch(
    runner: &GitRunner,
    top: &Path,
    from: &str,
    to: &str,
) -> Result<Vec<u8>, GitError> {
    diff(runner, top, &[], from, to).await
}

async fn diff(
    runner: &GitRunner,
    top: &Path,
    form: &[&str],
    from: &str,
    to: &str,
) -> Result<Vec<u8>, GitError> {
    let mut arguments = args([
        "diff-tree",
        "-p",
        "-r",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
    ]);
    arguments.extend(form.iter().map(std::ffi::OsString::from));
    arguments.extend(args([from, to]));
    let request = GitRequest {
        cwd: top,
        args: arguments,
        stdin: &[],
        stdout_limit: PATCH_LIMIT,
        timeout: WRITE_TIMEOUT,
        access: GitAccess::Read,
    };
    Ok(succeeded(runner.run(request).await?)?.stdout)
}

/// Whether this git can merge without a work tree (2.38 and newer).
pub async fn can_merge(runner: &GitRunner, top: &Path) -> bool {
    let Ok(output) = read(runner, top, args(["version"]), SMALL_OUTPUT).await else {
        return false;
    };
    let text = String::from_utf8_lossy(&output.stdout);
    new_enough(&text)
}

/// `git version 2.47.1.windows.1`; an unfamiliar answer is not held against it.
fn new_enough(version: &str) -> bool {
    let mut parts = version
        .split_whitespace()
        .nth(2)
        .unwrap_or_default()
        .split('.')
        .map(str::parse::<u32>);
    match (parts.next(), parts.next()) {
        (Some(Ok(major)), Some(Ok(minor))) => (major, minor) >= (2, 38),
        _ => true,
    }
}

/// Whether some work tree, the person's own included, stands on `branch`:
/// moving it there would show the move as edits of theirs.
///
/// # Errors
///
/// A run or git failure.
pub async fn branch_in_use(runner: &GitRunner, top: &Path, branch: &str) -> Result<bool, GitError> {
    let trees = registered_worktrees(runner, top).await?;
    Ok(trees
        .iter()
        .any(|tree| tree.branch.as_deref() == Some(branch)))
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Merged {
    Commit(String),
    Conflict(Vec<String>),
}

/// Merges `commit` onto `tip` in the object store only, as one new commit.
///
/// # Errors
///
/// A run or git failure; git older than 2.38 cannot do it.
pub async fn merge(
    runner: &GitRunner,
    top: &Path,
    tip: &str,
    commit: &str,
    title: &str,
) -> Result<Merged, GitError> {
    let arguments = args([
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "-z",
        tip,
        commit,
    ]);
    let output = write(runner, top, arguments, &[], WORKTREE_ADD_TIMEOUT).await?;
    let mut parts = output
        .stdout
        .split(|byte| *byte == 0)
        .filter(|part| !part.is_empty());
    let tree = parts
        .next()
        .map(|part| String::from_utf8_lossy(part).into_owned())
        .unwrap_or_default();
    match output.code {
        Some(0) if tree.len() >= 40 => {}
        Some(1) if tree.len() >= 40 => {
            let paths = parts
                .map(|part| String::from_utf8_lossy(part).into_owned())
                .collect();
            return Ok(Merged::Conflict(paths));
        }
        _ => return Err(GitError::Failed),
    }
    if tree == tree_of(runner, top, tip).await? {
        return Ok(Merged::Commit(tip.to_owned()));
    }
    commit_tree(runner, top, &tree, tip, title)
        .await
        .map(Merged::Commit)
}

/// Puts a kept copy on `commit`, leaving ignored files such as installed
/// dependencies in place.
///
/// # Errors
///
/// A run or git failure.
pub async fn copy_reset(runner: &GitRunner, copy: &Path, commit: &str) -> Result<(), GitError> {
    let reset = args(["reset", "--hard", "--quiet", commit]);
    succeeded(write(runner, copy, reset, &[], WORKTREE_ADD_TIMEOUT).await?)?;
    succeeded(
        write(
            runner,
            copy,
            args(["clean", "-fdq"]),
            &[],
            WORKTREE_ADD_TIMEOUT,
        )
        .await?,
    )
    .map(|_| ())
}

/// Moves `branch` from `old` to `new`; `None` creates it and fails when it
/// exists. Git compares and swaps under its own lock.
///
/// # Errors
///
/// The branch is elsewhere, or a run failure.
pub async fn branch_move(
    runner: &GitRunner,
    top: &Path,
    branch: &str,
    old: Option<&str>,
    new: &str,
) -> Result<(), GitError> {
    if !plain_branch_name(branch) {
        return Err(GitError::Failed);
    }
    let reference = format!("refs/heads/{branch}");
    let arguments = args(["update-ref", &reference, new, old.unwrap_or(ZERO)]);
    succeeded(write(runner, top, arguments, &[], WRITE_TIMEOUT).await?).map(|_| ())
}

/// # Errors
///
/// The branch does not exist, or a run failure.
pub async fn branch_tip(runner: &GitRunner, top: &Path, branch: &str) -> Result<String, GitError> {
    let reference = format!("refs/heads/{branch}");
    commit_id(
        read(
            runner,
            top,
            args(["rev-parse", "--verify", &reference]),
            SMALL_OUTPUT,
        )
        .await?,
    )
}

/// Deletes `branch` only while it is still at `tip`.
///
/// # Errors
///
/// The branch is elsewhere, or a run failure.
pub async fn branch_delete(
    runner: &GitRunner,
    top: &Path,
    branch: &str,
    tip: &str,
) -> Result<(), GitError> {
    if !plain_branch_name(branch) {
        return Err(GitError::Failed);
    }
    let reference = format!("refs/heads/{branch}");
    succeeded(
        write(
            runner,
            top,
            args(["update-ref", "-d", &reference, tip]),
            &[],
            WRITE_TIMEOUT,
        )
        .await?,
    )
    .map(|_| ())
}

/// Runs the person's own check command in a copy. `Ok(None)`: it passed;
/// `Ok(Some(tail))`: it failed, with the end of its output.
///
/// # Errors
///
/// The command could not be started or observed.
pub async fn check(
    copy: &Path,
    command: &str,
    timeout: Duration,
) -> Result<Option<String>, GitError> {
    const TAIL: usize = 6000;
    let line = format!("{command} 2>&1");
    #[cfg(windows)]
    let shell = {
        use std::os::windows::process::CommandExt as _;
        let system = std::env::var_os("SystemRoot").ok_or(GitError::Failed)?;
        let cmd = PathBuf::from(system).join("System32").join("cmd.exe");
        let mut shell = std::process::Command::new(cmd);
        // cmd reads quotes its own way: the line goes in as it was typed.
        shell.raw_arg(format!("/D /S /C \"{line}\""));
        shell
    };
    #[cfg(not(windows))]
    let shell = {
        let mut shell = std::process::Command::new("/bin/sh");
        shell.args(["-c", &line]);
        shell
    };
    let request = GitRequest {
        cwd: copy,
        args: Vec::new(),
        stdin: &[],
        stdout_limit: PATCH_LIMIT,
        timeout,
        access: GitAccess::Write,
    };
    let output = run_command(
        shell,
        request,
        &crate::search_path::host_environment(),
        true,
    )
    .await?;
    if output.success() {
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut start = text.len().saturating_sub(TAIL);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    Ok(Some(text[start..].trim().to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::{ApplyTarget, apply, worktree_remove};

    async fn git(runner: &GitRunner, top: &Path, arguments: &[&str]) {
        let output = write(
            runner,
            top,
            arguments.iter().map(|part| OsString::from(*part)).collect(),
            &[],
            WRITE_TIMEOUT,
        )
        .await
        .unwrap();
        assert!(output.success(), "{arguments:?}: {}", output.stderr);
    }

    async fn project() -> (tempfile::TempDir, GitRunner, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let hooks = root.path().join("hooks");
        let top = root.path().join("project");
        std::fs::create_dir_all(&hooks).unwrap();
        std::fs::create_dir_all(&top).unwrap();
        let runner = GitRunner::resolve(hooks).unwrap();
        git(&runner, &top, &["init", "-q", "-b", "main"]).await;
        std::fs::write(top.join(".gitignore"), "ignored\n").unwrap();
        std::fs::write(top.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        git(&runner, &top, &["add", "-A"]).await;
        git(
            &runner,
            &top,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-qm",
                "first",
            ],
        )
        .await;
        (root, runner, top)
    }

    #[tokio::test]
    async fn finished_work_begins_at_the_fork_or_the_last_commit() {
        let (_root, runner, top) = project().await;
        let main = head_commit(&runner, &top).await.unwrap();
        std::fs::write(top.join("a.txt"), "changed\n").unwrap();
        assert_eq!(work_base(&runner, &top).await.unwrap(), main);
        git(&runner, &top, &["checkout", "-q", "-b", "feature"]).await;
        git(
            &runner,
            &top,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-qam",
                "work",
            ],
        )
        .await;
        std::fs::write(top.join("a.txt"), "more\n").unwrap();
        assert_eq!(work_base(&runner, &top).await.unwrap(), main);
    }

    #[tokio::test]
    async fn copies_start_from_uncommitted_work_and_come_back_as_one_branch() {
        let (root, runner, top) = project().await;
        let clean = snapshot(&runner, &top, root.path()).await.unwrap();
        assert_eq!(clean, head_commit(&runner, &top).await.unwrap());

        std::fs::write(top.join("draft.txt"), "draft\n").unwrap();
        std::fs::write(top.join("ignored"), "secret\n").unwrap();
        let base = snapshot(&runner, &top, root.path()).await.unwrap();
        assert_ne!(base, clean);
        branch_move(&runner, &top, "nano/swarm-1", None, &base)
            .await
            .unwrap();
        assert!(
            branch_move(&runner, &top, "nano/swarm-1", None, &base)
                .await
                .is_err()
        );

        let (first, second, third) = (
            root.path().join("1"),
            root.path().join("2"),
            root.path().join("3"),
        );
        for copy in [&first, &second, &third] {
            copy_add(&runner, &top, copy, &base).await.unwrap();
            assert!(copy.join("draft.txt").is_file() && !copy.join("ignored").exists());
        }
        std::fs::write(first.join("a.txt"), "ONE\ntwo\nthree\n").unwrap();
        std::fs::write(first.join("new.txt"), "new\n").unwrap();
        std::fs::write(second.join("a.txt"), "ONE!\ntwo\nthree\n").unwrap();
        // This agent committed by itself; its work still counts.
        std::fs::remove_file(third.join("draft.txt")).unwrap();
        git(
            &runner,
            &third,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-qam",
                "mine",
            ],
        )
        .await;

        let one = collect(&runner, &first, &base, "First")
            .await
            .unwrap()
            .unwrap();
        let two = collect(&runner, &second, &base, "Second")
            .await
            .unwrap()
            .unwrap();
        let three = collect(&runner, &third, &base, "Third")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(changed_files(&runner, &top, &base, &one).await.unwrap(), 2);

        let Merged::Commit(tip) = merge(&runner, &top, &base, &one, "First").await.unwrap() else {
            panic!()
        };
        assert_eq!(
            merge(&runner, &top, &tip, &two, "Second").await.unwrap(),
            Merged::Conflict(vec!["a.txt".into()])
        );
        assert_eq!(
            merge(&runner, &top, &tip, &one, "Again").await.unwrap(),
            Merged::Commit(tip.clone())
        );
        let Merged::Commit(end) = merge(&runner, &top, &tip, &three, "Third").await.unwrap() else {
            panic!()
        };
        branch_move(&runner, &top, "nano/swarm-1", Some(&base), &end)
            .await
            .unwrap();
        assert!(
            branch_move(&runner, &top, "nano/swarm-1", Some(&base), &tip)
                .await
                .is_err()
        );
        assert_eq!(
            branch_tip(&runner, &top, "nano/swarm-1").await.unwrap(),
            end
        );

        // The person's folder is untouched until the result is applied.
        assert!(top.join("draft.txt").is_file() && !top.join("new.txt").exists());
        let text = patch(&runner, &top, &base, &end).await.unwrap();
        apply(&runner, &top, &text, ApplyTarget::WorkTree, false)
            .await
            .unwrap();
        assert!(!top.join("draft.txt").exists() && top.join("new.txt").is_file());
        let shown = std::fs::read_to_string(top.join("a.txt")).unwrap();
        assert_eq!(shown.replace('\r', ""), "ONE\ntwo\nthree\n");
        assert!(
            apply(&runner, &top, &text, ApplyTarget::WorkTree, false)
                .await
                .is_err()
        );

        worktree_remove(&runner, &top, &first, true).await.unwrap();
        std::fs::remove_dir_all(&second).unwrap();
        copies_prune(&runner, &top).await.unwrap();
        branch_delete(&runner, &top, "nano/swarm-1", &end)
            .await
            .unwrap();
        assert!(branch_tip(&runner, &top, "nano/swarm-1").await.is_err());
    }

    #[tokio::test]
    async fn an_unchanged_copy_collects_nothing_and_a_check_reports_its_output() {
        let (root, runner, top) = project().await;
        let base = snapshot(&runner, &top, root.path()).await.unwrap();
        let copy = root.path().join("copy");
        copy_add(&runner, &top, &copy, &base).await.unwrap();
        assert_eq!(
            collect(&runner, &copy, &base, "Nothing").await.unwrap(),
            None
        );
        std::fs::write(copy.join("ignored"), "kept").unwrap();
        std::fs::write(copy.join("junk"), "junk").unwrap();
        copy_reset(&runner, &copy, &base).await.unwrap();
        assert!(copy.join("ignored").is_file() && !copy.join("junk").exists());

        let limit = Duration::from_secs(60);
        assert_eq!(check(&copy, "git --version", limit).await.unwrap(), None);
        let failed = check(&copy, "echo broken && exit 3", limit).await.unwrap();
        assert_eq!(failed.as_deref(), Some("broken"));
        // Quotes reach the program as the person typed them.
        let quoted = r#"git -c "alias.fail=!exit 7" fail"#;
        assert!(check(&copy, quoted, limit).await.unwrap().is_some());
        let quoted = r#"git -c "alias.fine=!exit 0" fine"#;
        assert_eq!(check(&copy, quoted, limit).await.unwrap(), None);
    }

    #[tokio::test]
    async fn many_copies_come_and_go_at_once() {
        let (root, runner, top) = project().await;
        let base = snapshot(&runner, &top, root.path()).await.unwrap();
        let mut copies = tokio::task::JoinSet::new();
        for index in 0..24 {
            let (runner, top, base) = (runner.clone(), top.clone(), base.clone());
            let copy = root.path().join(format!("copy-{index}"));
            copies.spawn(async move {
                copy_add(&runner, &top, &copy, &base).await?;
                assert!(copy.join("a.txt").is_file());
                registered_worktrees(&runner, &top).await?;
                worktree_remove(&runner, &top, &copy, true).await
            });
        }
        while let Some(done) = copies.join_next().await {
            done.unwrap().unwrap();
        }
    }

    #[tokio::test]
    async fn a_lock_an_agent_left_does_not_lose_its_work() {
        let (root, runner, top) = project().await;
        let base = snapshot(&runner, &top, root.path()).await.unwrap();
        let copy = root.path().join("copy");
        copy_add(&runner, &top, &copy, &base).await.unwrap();
        std::fs::write(copy.join("new.txt"), "new\n").unwrap();
        let index = index_of(&runner, &copy).await.unwrap();
        std::fs::write(index.with_extension("lock"), "").unwrap();
        let commit = collect(&runner, &copy, &base, "Work").await.unwrap();
        let files = changed_files(&runner, &top, &base, &commit.unwrap()).await;
        assert_eq!(files.unwrap(), 1);
    }

    #[tokio::test]
    async fn a_branch_someone_stands_on_and_an_old_git_are_noticed() {
        let (root, runner, top) = project().await;
        let base = snapshot(&runner, &top, root.path()).await.unwrap();
        branch_move(&runner, &top, "nano/swarm-1", None, &base)
            .await
            .unwrap();
        assert!(!branch_in_use(&runner, &top, "nano/swarm-1").await.unwrap());
        git(&runner, &top, &["checkout", "-q", "nano/swarm-1"]).await;
        assert!(branch_in_use(&runner, &top, "nano/swarm-1").await.unwrap());

        assert!(can_merge(&runner, &top).await);
        assert!(!new_enough("git version 2.34.1"));
        assert!(new_enough("git version 2.38.0.windows.1"));
        assert!(new_enough("git version 3.0"));
        assert!(new_enough("something else"));
    }
}
