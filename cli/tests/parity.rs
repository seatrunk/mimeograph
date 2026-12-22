use std::error::Error;
use std::ffi::OsString;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::process::Command;

use tempfile::TempDir;

const TS_CONFIG: &str = r#"{"version":1,"sourceRoot":"src","packs":["typescript"]}"#;
const PYTHON_CONFIG: &str = r#"{"version":1,"sourceRoot":"src","packs":["python"]}"#;
const GO_CONFIG: &str = r#"{"version":1,"sourceRoot":"internal","packs":["go"]}"#;
const RUST_CONFIG: &str = r#"{"version":1,"sourceRoot":"src","packs":["rust"]}"#;
const ALL_CONFIG: &str =
    r#"{"version":1,"sourceRoot":"app_src","packs":["typescript","python","go","rust"]}"#;
const CARGO_TOML: &str = "[package]\nname = \"app\"\nversion = \"0.1.0\"\nedition = \"2024\"\n";
const GO_MOD: &str = "module example.com/app\n\ngo 1.27\n";

const TS_NO_COMMENTS_MESSAGE: &str = r#"Comments are forbidden, including shebang, in any TypeScript or JavaScript file in the repository. Rename, extract a function or write a test that documents the behavior. The only allowed exception is the complete directive `/// <reference types="package" />` or `/// <reference lib="name" />`, with no relative path."#;
const PY_NO_COMMENTS_MESSAGE: &str = "Only a `#!` shebang on line 1 and the exact line `# -*- coding: utf-8 -*-` on line 1 or 2 are accepted in Python files. Remove the comment and make the code or the test name explain the behavior; suppression comments such as `# noqa`, `# type: ignore`, `# pyright:`, `# ty:`, `# fmt:`, `# pragma` and `ast-grep-ignore` are not allowed.";
const GO_NO_COMMENTS_MESSAGE: &str = "Only `//go:build <expr>` before the package clause, `//go:embed <patterns>` directly above a var declaration and `//go:generate <cmd>` are accepted in Go files. Directives must start their own line. Remove every other comment, including doc comments, block comments, `//nolint`, `//lint:ignore`, `// +build`, `//go:linkname`, `//go:noinline`, `//go:nosplit`, `//export`, `//line` and `ast-grep-ignore`.";
const RUST_NO_COMMENTS_MESSAGE: &str = "Rust files must not contain any comment or doc attribute. Remove every line and block comment (including doc comments, `ast-grep-ignore`, `///`, `//!`, `/** ... */`, `/*! ... */`) and any `#[doc = ...]` / `#![doc = ...]` attribute, including raw `r#doc` and attributes inside `cfg_attr`; documentation belongs outside the source file.";
const RUST_PARSE_MESSAGE: &str = "Rust files must parse without parser ERROR nodes; fix the syntax error reported by the Rust parser.";

const TS_LIFECYCLE_FILES: [(&str, &str); 3] = [
    ("mimeograph.json", TS_CONFIG),
    (
        "src/legacy/comment.ts",
        "// legacy comment\nexport const a = 1;\n",
    ),
    ("src/clean.ts", "export const clean = 1;\n"),
];

const PYTHON_LIFECYCLE_FILES: [(&str, &str); 3] = [
    ("mimeograph.json", PYTHON_CONFIG),
    ("src/legacy/comment.py", "# legacy comment\nvalue = 1\n"),
    ("src/clean.py", "x = 1\n"),
];

const GO_LIFECYCLE_FILES: [(&str, &str); 4] = [
    ("mimeograph.json", GO_CONFIG),
    ("go.mod", GO_MOD),
    (
        "internal/legacy/comment.go",
        "package legacy\n\n// legacy comment\nfunc F() {}\n",
    ),
    ("internal/clean.go", "package app\n"),
];

const RUST_LIFECYCLE_FILES: [(&str, &str); 4] = [
    ("mimeograph.json", RUST_CONFIG),
    ("Cargo.toml", CARGO_TOML),
    (
        "src/legacy/comment.rs",
        "// legacy comment\npub fn f() {}\n",
    ),
    ("src/clean.rs", "pub fn clean() {}\n"),
];

const ALL_PACK_FILES: [(&str, &str); 9] = [
    ("mimeograph.json", ALL_CONFIG),
    ("go.mod", GO_MOD),
    ("Cargo.toml", CARGO_TOML),
    (
        "app_src/legacy/a.ts",
        "// legacy comment\nexport const a = 1;\n",
    ),
    ("app_src/legacy/b.py", "# legacy comment\nvalue = 1\n"),
    (
        "app_src/legacy/c.go",
        "package legacy\n\n// legacy comment\nfunc F() {}\n",
    ),
    ("app_src/legacy/d.rs", "// legacy comment\npub fn f() {}\n"),
    ("app_src/clean.ts", "export const clean = 1;\n"),
    ("outside/clean.py", "value = 1\n"),
];

const TS_SYMLINK_FILES: [(&str, &str); 3] = [
    ("mimeograph.json", TS_CONFIG),
    ("src/clean.ts", "export const clean = 1;\n"),
    (
        "assets/target.txt",
        "// ast-grep-ignore\nexport function probe(): unknown {\n  try {\n    JSON.parse(\"bad\");\n  } catch (e) {}\n  return undefined;\n}\n",
    ),
];

