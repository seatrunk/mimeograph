use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use mimeograph::core::adoption::{CommandOptions, CoreConfig, init, scan, update};
use mimeograph::core::baseline::{
    Counts, Growth, add, count_of, growth, parse_baseline, serialize_baseline, shrink, total,
};
use mimeograph::core::config::read_config;
use mimeograph::core::error::{CoreError, Outcome};
use mimeograph::core::evaluate::{Problem, evaluate};
use mimeograph::core::git;
use mimeograph::core::output::{AstDiagnostic, Severity};
use mimeograph::packs::{Pack, PackContext, ScanResult, available_pack_ids, load_packs};
use serde_json::json;
use tempfile::TempDir;

const FAKE_EXTENSIONS: &[&str] = &[".fake"];
const FAKE_RULES: &[&str] = &["fake-alpha", "fake-beta"];

fn value_or_error<T>(outcome: Outcome<T>) -> Result<T, Box<dyn Error>> {
    match outcome {
        Outcome::Value(value) => Ok(value),
        Outcome::Failure(error) => Err(Box::new(error)),
    }
}

fn failure_message<T>(outcome: Outcome<T>) -> Result<String, Box<dyn Error>> {
    match outcome {
        Outcome::Failure(error) => Ok(error.message().to_owned()),
        Outcome::Value(_) => Err(Box::new(std::io::Error::other("expected a failure"))),
    }
}

fn counts_from(entries: &[(&str, &[(&str, u64)])]) -> Counts {
    let mut counts = Counts::new();
    for (file, rules) in entries {
        let mut map = BTreeMap::new();
        for &(rule, count) in *rules {
            map.insert(rule.to_owned(), count);
        }
        counts.insert((*file).to_owned(), map);
    }
    counts
}

struct Repo {
    dir: TempDir,
}

impl Repo {
    fn empty_branch(branch: &str) -> Result<Self, Box<dyn Error>> {
        let dir = tempfile::tempdir()?;
        let repo = Self { dir };
        repo.git(&["init", "-q", "-b", branch])?;
        Ok(repo)
    }

    fn new(files: &[(&str, &str)]) -> Result<Self, Box<dyn Error>> {
        Self::new_on(files, "main")
    }

    fn new_on(files: &[(&str, &str)], branch: &str) -> Result<Self, Box<dyn Error>> {
        let repo = Self::empty_branch(branch)?;
        repo.write_files(files)?;
        repo.commit("base")?;
        Ok(repo)
    }

    fn path(&self) -> &Path {
        self.dir.path()
    }

    fn write_file(&self, path: &str, content: &str) -> Result<(), Box<dyn Error>> {
        let target = self.path().join(path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(target, content)?;
        Ok(())
    }

    fn write_files(&self, files: &[(&str, &str)]) -> Result<(), Box<dyn Error>> {
        for (path, content) in files {
            self.write_file(path, content)?;
        }
        Ok(())
    }

    fn git(&self, args: &[&str]) -> Result<String, Box<dyn Error>> {
        let output = Command::new("git")
            .args(args)
            .current_dir(self.path())
            .env("GIT_AUTHOR_NAME", "test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "commit.gpgsign")
            .env("GIT_CONFIG_VALUE_0", "false")
            .output()?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(Box::new(std::io::Error::other(format!(
                "git failed: {stderr}"
            ))));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    fn commit(&self, message: &str) -> Result<(), Box<dyn Error>> {
        self.git(&["add", "-A"])?;
        self.git(&["commit", "-q", "-m", message])?;
        Ok(())
    }

    fn read(&self, path: &str) -> Result<String, Box<dyn Error>> {
        Ok(fs::read_to_string(self.path().join(path))?)
    }
}

#[cfg(unix)]
fn make_symlink(target: &Path, link: &Path) -> Result<bool, Box<dyn Error>> {
    std::os::unix::fs::symlink(target, link)?;
    Ok(true)
}

#[cfg(windows)]
fn make_symlink(target: &Path, link: &Path) -> Result<bool, Box<dyn Error>> {
    let base = link.parent().unwrap_or(Path::new(""));
    let resolved = if target.is_absolute() {
        target.to_path_buf()
    } else {
        base.join(target)
    };
    let result = if resolved.is_dir() {
        std::os::windows::fs::symlink_dir(target, link)
    } else {
        std::os::windows::fs::symlink_file(target, link)
    };
    match result {
        Ok(()) => Ok(true),
        Err(error) if error.raw_os_error() == Some(1314) => Ok(false),
        Err(error) => Err(error.into()),
    }
}

fn run_binary(cwd: &Path, args: &[&str]) -> Result<Output, Box<dyn Error>> {
    Ok(Command::new(env!("CARGO_BIN_EXE_mimeograph"))
        .args(args)
        .current_dir(cwd)
        .env_remove("ADOPTION_BASE")
        .env_remove("GITHUB_BASE_REF")
        .env("NO_COLOR", "1")
        .output()?)
}

fn output_parts(output: &Output) -> Result<(i32, String, String), Box<dyn Error>> {
    let status = output.status.code().unwrap_or(-1);
    let stdout = String::from_utf8(output.stdout.clone())?;
    let stderr = String::from_utf8(output.stderr.clone())?;
    Ok((status, stdout, stderr))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FailureStage {
    Prepare,
    Scan,
    Suppressions,
}

struct FakePack {
    id: &'static str,
    extensions: &'static [&'static str],
    rules: &'static [&'static str],
    counts: Counts,
    diagnostics: Vec<String>,
    suppressions: Vec<String>,
    ast: Vec<AstDiagnostic>,
    status: i32,
    failure_stage: Option<FailureStage>,
    failure_message: String,
    describe_failure: Option<String>,
}

fn base_fake_pack(counts: Counts) -> FakePack {
    FakePack {
        id: "fake",
        extensions: FAKE_EXTENSIONS,
        rules: FAKE_RULES,
        counts,
        diagnostics: Vec::new(),
        suppressions: Vec::new(),
        ast: Vec::new(),
        status: 0,
        failure_stage: None,
        failure_message: String::new(),
        describe_failure: None,
    }
}

impl FakePack {
    fn failure_for(&self, stage: FailureStage) -> Option<CoreError> {
        if self.failure_stage == Some(stage) {
            Some(CoreError::new(self.failure_message.clone()))
        } else {
            None
        }
    }
}

impl Pack for FakePack {
    fn id(&self) -> &'static str {
        self.id
    }

    fn extensions(&self) -> &'static [&'static str] {
        self.extensions
    }

