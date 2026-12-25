//! Check commands a project's own manifests name. They are only suggested:
//! the person sees the command and sends it.

use std::path::Path;

const MANIFEST_BYTES: u64 = 512 * 1024;

fn text(folder: &Path, name: &str) -> Option<String> {
    let path = folder.join(name);
    let size = std::fs::metadata(&path).ok()?.len();
    (size <= MANIFEST_BYTES).then(|| std::fs::read_to_string(path).ok())?
}

pub(super) fn found(folder: &Path) -> Vec<String> {
    let has = |name: &str| folder.join(name).is_file();
    let mut commands = Vec::new();
    if let Some(manifest) = text(folder, "package.json")
        && let Ok(manifest) = serde_json::from_str::<serde_json::Value>(&manifest)
    {
        let manager = if has("pnpm-lock.yaml") {
            "pnpm"
        } else if has("yarn.lock") {
            "yarn"
        } else if has("bun.lock") || has("bun.lockb") {
            "bun"
        } else {
            "npm"
        };
        for script in ["test", "check", "typecheck", "lint"] {
            let line = manifest["scripts"][script].as_str().unwrap_or_default();
            // What `npm init` writes: it always fails.
            if !line.is_empty() && !line.contains("no test specified") {
                commands.push(format!("{manager} run {script}"));
            }
        }
    }
    if has("Cargo.toml") {
        commands.push("cargo test".into());
    }
    if has("pytest.ini") || text(folder, "pyproject.toml").is_some_and(|it| it.contains("pytest")) {
        commands.push("python -m pytest".into());
    }
    if has("go.mod") {
        commands.push("go test ./...".into());
    }
    let dotnet = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .any(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|kind| kind == "sln" || kind == "slnx" || kind == "csproj")
        });
    if dotnet {
        commands.push("dotnet test".into());
    }
    if text(folder, "Makefile").is_some_and(|it| it.lines().any(|line| line.starts_with("test:"))) {
        commands.push("make test".into());
    }
    commands
}