const PYTHON_SYMLINK_FILES: [(&str, &str); 3] = [
    ("mimeograph.json", PYTHON_CONFIG),
    ("src/clean.py", "x = 1\n"),
    ("assets/target.txt", "# ast-grep-ignore\n\"\"\"doc\"\"\"\n"),
];

const GO_SYMLINK_FILES: [(&str, &str); 4] = [
    ("mimeograph.json", GO_CONFIG),
    ("go.mod", GO_MOD),
    ("internal/clean.go", "package app\n"),
    (
        "assets/target.txt",
        "package target\n\n// ast-grep-ignore\nfunc F() {}\n",
    ),
];

const RUST_SYMLINK_FILES: [(&str, &str); 4] = [
    ("mimeograph.json", RUST_CONFIG),
    ("Cargo.toml", CARGO_TOML),
    ("src/clean.rs", "pub fn clean() {}\n"),
    (
        "assets/target.txt",
        "// ast-grep-ignore\npub fn f() { unsafe { let x = 1; } }\n",
    ),
];

const TS_SUPPRESSION_FILES: [(&str, &str); 2] = [
    ("mimeograph.json", TS_CONFIG),
    (
        "src/suppressed.ts",
        "// ast-grep-ignore\nexport const s = 1;\n",
    ),
];

const PYTHON_SUPPRESSION_FILES: [(&str, &str); 7] = [
    ("mimeograph.json", PYTHON_CONFIG),
    ("src/ast.py", "# ast-grep-ignore\nx = 1\n"),
    ("src/noqa.py", "x = 1  # noqa\n"),
    ("src/pyright.py", "x = 1  # pyright: ignore\n"),
    (
        "src/ty_assignment.py",
        "value = 1  # ty: ignore[invalid-assignment]\n",
    ),
    ("src/ty_ignore.py", "# ty: ignore\nx = 1\n"),
    ("src/type_ignore.py", "x = 1  # type: ignore\n"),
];

const GO_SUPPRESSION_FILES: [(&str, &str); 5] = [
    ("mimeograph.json", GO_CONFIG),
    ("go.mod", GO_MOD),
    (
        "internal/ast.go",
        "package app\n\n// ast-grep-ignore\nfunc A() {}\n",
    ),
    (
        "internal/nolint.go",
        "package app\n\n// nolint\nfunc B() {}\n",
    ),
    (
        "internal/lint.go",
        "package app\n\n// lint:ignore SA1000\nfunc C() {}\n",
    ),
];

const RUST_SUPPRESSION_FILES: [(&str, &str); 6] = [
    ("mimeograph.json", RUST_CONFIG),
    ("Cargo.toml", CARGO_TOML),
    ("src/comment.rs", "// ast-grep-ignore\npub fn a() {}\n"),
    ("src/allow.rs", "#[allow(dead_code)]\npub fn b() {}\n"),
    ("src/expect.rs", "#[expect(dead_code)]\npub fn c() {}\n"),
    (
        "src/cfg.rs",
        "#[cfg_attr(all(), allow(dead_code))]\npub fn d() {}\n",
    ),
];

const RUST_PARSE_FILES: [(&str, &str); 4] = [
    ("mimeograph.json", RUST_CONFIG),
    ("Cargo.toml", CARGO_TOML),
    ("src/clean.rs", "pub fn clean() {}\n"),
    ("src/broken.rs", "fn broken() {\n"),
];

#[cfg(unix)]
fn create_symlink(target: &Path, link: &Path) -> Result<bool, Box<dyn Error>> {
    std::os::unix::fs::symlink(target, link)?;
    Ok(true)
}