    fn rule_ids(&self) -> &'static [&'static str] {
        self.rules
    }

    fn prepare(&self, _ctx: &PackContext) -> Outcome<()> {
        if let Some(error) = self.failure_for(FailureStage::Prepare) {
            return Outcome::Failure(error);
        }
        Outcome::Value(())
    }

    fn scan(&self, _ctx: &PackContext) -> Outcome<ScanResult> {
        if let Some(error) = self.failure_for(FailureStage::Scan) {
            return Outcome::Failure(error);
        }
        let status = if self.status == 0 {
            None
        } else {
            Some(self.status)
        };
        Outcome::Value(ScanResult {
            counts: self.counts.clone(),
            diagnostics: self.diagnostics.clone(),
            status,
            unchecked_files: Vec::new(),
        })
    }

    fn check_suppressions(&self, _ctx: &PackContext) -> Outcome<Vec<String>> {
        if let Some(error) = self.failure_for(FailureStage::Suppressions) {
            return Outcome::Failure(error);
        }
        Outcome::Value(self.suppressions.clone())
    }

    fn describe_violations(
        &self,
        _ctx: &PackContext,
        files: Option<&[String]>,
    ) -> Outcome<Vec<AstDiagnostic>> {
        if let Some(message) = &self.describe_failure {
            return Outcome::Failure(CoreError::new(message.clone()));
        }
        let selected = match files {
            None => self.ast.clone(),
            Some(allowed) => self
                .ast
                .iter()
                .filter(|diagnostic| allowed.contains(&diagnostic.file))
                .cloned()
                .collect(),
        };
        Outcome::Value(selected)
    }
}

fn run_core_command(
    command: &str,
    cwd: &Path,
    env: &BTreeMap<String, String>,
    config: &CoreConfig,
    packs: &[Box<dyn Pack>],
) -> Result<(i32, String, String), Box<dyn Error>> {
    let mut stdout_bytes = Vec::new();
    let mut stderr_bytes = Vec::new();
    let outcome = {
        let mut options = CommandOptions {
            cwd,
            env,
            config,
            packs,
            stdout: &mut stdout_bytes,
            stderr: &mut stderr_bytes,
        };
        match command {
            "scan" => scan(&mut options),
            "init" => init(&mut options),
            _ => update(&mut options),
        }
    };
    let status = value_or_error(outcome)?;
    Ok((
        status,
        String::from_utf8(stdout_bytes)?,
        String::from_utf8(stderr_bytes)?,
    ))
}

fn command_error_message(
    result: Result<(i32, String, String), Box<dyn Error>>,
) -> Result<String, Box<dyn Error>> {
    match result {
        Err(error) => Ok(error.to_string()),
        Ok(_) => Err(Box::new(std::io::Error::other("expected a failure"))),
    }
}

fn core_config(source_root: &str) -> CoreConfig {
    CoreConfig {
        source_root: source_root.to_owned(),
        suppression_advice: None,
    }
}

#[test]
fn cli_version_help_and_usage_errors() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    for flag in ["--version", "-V"] {
        let output = run_binary(dir.path(), &[flag])?;
        let (status, stdout, stderr) = output_parts(&output)?;
        assert_eq!(status, 0);
        assert_eq!(stdout, "mimeograph 0.2.0\n");
        assert_eq!(stderr, "");
    }
    for flag in ["--help", "-h"] {
        let output = run_binary(dir.path(), &[flag])?;
        let (status, stdout, stderr) = output_parts(&output)?;
        assert_eq!(status, 0);
        assert!(stdout.starts_with("usage:"));
        assert_eq!(stderr, "");
    }
    let cases: [&[&str]; 5] = [
        &[],
        &["nope"],
        &["scan", "extra"],
        &["init", "extra"],
        &["--version", "extra"],
    ];
    for args in cases {
        let output = run_binary(dir.path(), args)?;
        let (status, stdout, stderr) = output_parts(&output)?;
        assert_eq!(status, 2);
        assert!(stdout.starts_with("usage:"));
        assert_eq!(stderr, "");
    }
    Ok(())
}

#[test]
fn cli_config_errors_use_adoption_prefix() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    fs::create_dir_all(dir.path().join("src"))?;
    fs::write(
        dir.path().join("mimeograph.json"),
        r#"{"version":2,"sourceRoot":"src","packs":["typescript"]}"#,
    )?;
    for command in ["scan", "init", "update"] {
        let output = run_binary(dir.path(), &[command])?;
        let (status, stdout, stderr) = output_parts(&output)?;
        assert_eq!(status, 2);
        assert_eq!(stdout, "");
        assert_eq!(
            stderr,
            "adoption: mimeograph.json: unsupported \"version\", expected 1\n"
        );
    }
    Ok(())
}

#[test]
fn cli_scan_init_and_update_with_stub_packs() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    fs::create_dir_all(dir.path().join("src"))?;
    fs::write(dir.path().join("src/clean.ts"), "export const x = 1;\n")?;
    let output = run_binary(dir.path(), &["scan"])?;
    let (status, stdout, stderr) = output_parts(&output)?;
    assert_eq!(status, 0);
    assert_eq!(stdout, "");
    assert_eq!(stderr, "");

    let repo = Repo::new(&[("src/clean.ts", "export const x = 1;\n")])?;
    let output = run_binary(repo.path(), &["init"])?;
    let (status, stdout, stderr) = output_parts(&output)?;
    assert_eq!(status, 0);
    assert_eq!(
        stdout,
        "wrote adoption/baseline.json: 0 violation(s) in 0 file(s)\n"
    );
    assert_eq!(stderr, "");
    assert_eq!(
        repo.read("adoption/baseline.json")?,
        "{\n  \"version\": 1,\n  \"violations\": {}\n}\n"
    );

    let output = run_binary(repo.path(), &["init"])?;
    let (status, stdout, stderr) = output_parts(&output)?;
    assert_eq!(status, 1);
    assert!(stdout.contains("already exists"));
    assert_eq!(stderr, "");

    repo.commit("adopt")?;
    let output = run_binary(repo.path(), &["scan"])?;
    let (status, stdout, stderr) = output_parts(&output)?;
    assert_eq!(status, 0);
    assert!(stdout.contains("adoption: base "));
    assert!(stdout.contains("0 changed file(s)"));
    assert!(stdout.contains("adoption: ok"));
    assert_eq!(stderr, "");

    let output = run_binary(repo.path(), &["update"])?;
    let (status, stdout, stderr) = output_parts(&output)?;
    assert_eq!(status, 0);
    assert_eq!(
        stdout,
        "adoption/baseline.json: 0 -> 0 violation(s), 0 -> 0 file(s)\n"
    );
    assert_eq!(stderr, "");
    Ok(())
}

#[test]
fn config_defaults_valid_and_pack_ids() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let config = value_or_error(read_config(dir.path(), available_pack_ids()))?;
    assert_eq!(config.source_root, "src");
    assert_eq!(config.packs.len(), 1);
    assert_eq!(config.packs[0], "typescript");
    fs::create_dir_all(dir.path().join("src"))?;
    fs::write(
        dir.path().join("mimeograph.json"),
        json!({
            "version": 1,
            "sourceRoot": "src",
            "packs": ["python", "rust"]
        })
        .to_string(),
    )?;
    let config = value_or_error(read_config(dir.path(), available_pack_ids()))?;
    assert_eq!(config.source_root, "src");
    assert_eq!(config.packs.len(), 2);
    assert_eq!(config.packs[0], "python");
    assert_eq!(config.packs[1], "rust");
    let packs = value_or_error(load_packs(&config.packs))?;
    assert_eq!(packs.len(), 2);
    assert_eq!(packs[0].id(), "python");
    assert_eq!(packs[1].id(), "rust");
    let unknown = failure_message(load_packs(&["nope".to_owned()]))?;
    assert_eq!(unknown, "unknown pack \"nope\"");
    Ok(())
}

