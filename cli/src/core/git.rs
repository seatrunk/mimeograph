use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::process::Command;

use super::error::{CoreError, Outcome};

pub const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const DEFAULT_BASES: [&str; 5] = [
    "origin/HEAD",
    "origin/main",
    "origin/master",
    "main",
    "master",
];

const BASE_HINT: &str = "Fetch the full history (actions/checkout needs fetch-depth: 0) or set ADOPTION_BASE to the branch your changes will merge into.";

struct CommandOutput {
    status: i32,
    stdout: String,
    stderr: String,
}

fn run_git(cwd: &Path, args: &[&str]) -> Result<CommandOutput, CoreError> {
    let command = args.join(" ");
    let output = match Command::new("git").args(args).current_dir(cwd).output() {
        Ok(output) => output,
        Err(_) => return Err(CoreError::new(format!("could not run git {command}"))),
    };
    Ok(CommandOutput {
        status: output.status.code().unwrap_or(1),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

fn git_ok(cwd: &Path, args: &[&str]) -> Result<String, CoreError> {
    let result = run_git(cwd, args)?;
    if result.status != 0 {
        let command = args.join(" ");
        let stderr = result.stderr.trim();
        return Err(CoreError::new(format!("git {command} failed: {stderr}")));
    }
    Ok(result.stdout)
}

fn resolve_commit(cwd: &Path, reference: &str) -> Result<Option<String>, CoreError> {
    let spec = format!("{reference}^{{commit}}");
    let result = run_git(cwd, &["rev-parse", "--verify", "-q", &spec])?;
    if result.status == 0 {
        Ok(Some(result.stdout.trim().to_owned()))
    } else {
        Ok(None)
    }
}

fn names(output: &str) -> Vec<String> {
    output
        .split(char::from(0u8))
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect()
}

#[must_use]
pub fn unique_paths(paths: &[String]) -> Vec<String> {
    let mut seen: HashSet<&str> = HashSet::new();
    let mut unique = Vec::new();
    for path in paths {
        if seen.insert(path.as_str()) {
            unique.push(path.clone());
        }
    }
    unique
}

fn top_level_inner(cwd: &Path) -> Result<String, CoreError> {
    Ok(git_ok(cwd, &["rev-parse", "--show-toplevel"])?
        .trim()
        .to_owned())
}

#[must_use]
pub fn top_level(cwd: &Path) -> Outcome<String> {
    match top_level_inner(cwd) {
        Ok(value) => Outcome::Value(value),
        Err(error) => Outcome::Failure(error),
    }
}

fn try_top_level_inner(cwd: &Path) -> Result<Option<String>, CoreError> {
    let result = run_git(cwd, &["rev-parse", "--show-toplevel"])?;
    if result.status == 0 {
        return Ok(Some(result.stdout.trim().to_owned()));
    }
    if result.stderr.contains("not a git repository") {
        return Ok(None);
    }
    let stderr = result.stderr.trim();
    Err(CoreError::new(format!(
        "git rev-parse --show-toplevel failed: {stderr}"
    )))
}

#[must_use]
pub fn try_top_level(cwd: &Path) -> Outcome<Option<String>> {
    match try_top_level_inner(cwd) {
        Ok(value) => Outcome::Value(value),
        Err(error) => Outcome::Failure(error),
    }
}

fn list_paths_inner(cwd: &Path, source_root: &str) -> Result<Option<Vec<String>>, CoreError> {
    if try_top_level_inner(cwd)?.is_none() {
        return Ok(None);
    }
    let listed_raw = git_ok(cwd, &["ls-files", "-co", "--exclude-standard", "-z"])?;
    let listed = unique_paths(&names(&listed_raw));
    let prefix = format!("{source_root}/");
    let mut result = Vec::new();
    for name in listed {
        let (has_git, has_node_modules) = {
            let parts: Vec<&str> = name.split('/').collect();
            (
                parts.iter().any(|part| *part == ".git"),
                parts.iter().any(|part| *part == "node_modules"),
            )
        };
        if has_git {
            continue;
        }
        if !has_node_modules {
            result.push(name);
            continue;
        }
        if name != source_root && !name.starts_with(&prefix) {
            continue;
        }
        let info = match fs::symlink_metadata(cwd.join(&name)) {
            Ok(info) => Some(info),
            Err(error) if error.kind() == ErrorKind::NotFound => None,
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if info.is_some_and(|metadata| metadata.file_type().is_symlink()) {
            result.push(name);
        }
    }
    Ok(Some(result))
}

#[must_use]
pub fn list_paths(cwd: &Path, source_root: &str) -> Outcome<Option<Vec<String>>> {
    match list_paths_inner(cwd, source_root) {
        Ok(value) => Outcome::Value(value),
        Err(error) => Outcome::Failure(error),
    }
}

fn list_files_inner(
    cwd: &Path,
    source_root: &str,
    listed: Option<&[String]>,
) -> Result<Option<Vec<String>>, CoreError> {
    let fallback = match listed {
        Some(_) => None,
        None => list_paths_inner(cwd, source_root)?,
    };
    let target: &[String] = match listed {
        Some(listed) => listed,
        None => match fallback.as_deref() {
            Some(paths) => paths,
            None => return Ok(None),
        },
    };
    let mut result = Vec::new();
    for name in target {
        let path = cwd.join(name);
        let info = match fs::metadata(&path) {
            Ok(info) => Some(info),
            Err(error) if error.kind() == ErrorKind::NotFound => None,
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if info.is_some_and(|metadata| metadata.is_file()) {
            result.push(name.clone());
        }
    }
    Ok(Some(result))
}

#[must_use]
pub fn list_files(
    cwd: &Path,
    source_root: &str,
    listed: Option<&[String]>,
) -> Outcome<Option<Vec<String>>> {
    match list_files_inner(cwd, source_root, listed) {
        Ok(value) => Outcome::Value(value),
        Err(error) => Outcome::Failure(error),
    }
}

fn env_value<'a>(env: &'a BTreeMap<String, String>, key: &str) -> &'a str {
    env.get(key).map_or("", String::as_str)
}

fn resolve_base_inner(cwd: &Path, env: &BTreeMap<String, String>) -> Result<String, CoreError> {
    let head = resolve_commit(cwd, "HEAD")?;
    if head.is_none() {
        return Ok(EMPTY_TREE.to_owned());
    }
    let explicit = env_value(env, "ADOPTION_BASE");
    let pull_request_base = env_value(env, "GITHUB_BASE_REF");
    let base = if !explicit.is_empty() {
        let Some(value) = resolve_commit(cwd, explicit)? else {
            return Err(CoreError::new(format!(
                "ADOPTION_BASE={explicit} is not a commit. {BASE_HINT}"
            )));
        };
        value
    } else if !pull_request_base.is_empty() {
        let remote_ref = format!("origin/{pull_request_base}");
        let Some(value) = resolve_commit(cwd, &remote_ref)? else {
            return Err(CoreError::new(format!(
                "{remote_ref} is not available. {BASE_HINT}"
            )));
        };
        value
    } else {
        let mut found = None;
        for candidate in DEFAULT_BASES {
            if let Some(resolved) = resolve_commit(cwd, candidate)? {
                found = Some(resolved);
                break;
            }
        }
        let Some(value) = found else {
            let bases = DEFAULT_BASES.join(", ");
            return Err(CoreError::new(format!(
                "none of {bases} exists, so the base to compare against is unknown. {BASE_HINT}"
            )));
        };
        value
    };
    let merge_base = run_git(cwd, &["merge-base", "HEAD", base.as_str()])?;
    if merge_base.status != 0 {
        return Err(CoreError::new(format!(
            "HEAD and {base} share no history in this clone. {BASE_HINT}"
        )));
    }
    Ok(merge_base.stdout.trim().to_owned())
}

#[must_use]
pub fn resolve_base(cwd: &Path, env: &BTreeMap<String, String>) -> Outcome<String> {
    match resolve_base_inner(cwd, env) {
        Ok(value) => Outcome::Value(value),
        Err(error) => Outcome::Failure(error),
    }
}

fn diff_files(cwd: &Path, base: &str, cached: bool) -> Result<Vec<String>, CoreError> {
    let mut args = vec!["diff"];
    if cached {
        args.push("--cached");
    }
    args.extend(["--name-only", "--no-renames", "--diff-filter=d", "-z", base]);
    let output = git_ok(cwd, &args)?;
    Ok(names(&output))
}

fn changed_files_inner(cwd: &Path, base: &str) -> Result<BTreeSet<String>, CoreError> {
    let mut changed = BTreeSet::new();
    for name in diff_files(cwd, base, false)? {
        changed.insert(name);
    }
    for name in diff_files(cwd, base, true)? {
        changed.insert(name);
    }
    let untracked = git_ok(cwd, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    for name in names(&untracked) {
        changed.insert(name);
    }
    Ok(changed)
}

#[must_use]
pub fn changed_files(cwd: &Path, base: &str) -> Outcome<BTreeSet<String>> {
    match changed_files_inner(cwd, base) {
        Ok(value) => Outcome::Value(value),
        Err(error) => Outcome::Failure(error),
    }
}

fn read_at_inner(cwd: &Path, base: &str, path: &str) -> Result<Option<String>, CoreError> {
    if base == EMPTY_TREE {
        return Ok(None);
    }
    let listing = git_ok(cwd, &["ls-tree", "--name-only", base, "--", path])?;
    if listing.trim().is_empty() {
        return Ok(None);
    }
    let spec = format!("{base}:{path}");
    let content = git_ok(cwd, &["show", &spec])?;
    Ok(Some(content))
}

#[must_use]
pub fn read_at(cwd: &Path, base: &str, path: &str) -> Outcome<Option<String>> {
    match read_at_inner(cwd, base, path) {
        Ok(value) => Outcome::Value(value),
        Err(error) => Outcome::Failure(error),
    }
}