#[cfg(windows)]
fn create_symlink(target: &Path, link: &Path) -> Result<bool, Box<dyn Error>> {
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

fn null_device() -> &'static str {
    if cfg!(windows) { "NUL" } else { "/dev/null" }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CliOutcome {
    status: i32,
    stdout: String,
    stderr: String,
}

struct Repo {
    dir: TempDir,
}

impl Repo {
    fn new(files: &[(&str, &str)], links: &[(&str, &str)]) -> Result<Option<Self>, Box<dyn Error>> {
        let dir = tempfile::tempdir()?;
        let repo = Self { dir };
        repo.write_files(files)?;
        for &(path, target) in links {
            if !repo.link(path, target)? {
                return Ok(None);
            }
        }
        repo.git(&["init", "-q", "-b", "main"])?;
        repo.commit("base")?;
        Ok(Some(repo))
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
        for &(path, content) in files {
            self.write_file(path, content)?;
        }
        Ok(())
    }

    fn link(&self, path: &str, target: &str) -> Result<bool, Box<dyn Error>> {
        let link_path = self.path().join(path);
        if let Some(parent) = link_path.parent() {
            fs::create_dir_all(parent)?;
        }
        create_symlink(Path::new(target), &link_path)
    }

    fn git(&self, args: &[&str]) -> Result<(), Box<dyn Error>> {
        let output = Command::new("git")
            .args(args)
            .current_dir(self.path())
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_AUTHOR_NAME", "test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "test")
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "commit.gpgsign")
            .env("GIT_CONFIG_VALUE_0", "false")
            .env("GIT_CONFIG_GLOBAL", null_device())
            .env("GIT_CONFIG_SYSTEM", null_device())
            .output()?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("git {} failed: {stderr}", args.join(" ")).into());
        }
        Ok(())
    }

    fn commit(&self, message: &str) -> Result<(), Box<dyn Error>> {
        self.git(&["add", "-A"])?;
        self.git(&["commit", "-q", "-m", message])?;
        Ok(())
    }

    fn head_short(&self) -> Result<String, Box<dyn Error>> {
        let output = Command::new("git")
            .args(["rev-parse", "HEAD"])
            .current_dir(self.path())
            .env("GIT_CONFIG_GLOBAL", null_device())
            .env("GIT_CONFIG_SYSTEM", null_device())
            .output()?;
        if !output.status.success() {
            return Err("git rev-parse HEAD failed".to_owned().into());
        }
        let head = String::from_utf8(output.stdout)?;
        Ok(head.trim().chars().take(12).collect())
    }

    fn baseline(&self) -> Result<Option<String>, Box<dyn Error>> {
        match fs::read_to_string(self.path().join("adoption/baseline.json")) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn run_cli(&self, args: &[&str]) -> Result<CliOutcome, Box<dyn Error>> {
        let env = cli_env();
        let mut command = Command::new(env!("CARGO_BIN_EXE_mimeograph"));
        command.args(args).current_dir(self.path()).env_clear();
        for (key, value) in &env {
            command.env(key, value);
        }
        let output = command.output()?;
        Ok(CliOutcome {
            status: output.status.code().unwrap_or(-1),
            stdout: String::from_utf8(output.stdout)?,
            stderr: String::from_utf8(output.stderr)?,
        })
    }
}

fn cli_env() -> Vec<(OsString, OsString)> {
    let mut entries = Vec::new();
    for (key, value) in std::env::vars_os() {
        let text = key.to_string_lossy();
        if text.starts_with("GIT_")
            || text.starts_with("VITEST")
            || text == "ADOPTION_BASE"
            || text == "GITHUB_BASE_REF"
            || text == "MIMEOGRAPH_BIN"
            || text == "PATH"
            || text == "NO_COLOR"
        {
            continue;
        }
        entries.push((key, value));
    }
    if let Some(path) = std::env::var_os("PATH") {
        entries.push((OsString::from("PATH"), path));
    }
    entries.push((OsString::from("NO_COLOR"), OsString::from("1")));
    entries.push((
        OsString::from("GIT_CONFIG_GLOBAL"),
        OsString::from(null_device()),
    ));
    entries.push((
        OsString::from("GIT_CONFIG_SYSTEM"),
        OsString::from(null_device()),
    ));
    entries
}

fn baseline_text(entries: &[(&str, &[(&str, u64)])]) -> String {
    let mut text = String::from("{\n  \"version\": 1,\n  \"violations\": {");
    if entries.is_empty() {
        text.push_str("}\n}\n");
        return text;
    }
    text.push('\n');
    for (file_index, (file, rules)) in entries.iter().enumerate() {
        text.push_str("    \"");
        text.push_str(file);
        text.push_str("\": {\n");
        for (rule_index, (rule, count)) in rules.iter().enumerate() {
            text.push_str("      \"");
            text.push_str(rule);
            text.push_str("\": ");
            text.push_str(&count.to_string());
            if rule_index + 1 < rules.len() {
                text.push(',');
            }
            text.push('\n');
        }
        text.push_str("    }");
        if file_index + 1 < entries.len() {
            text.push(',');
        }
        text.push('\n');
    }
    text.push_str("  }\n}\n");
    text
}

fn comment_error(file: &str, rule: &str, message: &str, line: usize, line_text: &str) -> String {
    let carets = "^".repeat(line_text.chars().count());
    format!(
        "error[{rule}]: {message}\n  ┌─ {file}:{line}:1\n  │\n{line} │ {line_text}\n  │ {carets}\n"
    )
}

fn absolute_diagnostic(file: &str, line: usize, specifier: &str) -> String {
    format!(
        "{file}:{line}: absolute-specifier: absolute specifier \"{specifier}\" is not allowed. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside src/."
    )
}

fn check_single_rule_lifecycle(repo: &Repo, file: &str, rule: &str) -> Result<(), Box<dyn Error>> {
    let expected_baseline = baseline_text(&[(file, &[(rule, 1)])]);
    let init = repo.run_cli(&["init"])?;
    assert_eq!(init.status, 0);
    assert_eq!(
        init.stdout,
        "wrote adoption/baseline.json: 1 violation(s) in 1 file(s)\n"
    );
    assert_eq!(init.stderr, "");
    assert_eq!(repo.baseline()?, Some(expected_baseline.clone()));
    let update = repo.run_cli(&["update"])?;
    assert_eq!(update.status, 0);
    assert_eq!(
        update.stdout,
        "adoption/baseline.json: 1 -> 1 violation(s), 1 -> 1 file(s)\n"
    );
    assert_eq!(update.stderr, "");
    assert_eq!(repo.baseline()?, Some(expected_baseline.clone()));
    repo.commit("adopt")?;
    let head = repo.head_short()?;
    let scan = repo.run_cli(&["scan"])?;
    assert_eq!(scan.status, 0);
    assert_eq!(
        scan.stdout,
        format!(
            "adoption: base {head}, 0 changed file(s), baseline 1 violation(s) in 1 file(s)\nadoption: ok\n"
        )
    );
    assert_eq!(scan.stderr, "");
    assert_eq!(repo.baseline()?, Some(expected_baseline));
    Ok(())
}