#[test]
fn config_rejects_invalid_json_shape_and_keys() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let cases = [
        ("{", "is not valid JSON"),
        ("[]", "must be a JSON object"),
        (
            r#"{"version":1,"sourceRoot":"src","packs":["typescript"],"extra":true}"#,
            "unknown key \"extra\"",
        ),
        (
            r#"{"version":2,"sourceRoot":"src","packs":["typescript"]}"#,
            "unsupported \"version\", expected 1",
        ),
        (
            r#"{"sourceRoot":"src","packs":["typescript"]}"#,
            "\"version\" is required",
        ),
        (
            r#"{"version":1,"packs":["typescript"]}"#,
            "\"sourceRoot\" is required",
        ),
    ];
    for (text, expected) in cases {
        fs::write(dir.path().join("mimeograph.json"), text)?;
        let message = failure_message(read_config(dir.path(), available_pack_ids()))?;
        assert!(message.starts_with("mimeograph.json: "), "{message}");
        assert!(message.contains(expected), "{message}");
    }
    Ok(())
}

#[test]
fn config_rejects_invalid_source_root_values() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    fs::create_dir_all(dir.path().join("src"))?;
    fs::write(dir.path().join("file.txt"), "x\n")?;
    let link_created = make_symlink(Path::new("src"), &dir.path().join("link"))?;
    let nul_root = format!("src{}x", char::from(0u8));
    let cases = [
        (json!(1), "must be a single relative POSIX directory"),
        (json!(""), "must be a single relative POSIX directory"),
        (json!("/src"), "must be relative POSIX"),
        (json!("src/"), "must be relative POSIX"),
        (json!("src\\x"), "must be relative POSIX"),
        (json!(nul_root), "must be relative POSIX"),
        (json!("../outside"), "must not contain empty"),
        (json!("src//a"), "must not contain empty"),
        (json!("src/./a"), "must not contain empty"),
        (json!("missing"), "does not exist"),
        (json!("file.txt"), "must be a directory"),
    ];
    for (value, expected) in cases {
        let text = json!({
            "version": 1,
            "sourceRoot": value,
            "packs": ["typescript"]
        })
        .to_string();
        fs::write(dir.path().join("mimeograph.json"), text)?;
        let message = failure_message(read_config(dir.path(), available_pack_ids()))?;
        assert!(message.starts_with("mimeograph.json: "), "{message}");
        assert!(message.contains(expected), "{message}");
    }
    if link_created {
        let text = json!({
            "version": 1,
            "sourceRoot": "link",
            "packs": ["typescript"]
        })
        .to_string();
        fs::write(dir.path().join("mimeograph.json"), text)?;
        let message = failure_message(read_config(dir.path(), available_pack_ids()))?;
        assert!(message.starts_with("mimeograph.json: "), "{message}");
        assert!(message.contains("must not be a symbolic link"), "{message}");
    }
    Ok(())
}

#[test]
fn config_rejects_invalid_packs_values() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    fs::create_dir_all(dir.path().join("src"))?;
    let cases = [
        (
            json!({"version": 1, "sourceRoot": "src"}),
            "\"packs\" is required",
        ),
        (
            json!({"version": 1, "sourceRoot": "src", "packs": []}),
            "non-empty list",
        ),
        (
            json!({"version": 1, "sourceRoot": "src", "packs": "typescript"}),
            "non-empty list",
        ),
        (
            json!({"version": 1, "sourceRoot": "src", "packs": [1]}),
            "only non-empty pack ids",
        ),
        (
            json!({"version": 1, "sourceRoot": "src", "packs": [""]}),
            "only non-empty pack ids",
        ),
        (
            json!({"version": 1, "sourceRoot": "src", "packs": ["unknown-pack"]}),
            "unknown pack id \"unknown-pack\"",
        ),
        (
            json!({"version": 1, "sourceRoot": "src", "packs": ["python", "python"]}),
            "repeats pack id \"python\"",
        ),
    ];
    for (value, expected) in cases {
        fs::write(dir.path().join("mimeograph.json"), value.to_string())?;
        let message = failure_message(read_config(dir.path(), available_pack_ids()))?;
        assert!(message.starts_with("mimeograph.json: "), "{message}");
        assert!(message.contains(expected), "{message}");
    }
    Ok(())
}

#[test]
fn baseline_serializes_deterministically_and_round_trips() -> Result<(), Box<dyn Error>> {
    let original = counts_from(&[
        ("src/b.ts", &[("no-comments", 2)]),
        ("src/a.ts", &[("no-swallowed-catch", 1), ("no-comments", 3)]),
    ]);
    let expected = concat!(
        "{\n",
        "  \"version\": 1,\n",
        "  \"violations\": {\n",
        "    \"src/a.ts\": {\n",
        "      \"no-comments\": 3,\n",
        "      \"no-swallowed-catch\": 1\n",
        "    },\n",
        "    \"src/b.ts\": {\n",
        "      \"no-comments\": 2\n",
        "    }\n",
        "  }\n",
        "}\n"
    );
    let text = serialize_baseline(&original);
    assert_eq!(text, expected);
    let parsed = value_or_error(parse_baseline(&text))?;
    assert_eq!(parsed, original);
    assert_eq!(serialize_baseline(&parsed), text);
    assert_eq!(
        serialize_baseline(&Counts::new()),
        "{\n  \"version\": 1,\n  \"violations\": {}\n}\n"
    );
    let proto = counts_from(&[("__proto__", &[("no-comments", 1)])]);
    let proto_text = serialize_baseline(&proto);
    let proto_parsed = value_or_error(parse_baseline(&proto_text))?;
    assert_eq!(count_of(&proto_parsed, "__proto__", "no-comments"), 1);
    Ok(())
}

#[test]
fn baseline_rejects_invalid_documents() -> Result<(), Box<dyn Error>> {
    let invalid = [
        "{",
        "[]",
        r#"{"violations":{}}"#,
        r#"{"version":2,"violations":{}}"#,
        r#"{"version":1,"violations":{},"base":"main"}"#,
        r#"{"version":1,"violations":[]}"#,
        r#"{"version":1,"violations":{"a.ts":{}}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":0}}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":-1}}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":1.5}}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":"1"}}}"#,
    ];
    for text in invalid {
        let message = failure_message(parse_baseline(text))?;
        assert!(message.contains("adoption/baseline.json"), "{message}");
    }
    let empty = value_or_error(parse_baseline(
        "{\n  \"version\": 1,\n  \"violations\": {}\n}\n",
    ))?;
    assert!(empty.is_empty());
    Ok(())
}

