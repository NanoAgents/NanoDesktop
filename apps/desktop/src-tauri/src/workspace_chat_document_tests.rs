//! Host tests for chat documents v1 (ADR-116).

use super::*;

const SESSION: &str = "00000000-0000-4000-8000-000000000001";

fn docx(body: &[u8]) -> Vec<u8> {
    [ZIP_MAGIC, body].concat()
}

/// A registered file of a chat whose working folder is `root/project`.
fn setup(name: &str, bytes: &[u8]) -> (tempfile::TempDir, PathBuf, Entry, FileScope) {
    let root = tempfile::tempdir().expect("temp dir");
    let project = root.path().join("project");
    fs::create_dir_all(&project).expect("project");
    let path = project.join(name);
    fs::write(&path, bytes).expect("writes");
    let registry = ChatFileRegistry::open(root.path()).expect("registry");
    let scope = registry.scope(SESSION, Some(&project), &[]);
    assert!(registry.register_path(
        SESSION,
        "block",
        &path,
        ChatFileOrigin::Returned,
        None,
        &scope
    ));
    let entry = registry.entries(SESSION).remove(0);
    (root, path, entry, scope)
}

#[test]
fn writes_when_the_revision_matches_and_leaves_no_temporary_file() {
    let before = docx(b"one");
    let (_root, path, entry, scope) = setup("a.docx", &before);
    let after = docx(b"two");
    let revision = replace(&entry, &scope, &revision_of(&before), &after).expect("writes");
    assert_eq!(revision, revision_of(&after));
    assert_eq!(fs::read(&path).expect("reads"), after);
    assert_eq!(
        fs::read_dir(path.parent().expect("parent"))
            .expect("lists")
            .count(),
        1
    );
}

#[test]
fn keeps_a_file_that_changed_since_it_was_opened() {
    let before = docx(b"one");
    let (_root, path, entry, scope) = setup("a.docx", &before);
    fs::write(&path, docx(b"edited in Word")).expect("writes");
    assert_eq!(
        replace(&entry, &scope, &revision_of(&before), &docx(b"two")),
        Err(DocumentError::Changed)
    );
    assert_eq!(fs::read(&path).expect("reads"), docx(b"edited in Word"));
    assert_eq!(
        fs::read_dir(path.parent().expect("parent"))
            .expect("lists")
            .count(),
        1
    );
}

#[test]
fn refuses_other_types_encrypted_files_and_non_package_data() {
    let (_root, _, entry, scope) = setup("a.txt", &docx(b"one"));
    assert_eq!(
        load(&entry, &scope, &["docx", "xlsx"]).err(),
        Some(DocumentError::Unsupported)
    );
    let ole = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1";
    let (_root, _, entry, scope) = setup("a.docx", ole);
    assert_eq!(
        load(&entry, &scope, &["docx"]).err(),
        Some(DocumentError::Unsupported)
    );
    let (_root, _, entry, scope) = setup("b.docx", &docx(b"one"));
    assert_eq!(
        replace(&entry, &scope, &revision_of(&docx(b"one")), b"plain"),
        Err(DocumentError::Unsupported)
    );
}

#[test]
fn refuses_a_file_outside_the_scope() {
    let (root, _, entry, _) = setup("a.docx", &docx(b"one"));
    let other = root.path().join("other");
    fs::create_dir_all(&other).expect("other");
    let scope = ChatFileRegistry::open(root.path())
        .expect("registry")
        .scope(SESSION, Some(&other), &[]);
    assert_eq!(
        load(&entry, &scope, &["docx"]).err(),
        Some(DocumentError::File(ChatFilesError::Unavailable))
    );
}

#[cfg(unix)]
#[test]
fn creates_the_temporary_file_no_wider_than_the_original() {
    use std::os::unix::fs::PermissionsExt as _;
    let root = tempfile::tempdir().expect("temp dir");
    let path = root.path().join("a.part");
    drop(create_temporary(&path, &fs::Permissions::from_mode(0o100_600)).expect("creates"));
    let mode = fs::metadata(&path).expect("metadata").permissions().mode();
    assert_eq!(mode & 0o077, 0);
}

#[cfg(windows)]
#[test]
fn keeps_the_access_list_of_the_original() {
    fn icacls(path: &Path, arguments: &[&str]) -> String {
        let output = std::process::Command::new("icacls")
            .arg(path)
            .args(arguments)
            .output()
            .expect("runs icacls");
        assert!(output.status.success());
        String::from_utf8_lossy(&output.stdout).into_owned()
    }
    let before = docx(b"one");
    let (_root, path, entry, scope) = setup("a.docx", &before);
    // Only the owner, nothing inherited from the folder.
    icacls(&path, &["/inheritance:r", "/grant:r", "*S-1-3-4:(F)"]);
    let access = icacls(&path, &[]);
    replace(&entry, &scope, &revision_of(&before), &docx(b"two")).expect("writes");
    assert_eq!(icacls(&path, &[]), access);
}

#[cfg(windows)]
#[test]
fn keeps_the_original_when_it_cannot_be_replaced() {
    use std::os::windows::fs::OpenOptionsExt as _;
    let before = docx(b"one");
    let (_root, path, entry, scope) = setup("a.docx", &before);
    // Shared for reading only, so it can be neither renamed nor deleted.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&path)
        .expect("opens");
    assert_eq!(
        replace(&entry, &scope, &revision_of(&before), &docx(b"two")),
        Err(DocumentError::File(ChatFilesError::Failed))
    );
    drop(held);
    assert_eq!(fs::read(&path).expect("reads"), before);
    assert_eq!(
        fs::read_dir(path.parent().expect("parent"))
            .expect("lists")
            .count(),
        1
    );
}