fn check_symlink_case(
    label: &str,
    files: &[(&str, &str)],
    link_path: &str,
    link_target: &str,
    rule_id: &str,
    expected_stderr: &str,
) -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(files, &[(link_path, link_target)])? else {
        return Ok(());
    };
    let strict = repo.run_cli(&["scan"])?;
    assert_eq!(strict.status, 1, "{label}: strict status");
    assert_eq!(strict.stdout, "", "{label}: stdout leaked diagnostics");
    assert_eq!(strict.stderr, expected_stderr, "{label}: stderr");
    assert_eq!(repo.baseline()?, None, "{label}: strict baseline");
    let expected_baseline = baseline_text(&[(link_path, &[(rule_id, 1)])]);
    let init = repo.run_cli(&["init"])?;
    assert_eq!(init.status, 0, "{label}: init status");
    assert_eq!(
        init.stdout, "wrote adoption/baseline.json: 1 violation(s) in 1 file(s)\n",
        "{label}: init stdout"
    );
    assert_eq!(init.stderr, "", "{label}: init stderr");
    assert_eq!(
        repo.baseline()?,
        Some(expected_baseline.clone()),
        "{label}: baseline"
    );
    repo.commit("adopt symlink")?;
    let head = repo.head_short()?;
    let scan = repo.run_cli(&["scan"])?;
    assert_eq!(scan.status, 0, "{label}: adoption status");
    assert_eq!(
        scan.stdout,
        format!(
            "adoption: base {head}, 0 changed file(s), baseline 1 violation(s) in 1 file(s)\nadoption: ok\n"
        ),
        "{label}: adoption stdout"
    );
    assert_eq!(scan.stderr, "", "{label}: adoption stderr");
    assert_eq!(repo.baseline()?, Some(expected_baseline));
    Ok(())
}

fn check_outside_symlink_ignored(
    label: &str,
    files: &[(&str, &str)],
    link_path: &str,
    link_target: &str,
) -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(files, &[(link_path, link_target)])? else {
        return Ok(());
    };
    let strict = repo.run_cli(&["scan"])?;
    assert_eq!(strict.status, 0, "{label}: strict status");
    assert_eq!(strict.stdout, "", "{label}: strict stdout");
    assert_eq!(strict.stderr, "", "{label}: strict stderr");
    assert_eq!(repo.baseline()?, None, "{label}: strict baseline");
    Ok(())
}

fn expected_symlink_stderr(link_path: &str, rule_id: &str, rust_pack: bool) -> String {
    let source_root = link_path.split('/').next().unwrap_or("");
    if rust_pack {
        format!(
            "{link_path}:1: {rule_id}: symbolic links are not allowed inside {source_root}/. Move the real file or directory into {source_root}/ and use a normal path.\n"
        )
    } else {
        format!(
            "{link_path}: {rule_id}: symbolic links are not allowed inside {source_root}/. Move the real file into {source_root}/ and import it with a normal path.\n"
        )
    }
}

fn check_suppression_case(
    label: &str,
    files: &[(&str, &str)],
    expected_paths: &[&str],
) -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(files, &[])? else {
        return Ok(());
    };
    let expected_stderr = expected_paths.iter().fold(String::new(), |mut out, path| {
        out.push_str(path);
        out.push_str(
            ": suppression is prohibited: remove the ast-grep-ignore comment and fix the rule violation.\n",
        );
        out
    });
    for command in ["scan", "init"] {
        let outcome = repo.run_cli(&[command])?;
        assert_eq!(outcome.status, 1, "{label} {command}: status");
        assert_eq!(outcome.stdout, "", "{label} {command}: stdout");
        assert_eq!(outcome.stderr, expected_stderr, "{label} {command}: stderr");
        assert_eq!(repo.baseline()?, None, "{label} {command}: baseline");
    }
    Ok(())
}

#[test]
fn typescript_pack_e2e() -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(&TS_LIFECYCLE_FILES, &[])? else {
        return Ok(());
    };
    let strict = repo.run_cli(&["scan"])?;
    assert_eq!(strict.status, 1);
    assert_eq!(
        strict.stdout,
        comment_error(
            "src/legacy/comment.ts",
            "no-comments",
            TS_NO_COMMENTS_MESSAGE,
            1,
            "// legacy comment"
        )
    );
    assert_eq!(strict.stderr, "1 error(s) found in code.\n");
    check_single_rule_lifecycle(&repo, "src/legacy/comment.ts", "no-comments")
}