#[test]
fn baseline_shrink_growth_and_counts_helpers() {
    let mut added = Counts::new();
    add(&mut added, "a.ts", "no-comments");
    add(&mut added, "a.ts", "no-comments");
    assert_eq!(count_of(&added, "a.ts", "no-comments"), 2);
    assert_eq!(total(&added), 2);
    let previous = counts_from(&[
        ("a.ts", &[("no-comments", 3), ("no-swallowed-catch", 1)]),
        ("b.ts", &[("no-comments", 2)]),
    ]);
    let current = counts_from(&[("a.ts", &[("no-comments", 1)])]);
    let shrunk = shrink(&previous, &current);
    assert_eq!(shrunk, counts_from(&[("a.ts", &[("no-comments", 1)])]));
    assert_eq!(shrink(&shrunk, &current), shrunk);
    let raised = counts_from(&[
        ("a.ts", &[("no-comments", 9), ("no-swallowed-catch", 4)]),
        ("new.ts", &[("no-comments", 1)]),
    ]);
    assert_eq!(
        shrink(&previous, &raised),
        counts_from(&[("a.ts", &[("no-comments", 3), ("no-swallowed-catch", 1)])])
    );
    let base = counts_from(&[("a.ts", &[("no-comments", 2)])]);
    let head = counts_from(&[
        ("a.ts", &[("no-comments", 3), ("no-swallowed-catch", 1)]),
        ("z.ts", &[("no-comments", 1)]),
    ]);
    let grown = growth(&head, &base);
    assert_eq!(grown.len(), 3);
    assert_eq!(grown[0].file, "a.ts");
    assert_eq!(grown[0].rule, "no-comments");
    assert_eq!(grown[0].head, 3);
    assert_eq!(grown[0].base, 2);
    assert_eq!(grown[1].rule, "no-swallowed-catch");
    assert_eq!(grown[2].file, "z.ts");
    assert_eq!(growth(&base, &base), Vec::<Growth>::new());
    assert_eq!(growth(&Counts::new(), &base), Vec::<Growth>::new());
}

#[test]
fn evaluate_reports_strict_new_and_stale() {
    let baseline = counts_from(&[
        ("old.ts", &[("no-comments", 2)]),
        ("other.ts", &[("no-swallowed-catch", 1)]),
    ]);
    let no_changes = BTreeSet::new();
    assert_eq!(
        evaluate(&baseline, &baseline, &no_changes),
        Vec::<Problem>::new()
    );
    let mut changed = BTreeSet::new();
    changed.insert("old.ts".to_owned());
    let problems = evaluate(&baseline, &baseline, &changed);
    assert_eq!(problems.len(), 1);
    assert_eq!(
        problems[0],
        Problem::Strict {
            file: "old.ts".to_owned(),
            rule: "no-comments".to_owned(),
            count: 2
        }
    );
    let more = counts_from(&[
        ("old.ts", &[("no-comments", 3)]),
        ("other.ts", &[("no-swallowed-catch", 1)]),
    ]);
    let problems = evaluate(&more, &baseline, &no_changes);
    assert_eq!(problems.len(), 1);
    assert_eq!(
        problems[0],
        Problem::New {
            file: "old.ts".to_owned(),
            rule: "no-comments".to_owned(),
            count: 3,
            allowed: 2
        }
    );
    let less = counts_from(&[("other.ts", &[("no-swallowed-catch", 1)])]);
    let problems = evaluate(&less, &baseline, &no_changes);
    assert_eq!(problems.len(), 1);
    assert_eq!(
        problems[0],
        Problem::Stale {
            file: "old.ts".to_owned(),
            rule: "no-comments".to_owned(),
            count: 0,
            allowed: 2
        }
    );
    assert!(problems[0].is_stale());
    assert_eq!(problems[0].file(), "old.ts");
}

#[test]
fn git_handles_non_repository_and_top_level() -> Result<(), Box<dyn Error>> {
    let plain = tempfile::tempdir()?;
    assert_eq!(value_or_error(git::try_top_level(plain.path()))?, None);
    let top_error = failure_message(git::top_level(plain.path()))?;
    assert!(top_error.contains("git rev-parse --show-toplevel failed"));
    assert_eq!(value_or_error(git::list_paths(plain.path(), "src"))?, None);
    assert_eq!(
        value_or_error(git::list_files(plain.path(), "src", None))?,
        None
    );
    let repo = Repo::new(&[("src/a.fake", "a\n")])?;
    let top = value_or_error(git::top_level(repo.path()))?;
    assert_eq!(
        top,
        fs::canonicalize(repo.path())?
            .to_string_lossy()
            .into_owned()
    );
    assert_eq!(value_or_error(git::try_top_level(repo.path()))?, Some(top));
    Ok(())
}

#[test]
fn git_lists_paths_and_files_with_filters() -> Result<(), Box<dyn Error>> {
    let repo = Repo::empty_branch("main")?;
    repo.write_files(&[
        ("src/a.fake", "a\n"),
        ("src/real/node_modules/y.fake", "y\n"),
        ("node_modules/pkg/x.fake", "x\n"),
        ("lib/s.fake", "s\n"),
    ])?;
    fs::create_dir_all(repo.path().join("src/shared"))?;
    let linked = make_symlink(
        Path::new("../../lib"),
        &repo.path().join("src/shared/node_modules"),
    )?;
    if linked {
        repo.git(&["add", "-f", "src/shared/node_modules"])?;
    }
    repo.commit("base")?;
    let paths = value_or_error(git::list_paths(repo.path(), "src"))?
        .ok_or_else(|| std::io::Error::other("expected git paths"))?;
    assert!(paths.contains(&"src/a.fake".to_owned()));
    if linked {
        assert!(paths.contains(&"src/shared/node_modules".to_owned()));
    }
    assert!(paths.contains(&"lib/s.fake".to_owned()));
    assert!(!paths.contains(&"node_modules/pkg/x.fake".to_owned()));
    assert!(!paths.contains(&"src/real/node_modules/y.fake".to_owned()));
    let listed = [
        "src/a.fake".to_owned(),
        "src".to_owned(),
        "missing.fake".to_owned(),
    ];
    let files = value_or_error(git::list_files(repo.path(), "src", Some(listed.as_slice())))?
        .ok_or_else(|| std::io::Error::other("expected git files"))?;
    assert_eq!(files.len(), 1);
    assert_eq!(files[0], "src/a.fake");
    let files_from_git = value_or_error(git::list_files(repo.path(), "src", None))?
        .ok_or_else(|| std::io::Error::other("expected git files"))?;
    assert!(files_from_git.contains(&"src/a.fake".to_owned()));
    assert!(!files_from_git.contains(&"src".to_owned()));
    let duplicate = [
        "src/b.fake".to_owned(),
        "src/a.fake".to_owned(),
        "src/b.fake".to_owned(),
    ];
    let unique = git::unique_paths(&duplicate);
    assert_eq!(unique.len(), 2);
    assert_eq!(unique[0], "src/b.fake");
    assert_eq!(unique[1], "src/a.fake");
    Ok(())
}