#[test]
fn python_pack_e2e() -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(&PYTHON_LIFECYCLE_FILES, &[])? else {
        return Ok(());
    };
    let strict = repo.run_cli(&["scan"])?;
    assert_eq!(strict.status, 1);
    assert_eq!(
        strict.stdout,
        comment_error(
            "src/legacy/comment.py",
            "py-no-comments",
            PY_NO_COMMENTS_MESSAGE,
            1,
            "# legacy comment"
        )
    );
    assert_eq!(strict.stderr, "1 error(s) found in code.\n");
    check_single_rule_lifecycle(&repo, "src/legacy/comment.py", "py-no-comments")
}

#[test]
fn go_pack_e2e() -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(&GO_LIFECYCLE_FILES, &[])? else {
        return Ok(());
    };
    let strict = repo.run_cli(&["scan"])?;
    assert_eq!(strict.status, 1);
    assert_eq!(
        strict.stdout,
        comment_error(
            "internal/legacy/comment.go",
            "go-no-comments",
            GO_NO_COMMENTS_MESSAGE,
            3,
            "// legacy comment"
        )
    );
    assert_eq!(strict.stderr, "1 error(s) found in code.\n");
    check_single_rule_lifecycle(&repo, "internal/legacy/comment.go", "go-no-comments")
}

#[test]
fn rust_pack_e2e() -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(&RUST_LIFECYCLE_FILES, &[])? else {
        return Ok(());
    };
    let strict = repo.run_cli(&["scan"])?;
    assert_eq!(strict.status, 1);
    assert_eq!(strict.stdout, "");
    assert_eq!(
        strict.stderr,
        format!("src/legacy/comment.rs:1: rs-no-comments: {RUST_NO_COMMENTS_MESSAGE}\n")
    );
    check_single_rule_lifecycle(&repo, "src/legacy/comment.rs", "rs-no-comments")
}

#[test]
fn four_pack_custom_source_root_e2e() -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(&ALL_PACK_FILES, &[])? else {
        return Ok(());
    };
    let strict = repo.run_cli(&["scan"])?;
    assert_eq!(strict.status, 1);
    assert_eq!(
        strict.stdout,
        format!(
            "{}{}{}",
            comment_error(
                "app_src/legacy/a.ts",
                "no-comments",
                TS_NO_COMMENTS_MESSAGE,
                1,
                "// legacy comment"
            ),
            comment_error(
                "app_src/legacy/b.py",
                "py-no-comments",
                PY_NO_COMMENTS_MESSAGE,
                1,
                "# legacy comment"
            ),
            comment_error(
                "app_src/legacy/c.go",
                "go-no-comments",
                GO_NO_COMMENTS_MESSAGE,
                3,
                "// legacy comment"
            )
        )
    );
    assert_eq!(
        strict.stderr,
        format!(
            "app_src/legacy/d.rs:1: rs-no-comments: {RUST_NO_COMMENTS_MESSAGE}\n1 error(s) found in code.\n1 error(s) found in code.\n1 error(s) found in code.\n"
        )
    );
    let expected_baseline = baseline_text(&[
        ("app_src/legacy/a.ts", &[("no-comments", 1)]),
        ("app_src/legacy/b.py", &[("py-no-comments", 1)]),
        ("app_src/legacy/c.go", &[("go-no-comments", 1)]),
        ("app_src/legacy/d.rs", &[("rs-no-comments", 1)]),
    ]);
    let init = repo.run_cli(&["init"])?;
    assert_eq!(init.status, 0);
    assert_eq!(
        init.stdout,
        "wrote adoption/baseline.json: 4 violation(s) in 4 file(s)\n"
    );
    assert_eq!(init.stderr, "");
    assert_eq!(repo.baseline()?, Some(expected_baseline.clone()));
    let update = repo.run_cli(&["update"])?;
    assert_eq!(update.status, 0);
    assert_eq!(
        update.stdout,
        "adoption/baseline.json: 4 -> 4 violation(s), 4 -> 4 file(s)\n"
    );
    assert_eq!(update.stderr, "");
    assert_eq!(repo.baseline()?, Some(expected_baseline.clone()));
    repo.commit("adopt all packs")?;
    let head = repo.head_short()?;
    let scan = repo.run_cli(&["scan"])?;
    assert_eq!(scan.status, 0);
    assert_eq!(
        scan.stdout,
        format!(
            "adoption: base {head}, 0 changed file(s), baseline 4 violation(s) in 4 file(s)\nadoption: ok\n"
        )
    );
    assert_eq!(scan.stderr, "");
    assert_eq!(repo.baseline()?, Some(expected_baseline));
    Ok(())
}

#[test]
fn tracked_symlinks_are_only_reported_as_symlink_rules() -> Result<(), Box<dyn Error>> {
    check_symlink_case(
        "typescript",
        &TS_SYMLINK_FILES,
        "src/link.ts",
        "../assets/target.txt",
        "symlink-in-src",
        &expected_symlink_stderr("src/link.ts", "symlink-in-src", false),
    )?;
    check_symlink_case(
        "python",
        &PYTHON_SYMLINK_FILES,
        "src/link.py",
        "../assets/target.txt",
        "py-symlink-in-src",
        &expected_symlink_stderr("src/link.py", "py-symlink-in-src", false),
    )?;
    check_symlink_case(
        "go",
        &GO_SYMLINK_FILES,
        "internal/link.go",
        "../assets/target.txt",
        "go-symlink-in-src",
        &expected_symlink_stderr("internal/link.go", "go-symlink-in-src", false),
    )?;
    check_symlink_case(
        "rust",
        &RUST_SYMLINK_FILES,
        "src/link.rs",
        "../assets/target.txt",
        "rs-symlink-in-src",
        &expected_symlink_stderr("src/link.rs", "rs-symlink-in-src", true),
    )?;
    Ok(())
}

#[test]
fn tracked_symlinks_outside_source_root_are_ignored() -> Result<(), Box<dyn Error>> {
    check_outside_symlink_ignored(
        "typescript",
        &TS_SYMLINK_FILES,
        "scripts/link.ts",
        "../assets/target.txt",
    )?;
    check_outside_symlink_ignored(
        "python",
        &PYTHON_SYMLINK_FILES,
        "scripts/link.py",
        "../assets/target.txt",
    )?;
    check_outside_symlink_ignored(
        "go",
        &GO_SYMLINK_FILES,
        "scripts/link.go",
        "../assets/target.txt",
    )?;
    check_outside_symlink_ignored(
        "rust",
        &RUST_SYMLINK_FILES,
        "scripts/link.rs",
        "../assets/target.txt",
    )?;
    Ok(())
}

#[test]
fn stale_baseline_for_symlink_outside_source_root_e2e() -> Result<(), Box<dyn Error>> {
    let baseline = baseline_text(&[("scripts/link.ts", &[("no-comments", 1)])]);
    let Some(repo) = Repo::new(
        &[
            ("mimeograph.json", TS_CONFIG),
            ("adoption/baseline.json", baseline.as_str()),
            ("src/clean.ts", "export const clean = 1;\n"),
            (
                "assets/payload.txt",
                "// forbidden\nexport const payload = 1;\n",
            ),
        ],
        &[("scripts/link.ts", "../assets/payload.txt")],
    )?
    else {
        return Ok(());
    };
    let head = repo.head_short()?;
    let stale = repo.run_cli(&["scan"])?;
    assert_eq!(stale.status, 1);
    assert_eq!(
        stale.stdout,
        format!(
            "adoption: base {head}, 0 changed file(s), baseline 1 violation(s) in 1 file(s)\nSTALE  scripts/link.ts: no-comments x0, baseline still lists 1. Run \"pnpm adoption:update\" and commit adoption/baseline.json.\n"
        )
    );
    assert_eq!(stale.stderr, "");
    let update = repo.run_cli(&["update"])?;
    assert_eq!(update.status, 0);
    assert_eq!(
        update.stdout,
        "adoption/baseline.json: 1 -> 0 violation(s), 1 -> 0 file(s)\n"
    );
    assert_eq!(update.stderr, "");
    assert_eq!(repo.baseline()?, Some(baseline_text(&[])));
    repo.commit("shrink")?;
    let shrunk_head = repo.head_short()?;
    let after = repo.run_cli(&["scan"])?;
    assert_eq!(after.status, 0);
    assert_eq!(
        after.stdout,
        format!(
            "adoption: base {shrunk_head}, 0 changed file(s), baseline 0 violation(s) in 0 file(s)\nadoption: ok\n"
        )
    );
    assert_eq!(after.stderr, "");
    Ok(())
}

#[test]
fn suppression_markers_e2e() -> Result<(), Box<dyn Error>> {
    check_suppression_case("typescript", &TS_SUPPRESSION_FILES, &["src/suppressed.ts"])?;
    check_suppression_case(
        "python",
        &PYTHON_SUPPRESSION_FILES,
        &[
            "src/ast.py",
            "src/noqa.py",
            "src/pyright.py",
            "src/ty_assignment.py",
            "src/ty_ignore.py",
            "src/type_ignore.py",
        ],
    )?;
    check_suppression_case(
        "go",
        &GO_SUPPRESSION_FILES,
        &["internal/ast.go", "internal/lint.go", "internal/nolint.go"],
    )?;
    check_suppression_case(
        "rust",
        &RUST_SUPPRESSION_FILES,
        &[
            "src/allow.rs",
            "src/cfg.rs",
            "src/comment.rs",
            "src/expect.rs",
        ],
    )?;
    Ok(())
}