#[test]
fn git_list_paths_returns_conflicted_path_once() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[("src/a.fake", "base\n")])?;
    repo.git(&["checkout", "-q", "-b", "side"])?;
    repo.write_file("src/a.fake", "side\n")?;
    repo.commit("side")?;
    repo.git(&["checkout", "-q", "main"])?;
    repo.write_file("src/a.fake", "main\n")?;
    repo.commit("main")?;
    let merge = Command::new("git")
        .args(["merge", "--no-edit", "side"])
        .current_dir(repo.path())
        .env("GIT_AUTHOR_NAME", "test")
        .env("GIT_AUTHOR_EMAIL", "test@example.com")
        .env("GIT_COMMITTER_NAME", "test")
        .env("GIT_COMMITTER_EMAIL", "test@example.com")
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", "commit.gpgsign")
        .env("GIT_CONFIG_VALUE_0", "false")
        .output()?;
    assert_eq!(merge.status.code(), Some(1));
    let unmerged = repo.git(&["ls-files", "-u", "--", "src/a.fake"])?;
    assert_eq!(unmerged.lines().count(), 3);
    let paths = value_or_error(git::list_paths(repo.path(), "src"))?
        .ok_or_else(|| std::io::Error::other("expected git paths"))?;
    assert_eq!(
        paths
            .iter()
            .filter(|path| path.as_str() == "src/a.fake")
            .count(),
        1
    );
    Ok(())
}

#[test]
fn git_resolves_base_variants_and_errors() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[("src/a.fake", "a\n")])?;
    let head = repo.git(&["rev-parse", "HEAD"])?.trim().to_owned();
    let empty = BTreeMap::new();
    assert_eq!(
        value_or_error(git::resolve_base(repo.path(), &empty))?,
        head
    );
    let mut explicit = BTreeMap::new();
    explicit.insert("ADOPTION_BASE".to_owned(), "main".to_owned());
    assert_eq!(
        value_or_error(git::resolve_base(repo.path(), &explicit))?,
        head
    );
    let mut bad = BTreeMap::new();
    bad.insert("ADOPTION_BASE".to_owned(), "nope".to_owned());
    let message = failure_message(git::resolve_base(repo.path(), &bad))?;
    assert!(message.contains("ADOPTION_BASE=nope is not a commit."));
    assert!(message.contains("fetch-depth: 0"));
    let mut pr = BTreeMap::new();
    pr.insert("GITHUB_BASE_REF".to_owned(), "main".to_owned());
    let message = failure_message(git::resolve_base(repo.path(), &pr))?;
    assert!(message.contains("origin/main is not available."));
    let origin = repo.path().to_string_lossy().into_owned();
    repo.git(&["remote", "add", "origin", origin.as_str()])?;
    repo.git(&["fetch", "-q", "origin"])?;
    assert_eq!(value_or_error(git::resolve_base(repo.path(), &pr))?, head);
    let fresh = Repo::empty_branch("main")?;
    assert_eq!(
        value_or_error(git::resolve_base(fresh.path(), &empty))?,
        git::EMPTY_TREE
    );
    let trunk = Repo::new_on(&[("src/a.fake", "a\n")], "trunk")?;
    let message = failure_message(git::resolve_base(trunk.path(), &empty))?;
    assert!(
        message.contains("none of origin/HEAD, origin/main, origin/master, main, master exists")
    );
    Ok(())
}

#[test]
fn git_changed_files_and_read_at() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[
        ("src/a.fake", "a\n"),
        ("src/b.fake", "orig\n"),
        ("src/base.txt", "base\n"),
    ])?;
    let head = repo.git(&["rev-parse", "HEAD"])?.trim().to_owned();
    repo.write_file("src/a.fake", "changed\n")?;
    repo.write_file("src/b.fake", "staged\n")?;
    repo.git(&["add", "src/b.fake"])?;
    repo.write_file("src/b.fake", "orig\n")?;
    repo.write_file("src/new.fake", "new\n")?;
    repo.write_file(".gitignore", "ignored/\n")?;
    repo.write_file("ignored/x.fake", "x\n")?;
    let changed = value_or_error(git::changed_files(repo.path(), &head))?;
    assert!(changed.contains("src/a.fake"));
    assert!(changed.contains("src/b.fake"));
    assert!(changed.contains("src/new.fake"));
    assert!(!changed.contains("ignored/x.fake"));
    assert_eq!(
        value_or_error(git::read_at(repo.path(), &head, "src/base.txt"))?,
        Some("base\n".to_owned())
    );
    assert_eq!(
        value_or_error(git::read_at(repo.path(), &head, "missing.txt"))?,
        None
    );
    assert_eq!(
        value_or_error(git::read_at(repo.path(), git::EMPTY_TREE, "src/base.txt"))?,
        None
    );
    repo.write_file("src/base.txt", "worktree\n")?;
    assert_eq!(
        value_or_error(git::read_at(repo.path(), &head, "src/base.txt"))?,
        Some("base\n".to_owned())
    );
    Ok(())
}

#[test]
fn core_strict_scan_formats_ast_and_boundary_output() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let counts = counts_from(&[("src/a.fake", &[("fake-alpha", 2)])]);
    let mut pack = base_fake_pack(counts);
    pack.diagnostics = vec!["src/a.fake:1: fake-alpha: boundary line".to_owned()];
    pack.ast = vec![AstDiagnostic {
        file: "src/a.fake".to_owned(),
        rule_id: "fake-alpha".to_owned(),
        message: "ast message".to_owned(),
        line: 0,
        col: 0,
        end_line: 0,
        end_col: 4,
        text: "alpha".to_owned(),
        severity: Severity::Error,
    }];
    let packs: [Box<dyn Pack>; 1] = [Box::new(pack)];
    let config = core_config("src");
    let env = BTreeMap::new();
    let (status, stdout, stderr) = run_core_command("scan", dir.path(), &env, &config, &packs)?;
    assert_eq!(status, 1);
    assert!(stdout.contains("error[fake-alpha]: ast message"));
    assert!(stdout.contains("┌─ src/a.fake:1:1"));
    assert!(stderr.contains("src/a.fake:1: fake-alpha: boundary line"));
    assert!(stderr.contains("1 error(s) found in code."));
    assert!(!stderr.contains("┌─"));
    let clean_packs: [Box<dyn Pack>; 1] = [Box::new(base_fake_pack(Counts::new()))];
    let (status, stdout, stderr) =
        run_core_command("scan", dir.path(), &env, &config, &clean_packs)?;
    assert_eq!(status, 0);
    assert_eq!(stdout, "");
    assert_eq!(stderr, "");
    Ok(())
}

#[test]
fn core_strict_scan_rejects_suppressions_and_pack_errors() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let config = core_config("src");
    let env = BTreeMap::new();
    let mut pack = base_fake_pack(Counts::new());
    pack.suppressions = vec!["src/a.fake".to_owned()];
    let packs: [Box<dyn Pack>; 1] = [Box::new(pack)];
    let (status, stdout, stderr) = run_core_command("scan", dir.path(), &env, &config, &packs)?;
    assert_eq!(status, 1);
    assert_eq!(stdout, "");
    assert_eq!(
        stderr,
        "src/a.fake: suppression is prohibited: remove the suppression comment and fix the rule violation.\n"
    );
    let custom = CoreConfig {
        source_root: "src".to_owned(),
        suppression_advice: Some("custom advice".to_owned()),
    };
    let (status, stdout, stderr) = run_core_command("scan", dir.path(), &env, &custom, &packs)?;
    assert_eq!(status, 1);
    assert_eq!(stdout, "");
    assert!(stderr.contains("custom advice"));
    let mut failing = base_fake_pack(Counts::new());
    failing.failure_stage = Some(FailureStage::Prepare);
    failing.failure_message = "bad manifest".to_owned();
    failing.suppressions = vec!["src/a.fake".to_owned()];
    let failing_packs: [Box<dyn Pack>; 1] = [Box::new(failing)];
    let message = command_error_message(run_core_command(
        "scan",
        dir.path(),
        &env,
        &config,
        &failing_packs,
    ))?;
    assert_eq!(message, "bad manifest");
    Ok(())
}