#[test]
fn strict_and_new_e2e() -> Result<(), Box<dyn Error>> {
    let empty = baseline_text(&[]);
    let Some(strict_repo) = Repo::new(
        &[
            ("mimeograph.json", TS_CONFIG),
            ("adoption/baseline.json", empty.as_str()),
            ("src/clean.ts", "export const clean = 1;\n"),
        ],
        &[],
    )?
    else {
        return Ok(());
    };
    strict_repo.write_file("src/new.ts", "import \"/tmp/new.ts\";\n")?;
    let head = strict_repo.head_short()?;
    let strict = strict_repo.run_cli(&["scan"])?;
    assert_eq!(strict.status, 1);
    assert_eq!(
        strict.stdout,
        format!(
            "adoption: base {head}, 1 changed file(s), baseline 0 violation(s) in 0 file(s)\nSTRICT src/new.ts: absolute-specifier x1: the file is new or changed, so no baseline allowance applies. Fix it.\n"
        )
    );
    assert_eq!(
        strict.stderr,
        format!("{}\n", absolute_diagnostic("src/new.ts", 1, "/tmp/new.ts"))
    );
    assert_eq!(strict_repo.baseline()?, Some(empty));

    let allowed_one = baseline_text(&[("src/legacy/a.ts", &[("absolute-specifier", 1)])]);
    let two_imports = "import \"/tmp/one.ts\";\nimport \"/tmp/two.ts\";\n";
    let Some(new_repo) = Repo::new(
        &[
            ("mimeograph.json", TS_CONFIG),
            ("adoption/baseline.json", allowed_one.as_str()),
            ("src/legacy/a.ts", two_imports),
        ],
        &[],
    )?
    else {
        return Ok(());
    };
    let new_head = new_repo.head_short()?;
    let new = new_repo.run_cli(&["scan"])?;
    assert_eq!(new.status, 1);
    assert_eq!(
        new.stdout,
        format!(
            "adoption: base {new_head}, 0 changed file(s), baseline 1 violation(s) in 1 file(s)\nNEW    src/legacy/a.ts: absolute-specifier x2, baseline allows 1. Fix it; the baseline never grows.\n"
        )
    );
    assert_eq!(
        new.stderr,
        format!(
            "{}\n{}\n",
            absolute_diagnostic("src/legacy/a.ts", 1, "/tmp/one.ts"),
            absolute_diagnostic("src/legacy/a.ts", 2, "/tmp/two.ts")
        )
    );
    assert_eq!(new_repo.baseline()?, Some(allowed_one));
    Ok(())
}

#[test]
fn growth_e2e() -> Result<(), Box<dyn Error>> {
    let allowed_one = baseline_text(&[("src/legacy/a.ts", &[("absolute-specifier", 1)])]);
    let Some(repo) = Repo::new(
        &[
            ("mimeograph.json", TS_CONFIG),
            ("adoption/baseline.json", allowed_one.as_str()),
            (
                "src/legacy/a.ts",
                "import \"/tmp/one.ts\";\nimport \"/tmp/two.ts\";\n",
            ),
        ],
        &[],
    )?
    else {
        return Ok(());
    };
    let head = repo.head_short()?;
    let raised = baseline_text(&[("src/legacy/a.ts", &[("absolute-specifier", 2)])]);
    repo.write_file("adoption/baseline.json", raised.as_str())?;
    let growth = repo.run_cli(&["scan"])?;
    assert_eq!(growth.status, 1);
    assert_eq!(
        growth.stdout,
        format!(
            "adoption: base {head}, 1 changed file(s), baseline 2 violation(s) in 1 file(s)\nGROWTH src/legacy/a.ts: absolute-specifier x2 in adoption/baseline.json, 1 at the base. The baseline can only shrink.\n"
        )
    );
    assert_eq!(growth.stderr, "");
    assert_eq!(repo.baseline()?, Some(raised));
    Ok(())
}

#[test]
fn stale_and_update_e2e() -> Result<(), Box<dyn Error>> {
    let empty = baseline_text(&[]);
    let allowed_one = baseline_text(&[("src/legacy/a.ts", &[("absolute-specifier", 1)])]);
    let Some(repo) = Repo::new(
        &[
            ("mimeograph.json", TS_CONFIG),
            ("adoption/baseline.json", allowed_one.as_str()),
            ("src/legacy/a.ts", "import \"/tmp/one.ts\";\n"),
        ],
        &[],
    )?
    else {
        return Ok(());
    };
    repo.write_file("src/legacy/a.ts", "export const clean = 1;\n")?;
    let head = repo.head_short()?;
    let stale = repo.run_cli(&["scan"])?;
    assert_eq!(stale.status, 1);
    assert_eq!(
        stale.stdout,
        format!(
            "adoption: base {head}, 1 changed file(s), baseline 1 violation(s) in 1 file(s)\nSTALE  src/legacy/a.ts: absolute-specifier x0, baseline still lists 1. Run \"pnpm adoption:update\" and commit adoption/baseline.json.\n"
        )
    );
    assert_eq!(stale.stderr, "");
    let update = repo.run_cli(&["update"])?;
    assert_eq!(update.status, 0);
    assert_eq!(
        update.stdout,
        "adoption/baseline.json: 1 -> 0 violation(s), 1 -> 0 file(s)\n"
    );
    assert_eq!(update.stderr, "");
    assert_eq!(repo.baseline()?, Some(empty.clone()));
    repo.commit("shrink")?;
    let shrunk_head = repo.head_short()?;
    let after = repo.run_cli(&["scan"])?;
    assert_eq!(after.status, 0);
    assert_eq!(
        after.stdout,
        format!(
            "adoption: base {shrunk_head}, 0 changed file(s), baseline 0 violation(s) in 0 file(s)\nadoption: ok\n"
        )
    );
    assert_eq!(after.stderr, "");
    Ok(())
}