#[test]
fn core_validates_pack_contract_results() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let config = core_config("src");
    let env = BTreeMap::new();
    let mut bad_rule = base_fake_pack(counts_from(&[("src/a.fake", &[("unknown", 1)])]));
    bad_rule.failure_stage = None;
    let packs: [Box<dyn Pack>; 1] = [Box::new(bad_rule)];
    let message =
        command_error_message(run_core_command("scan", dir.path(), &env, &config, &packs))?;
    assert_eq!(
        message,
        "pack \"fake\" returned rule id \"unknown\" not in ruleIds()"
    );
    let bad_extension = base_fake_pack(counts_from(&[("src/a.py", &[("fake-alpha", 1)])]));
    let packs: [Box<dyn Pack>; 1] = [Box::new(bad_extension)];
    let message =
        command_error_message(run_core_command("scan", dir.path(), &env, &config, &packs))?;
    assert_eq!(
        message,
        "pack \"fake\" returned file \"src/a.py\" with extension .py not in extensions"
    );
    let mut alpha = base_fake_pack(Counts::new());
    alpha.id = "alpha";
    alpha.rules = &["shared-rule"];
    let mut beta = base_fake_pack(Counts::new());
    beta.id = "beta";
    beta.rules = &["shared-rule"];
    let packs: [Box<dyn Pack>; 2] = [Box::new(alpha), Box::new(beta)];
    let message =
        command_error_message(run_core_command("scan", dir.path(), &env, &config, &packs))?;
    assert_eq!(
        message,
        "pack \"beta\" declares rule id \"shared-rule\" already declared by pack \"alpha\""
    );
    let mut suppressed = base_fake_pack(Counts::new());
    suppressed.suppressions = vec!["src/a.py".to_owned()];
    let packs: [Box<dyn Pack>; 1] = [Box::new(suppressed)];
    let message =
        command_error_message(run_core_command("scan", dir.path(), &env, &config, &packs))?;
    assert_eq!(
        message,
        "pack \"fake\" returned suppression file \"src/a.py\" with extension .py not in extensions"
    );
    Ok(())
}

#[test]
fn core_init_update_and_suppression_refusals() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[("src/a.fake", "alpha\n")])?;
    let config = core_config("src");
    let env = BTreeMap::new();
    let counts = counts_from(&[
        ("src/a.fake", &[("fake-alpha", 2)]),
        ("src/b.fake", &[("fake-beta", 1)]),
    ]);
    let packs: [Box<dyn Pack>; 1] = [Box::new(base_fake_pack(counts))];
    let (status, stdout, stderr) = run_core_command("init", repo.path(), &env, &config, &packs)?;
    assert_eq!(status, 0);
    assert_eq!(
        stdout,
        "wrote adoption/baseline.json: 3 violation(s) in 2 file(s)\n"
    );
    assert_eq!(stderr, "");
    let baseline_before = repo.read("adoption/baseline.json")?;
    let (status, stdout, _) = run_core_command("init", repo.path(), &env, &config, &packs)?;
    assert_eq!(status, 1);
    assert!(stdout.contains("already exists"));
    assert_eq!(repo.read("adoption/baseline.json")?, baseline_before);

    let shrunk_counts = counts_from(&[("src/a.fake", &[("fake-alpha", 1)])]);
    let shrunk_packs: [Box<dyn Pack>; 1] = [Box::new(base_fake_pack(shrunk_counts))];
    let (status, stdout, stderr) =
        run_core_command("update", repo.path(), &env, &config, &shrunk_packs)?;
    assert_eq!(status, 0);
    assert_eq!(
        stdout,
        "adoption/baseline.json: 3 -> 1 violation(s), 2 -> 1 file(s)\n"
    );
    assert_eq!(stderr, "");

    let mut suppressed = base_fake_pack(Counts::new());
    suppressed.suppressions = vec!["src/a.fake".to_owned()];
    let suppressed_packs: [Box<dyn Pack>; 1] = [Box::new(suppressed)];
    let before = repo.read("adoption/baseline.json")?;
    let (status, stdout, stderr) =
        run_core_command("update", repo.path(), &env, &config, &suppressed_packs)?;
    assert_eq!(status, 1);
    assert_eq!(stdout, "");
    assert!(stderr.contains("suppression is prohibited"));
    assert_eq!(repo.read("adoption/baseline.json")?, before);
    Ok(())
}

#[test]
fn core_init_and_update_fatal_errors_do_not_write_baseline() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[("src/a.fake", "alpha\n")])?;
    let config = core_config("src");
    let env = BTreeMap::new();
    let mut failing = base_fake_pack(Counts::new());
    failing.failure_stage = Some(FailureStage::Scan);
    failing.failure_message = "broken".to_owned();
    let packs: [Box<dyn Pack>; 1] = [Box::new(failing)];
    let message =
        command_error_message(run_core_command("init", repo.path(), &env, &config, &packs))?;
    assert_eq!(message, "broken");
    assert!(!repo.path().join("adoption/baseline.json").exists());
    let (status, stdout, _) = run_core_command("update", repo.path(), &env, &config, &packs)?;
    assert_eq!(status, 1);
    assert!(stdout.contains("does not exist"));
    assert!(!repo.path().join("adoption/baseline.json").exists());
    let good_packs: [Box<dyn Pack>; 1] = [Box::new(base_fake_pack(Counts::new()))];
    let (status, _, _) = run_core_command("init", repo.path(), &env, &config, &good_packs)?;
    assert_eq!(status, 0);
    let before = repo.read("adoption/baseline.json")?;
    let message = command_error_message(run_core_command(
        "update",
        repo.path(),
        &env,
        &config,
        &packs,
    ))?;
    assert_eq!(message, "broken");
    assert_eq!(repo.read("adoption/baseline.json")?, before);
    Ok(())
}

#[test]
fn core_adoption_scan_reports_ok_strict_new_growth_and_stale() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[("src/a.fake", "alpha\n")])?;
    let config = core_config("src");
    let env = BTreeMap::new();
    let counts = counts_from(&[
        ("src/a.fake", &[("fake-alpha", 2)]),
        ("src/b.fake", &[("fake-beta", 1)]),
    ]);
    let packs: [Box<dyn Pack>; 1] = [Box::new(base_fake_pack(counts.clone()))];
    let (status, _, _) = run_core_command("init", repo.path(), &env, &config, &packs)?;
    assert_eq!(status, 0);
    repo.commit("adopt")?;
    let (status, stdout, stderr) = run_core_command("scan", repo.path(), &env, &config, &packs)?;
    assert_eq!(status, 0);
    assert!(stdout.contains("adoption: base "));
    assert!(stdout.contains("0 changed file(s)"));
    assert!(stdout.contains("adoption: ok"));
    assert_eq!(stderr, "");

    let mut strict_pack = base_fake_pack(counts_from(&[
        ("src/a.fake", &[("fake-alpha", 2)]),
        ("src/b.fake", &[("fake-beta", 1)]),
        ("src/new.fake", &[("fake-alpha", 1)]),
    ]));
    strict_pack.ast = vec![AstDiagnostic {
        file: "src/new.fake".to_owned(),
        rule_id: "fake-alpha".to_owned(),
        message: "new violation".to_owned(),
        line: 0,
        col: 0,
        end_line: 0,
        end_col: 5,
        text: "alpha".to_owned(),
        severity: Severity::Error,
    }];
    strict_pack.diagnostics = vec![
        "src/new.fake:1: fake-alpha: strict line".to_owned(),
        "src/a.fake:1: fake-alpha: untouched".to_owned(),
    ];
    repo.write_file("src/new.fake", "alpha\n")?;
    let strict_packs: [Box<dyn Pack>; 1] = [Box::new(strict_pack)];
    let (status, stdout, stderr) =
        run_core_command("scan", repo.path(), &env, &config, &strict_packs)?;
    assert_eq!(status, 1);
    assert!(stdout.contains(
        "STRICT src/new.fake: fake-alpha x1: the file is new or changed, so no baseline allowance applies. Fix it."
    ));
    assert!(stdout.contains("error[fake-alpha]: new violation"));
    assert!(stdout.contains("┌─ src/new.fake:1:1"));
    assert!(stderr.contains("src/new.fake:1: fake-alpha: strict line"));
    assert!(!stderr.contains("src/a.fake:1: fake-alpha: untouched"));
    assert!(stderr.contains("1 error(s) found in code."));
    assert!(!stderr.contains("┌─"));
    Ok(())
}

#[test]
fn core_adoption_scan_reports_new_growth_and_stale() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[
        (
            "adoption/baseline.json",
            "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/a.fake\": {\n      \"fake-alpha\": 2\n    }\n  }\n}\n",
        ),
        ("src/a.fake", "alpha\n"),
    ])?;
    let config = core_config("src");
    let env = BTreeMap::new();
    repo.write_file(
        "adoption/baseline.json",
        "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/a.fake\": {\n      \"fake-alpha\": 1\n    }\n  }\n}\n",
    )?;
    let strict_counts = counts_from(&[("src/a.fake", &[("fake-alpha", 2)])]);
    let packs: [Box<dyn Pack>; 1] = [Box::new(base_fake_pack(strict_counts))];
    let (status, stdout, _) = run_core_command("scan", repo.path(), &env, &config, &packs)?;
    assert_eq!(status, 1);
    assert!(stdout.contains(
        "NEW    src/a.fake: fake-alpha x2, baseline allows 1. Fix it; the baseline never grows."
    ));

    repo.write_file(
        "adoption/baseline.json",
        "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/a.fake\": {\n      \"fake-alpha\": 3\n    }\n  }\n}\n",
    )?;
    let grown_counts = counts_from(&[("src/a.fake", &[("fake-alpha", 3)])]);
    let grown_packs: [Box<dyn Pack>; 1] = [Box::new(base_fake_pack(grown_counts))];
    let (status, stdout, _) = run_core_command("scan", repo.path(), &env, &config, &grown_packs)?;
    assert_eq!(status, 1);
    assert!(stdout.contains(
        "GROWTH src/a.fake: fake-alpha x3 in adoption/baseline.json, 2 at the base. The baseline can only shrink."
    ));

    repo.write_file(
        "adoption/baseline.json",
        "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/b.fake\": {\n      \"fake-beta\": 1\n    }\n  }\n}\n",
    )?;
    let stale_packs: [Box<dyn Pack>; 1] = [Box::new(base_fake_pack(Counts::new()))];
    let (status, stdout, _) = run_core_command("scan", repo.path(), &env, &config, &stale_packs)?;
    assert_eq!(status, 1);
    assert!(stdout.contains(
        "STALE  src/b.fake: fake-beta x0, baseline still lists 1. Run \"pnpm adoption:update\" and commit adoption/baseline.json."
    ));
    let (status, stdout, _) = run_core_command("update", repo.path(), &env, &config, &stale_packs)?;
    assert_eq!(status, 0);
    assert!(stdout.contains("1 -> 0 violation(s), 1 -> 0 file(s)"));
    Ok(())
}

#[test]
fn core_adoption_scan_limits_problem_files_to_fifty() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[(
        "adoption/baseline.json",
        "{\n  \"version\": 1,\n  \"violations\": {}\n}\n",
    )])?;
    let config = core_config("src");
    let env = BTreeMap::new();
    let mut entries: Vec<(String, Vec<(&str, u64)>)> = Vec::new();
    for index in 0..55 {
        entries.push((format!("src/f{index:02}.fake"), vec![("fake-alpha", 1)]));
    }
    let mut counts = Counts::new();
    for (file, rules) in &entries {
        let mut map = BTreeMap::new();
        for &(rule, count) in rules {
            map.insert(rule.to_owned(), count);
        }
        counts.insert(file.clone(), map);
        repo.write_file(file, "alpha\n")?;
    }
    let mut pack = base_fake_pack(counts);
    let mut ast = Vec::new();
    let mut diagnostics = Vec::new();
    for (file, _) in &entries {
        ast.push(AstDiagnostic {
            file: file.clone(),
            rule_id: "fake-alpha".to_owned(),
            message: "violation".to_owned(),
            line: 0,
            col: 0,
            end_line: 0,
            end_col: 5,
            text: "alpha".to_owned(),
            severity: Severity::Error,
        });
        diagnostics.push(format!("{file}:1: fake-alpha: boundary"));
    }
    pack.ast = ast;
    pack.diagnostics = diagnostics;
    let packs: [Box<dyn Pack>; 1] = [Box::new(pack)];
    let (status, stdout, stderr) = run_core_command("scan", repo.path(), &env, &config, &packs)?;
    assert_eq!(status, 1);
    assert!(stdout.contains("STRICT src/f00.fake: fake-alpha x1"));
    assert!(stdout.contains("STRICT src/f54.fake: fake-alpha x1"));
    assert!(stdout.contains("┌─ src/f00.fake:1:1"));
    assert!(stdout.contains("┌─ src/f49.fake:1:1"));
    assert!(!stdout.contains("┌─ src/f50.fake:1:1"));
    assert!(stderr.contains("src/f49.fake:1: fake-alpha: boundary"));
    assert!(!stderr.contains("src/f50.fake:1: fake-alpha: boundary"));
    assert!(stderr.contains("50 error(s) found in code."));
    Ok(())
}