#[test]
fn usage_config_baseline_and_guard_errors_e2e() -> Result<(), Box<dyn Error>> {
    let Some(clean) = Repo::new(
        &[
            ("mimeograph.json", TS_CONFIG),
            ("src/clean.ts", "export const clean = 1;\n"),
        ],
        &[],
    )?
    else {
        return Ok(());
    };
    let empty_args: &[&str] = &[];
    let unknown_args: &[&str] = &["nope"];
    for args in [empty_args, unknown_args] {
        let outcome = clean.run_cli(args)?;
        assert_eq!(outcome.status, 2);
        assert_eq!(outcome.stdout, "usage: mimeograph scan | init | update\n");
        assert_eq!(outcome.stderr, "");
    }
    let Some(invalid_config) = Repo::new(
        &[
            (
                "mimeograph.json",
                r#"{"version":2,"sourceRoot":"src","packs":["typescript"]}"#,
            ),
            ("src/clean.ts", "export const clean = 1;\n"),
        ],
        &[],
    )?
    else {
        return Ok(());
    };
    for command in ["scan", "init", "update"] {
        let outcome = invalid_config.run_cli(&[command])?;
        assert_eq!(outcome.status, 2);
        assert_eq!(outcome.stdout, "");
        assert_eq!(
            outcome.stderr,
            "adoption: mimeograph.json: unsupported \"version\", expected 1\n"
        );
    }
    let Some(corrupt) = Repo::new(
        &[
            ("mimeograph.json", TS_CONFIG),
            ("src/clean.ts", "export const clean = 1;\n"),
            ("adoption/baseline.json", "{"),
        ],
        &[],
    )?
    else {
        return Ok(());
    };
    let corrupt_scan = corrupt.run_cli(&["scan"])?;
    assert_eq!(corrupt_scan.status, 2);
    assert_eq!(corrupt_scan.stdout, "");
    assert_eq!(
        corrupt_scan.stderr,
        "adoption: adoption/baseline.json is not valid JSON\n"
    );
    let missing_update = clean.run_cli(&["update"])?;
    assert_eq!(missing_update.status, 1);
    assert_eq!(
        missing_update.stdout,
        "adoption/baseline.json does not exist. Run \"pnpm adoption:init\" first.\n"
    );
    assert_eq!(missing_update.stderr, "");
    assert_eq!(clean.baseline()?, None);
    let first = clean.run_cli(&["init"])?;
    assert_eq!(first.status, 0);
    assert_eq!(
        first.stdout,
        "wrote adoption/baseline.json: 0 violation(s) in 0 file(s)\n"
    );
    assert_eq!(first.stderr, "");
    let baseline = clean.baseline()?;
    assert_eq!(baseline, Some(baseline_text(&[])));
    let second = clean.run_cli(&["init"])?;
    assert_eq!(second.status, 1);
    assert_eq!(
        second.stdout,
        "adoption/baseline.json already exists. It can only shrink: use \"pnpm adoption:update\".\n"
    );
    assert_eq!(second.stderr, "");
    assert_eq!(clean.baseline()?, baseline);
    Ok(())
}

#[test]
fn rust_parse_error_e2e() -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(&RUST_PARSE_FILES, &[])? else {
        return Ok(());
    };
    let expected_parse_error = format!(
        "adoption: Rust parse error (rs-parse-error) in examined files: src/broken.rs:1: rs-parse-error: {RUST_PARSE_MESSAGE}\n"
    );
    for command in ["init", "update"] {
        let outcome = repo.run_cli(&[command])?;
        assert_eq!(outcome.status, 2, "{command}");
        assert_eq!(outcome.stdout, "", "{command}");
        assert_eq!(outcome.stderr, expected_parse_error, "{command}");
        assert_eq!(repo.baseline()?, None, "{command}");
    }
    let strict = repo.run_cli(&["scan"])?;
    assert_eq!(strict.status, 1);
    assert_eq!(strict.stdout, "");
    assert_eq!(
        strict.stderr,
        format!("src/broken.rs:1: rs-parse-error: {RUST_PARSE_MESSAGE}\n")
    );
    assert_eq!(repo.baseline()?, None);
    repo.write_file("src/broken.rs", "pub fn clean() {}\n")?;
    let seeded = repo.run_cli(&["init"])?;
    assert_eq!(seeded.status, 0);
    assert_eq!(
        seeded.stdout,
        "wrote adoption/baseline.json: 0 violation(s) in 0 file(s)\n"
    );
    assert_eq!(seeded.stderr, "");
    let baseline = repo.baseline()?;
    assert_eq!(baseline, Some(baseline_text(&[])));
    repo.write_file("src/broken.rs", "fn broken() {\n")?;
    for command in ["scan", "init", "update"] {
        let outcome = repo.run_cli(&[command])?;
        assert_eq!(outcome.status, 2, "{command}");
        assert_eq!(outcome.stdout, "", "{command}");
        assert_eq!(outcome.stderr, expected_parse_error, "{command}");
        assert_eq!(repo.baseline()?, baseline, "{command}");
    }
    Ok(())
}