#[test]
fn config_accepts_integral_float_numbers_and_rejects_other_numbers() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    fs::create_dir_all(dir.path().join("src"))?;
    let accepted = [
        r#"{"version":1.0,"sourceRoot":"src","packs":["typescript"]}"#,
        r#"{"version":1e0,"sourceRoot":"src","packs":["typescript"]}"#,
    ];
    for text in accepted {
        fs::write(dir.path().join("mimeograph.json"), text)?;
        let config = value_or_error(read_config(dir.path(), available_pack_ids()))?;
        assert_eq!(config.source_root, "src");
        assert_eq!(config.packs, vec!["typescript".to_owned()]);
    }
    let rejected = [
        r#"{"version":1.5,"sourceRoot":"src","packs":["typescript"]}"#,
        r#"{"version":-1.0,"sourceRoot":"src","packs":["typescript"]}"#,
        r#"{"version":1e30,"sourceRoot":"src","packs":["typescript"]}"#,
        r#"{"version":"1","sourceRoot":"src","packs":["typescript"]}"#,
        r#"{"version":true,"sourceRoot":"src","packs":["typescript"]}"#,
        r#"{"version":null,"sourceRoot":"src","packs":["typescript"]}"#,
    ];
    for text in rejected {
        fs::write(dir.path().join("mimeograph.json"), text)?;
        let message = failure_message(read_config(dir.path(), available_pack_ids()))?;
        assert_eq!(
            message,
            "mimeograph.json: unsupported \"version\", expected 1"
        );
    }
    Ok(())
}

#[test]
fn baseline_and_config_parse_json_numbers_without_rounding() -> Result<(), Box<dyn Error>> {
    let accepted_counts = [
        ("1", 1u64),
        ("1.0", 1),
        ("1e0", 1),
        ("10e-1", 1),
        ("9007199254740993e0", 9_007_199_254_740_993),
        ("9007199254740993", 9_007_199_254_740_993),
        ("18446744073709551615", u64::MAX),
        ("18446744073709551615.0", u64::MAX),
    ];
    for (literal, expected) in accepted_counts {
        let text = format!("{{\"version\":1,\"violations\":{{\"a.ts\":{{\"r\":{literal}}}}}}}");
        let parsed = value_or_error(parse_baseline(&text))?;
        assert_eq!(count_of(&parsed, "a.ts", "r"), expected, "{literal}");
    }
    let rejected_counts = [
        "0.0",
        "-0.0",
        "1.5",
        "1.00000000000000001",
        "18446744073709551616",
        "1e30",
        "-1",
        "\"1\"",
        "true",
        "null",
    ];
    for literal in rejected_counts {
        let text = format!("{{\"version\":1,\"violations\":{{\"a.ts\":{{\"r\":{literal}}}}}}}");
        let message = failure_message(parse_baseline(&text))?;
        assert!(
            message.contains("must be a positive integer"),
            "{literal}: {message}"
        );
    }
    let dir = tempfile::tempdir()?;
    fs::create_dir_all(dir.path().join("src"))?;
    for literal in ["1", "1.0", "1e0", "10e-1"] {
        let text =
            format!("{{\"version\":{literal},\"sourceRoot\":\"src\",\"packs\":[\"typescript\"]}}");
        fs::write(dir.path().join("mimeograph.json"), text)?;
        let config = value_or_error(read_config(dir.path(), available_pack_ids()))?;
        assert_eq!(config.source_root, "src", "{literal}");
    }
    let rejected_versions = [
        "0.0",
        "-0.0",
        "1.5",
        "1.00000000000000001",
        "18446744073709551616",
        "1e30",
        "-1",
        "\"1\"",
        "true",
        "null",
    ];
    for literal in rejected_versions {
        let config_text =
            format!("{{\"version\":{literal},\"sourceRoot\":\"src\",\"packs\":[\"typescript\"]}}");
        fs::write(dir.path().join("mimeograph.json"), config_text)?;
        let config_message = failure_message(read_config(dir.path(), available_pack_ids()))?;
        assert_eq!(
            config_message, "mimeograph.json: unsupported \"version\", expected 1",
            "{literal}"
        );
        let baseline_text = format!("{{\"version\":{literal},\"violations\":{{}}}}");
        let baseline_message = failure_message(parse_baseline(&baseline_text))?;
        assert_eq!(
            baseline_message, "adoption/baseline.json: unsupported version, expected 1",
            "{literal}"
        );
    }
    Ok(())
}

#[test]
fn baseline_accepts_integral_float_numbers_and_rejects_other_numbers() -> Result<(), Box<dyn Error>>
{
    let accepted = concat!(
        "{\n",
        "  \"version\": 1.0,\n",
        "  \"violations\": {\n",
        "    \"src/a.ts\": {\n",
        "      \"no-comments\": 2.0\n",
        "    }\n",
        "  }\n",
        "}\n"
    );
    let parsed = value_or_error(parse_baseline(accepted))?;
    assert_eq!(parsed, counts_from(&[("src/a.ts", &[("no-comments", 2)])]));
    let rejected = [
        r#"{"version":1.5,"violations":{}}"#,
        r#"{"version":-1.0,"violations":{}}"#,
        r#"{"version":1e30,"violations":{}}"#,
        r#"{"version":"1","violations":{}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":1.5}}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":-1.0}}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":1e30}}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":"1.0"}}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":0.0}}}"#,
        r#"{"version":NaN,"violations":{}}"#,
        r#"{"version":1,"violations":{"a.ts":{"r":Infinity}}}"#,
    ];
    for text in rejected {
        let message = failure_message(parse_baseline(text))?;
        assert!(
            message.starts_with("adoption/baseline.json"),
            "{message}: {text}"
        );
    }
    Ok(())
}

#[test]
fn core_adoption_scan_skips_describe_when_problem_files_are_empty() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[
        (
            "adoption/baseline.json",
            "{\n  \"version\": 1,\n  \"violations\": {}\n}\n",
        ),
        ("src/a.fake", "alpha\n"),
    ])?;
    let config = core_config("src");
    let env = BTreeMap::new();
    let mut pack = base_fake_pack(Counts::new());
    pack.describe_failure = Some("describe must not be called for empty problem files".to_owned());
    let packs: [Box<dyn Pack>; 1] = [Box::new(pack)];
    let (status, stdout, stderr) = run_core_command("scan", repo.path(), &env, &config, &packs)?;
    assert_eq!(status, 0);
    assert_eq!(stderr, "");
    assert!(stdout.ends_with("adoption: ok\n"));
    assert!(stdout.contains("baseline 0 violation(s) in 0 file(s)"));
    Ok(())
}

#[test]
fn core_scan_requires_repository_root_only_with_baseline() -> Result<(), Box<dyn Error>> {
    let repo = Repo::new(&[("src/a.fake", "alpha\n")])?;
    let config = core_config("src");
    let env = BTreeMap::new();
    let packs: [Box<dyn Pack>; 1] = [Box::new(base_fake_pack(Counts::new()))];
    let sub = repo.path().join("src/sub");
    fs::create_dir_all(&sub)?;
    let (status, _, _) = run_core_command("scan", &sub, &env, &config, &packs)?;
    assert_eq!(status, 0);
    let (status, _, _) = run_core_command("init", repo.path(), &env, &config, &packs)?;
    assert_eq!(status, 0);
    let message = command_error_message(run_core_command("scan", &sub, &env, &config, &packs))?;
    assert!(message.contains("run this from the root of the git repository"));
    let message = command_error_message(run_core_command("update", &sub, &env, &config, &packs))?;
    assert!(message.contains("run this from the root of the git repository"));
    Ok(())
}
