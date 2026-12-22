use std::error::Error;
use std::ffi::OsString;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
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

const TS_PACK_FILES: [(&str, &str); 14] = [
    ("mimeograph.json", TS_CONFIG),
    (
        "src/legacy/a.ts",
        "// legacy comment one\nexport function parse(text: string): unknown {\n  try {\n    return JSON.parse(text);\n  } catch (e) {}\n  return undefined; // legacy comment two\n}\n",
    ),
    (
        "src/legacy/b.ts",
        "// legacy comment\nexport const b = 1;\n",
    ),
    (
        "src/app/main.ts",
        "import { y } from \"../features/y/inner.ts\";\n\nexport const z = y;\n",
    ),
    ("src/clean.ts", "export const clean = 1;\n"),
    (
        "src/features/a/index.ts",
        "import { b } from \"../b/inner.ts\";\n\nexport const a = b;\n",
    ),
    (
        "src/shared/use-feature.ts",
        "import { y } from \"#features/y\";\n\nexport const shared = y;\n",
    ),
    (
        "src/error-name.ts",
        "export function f(Error: unknown): unknown {\n  return Error;\n}\n",
    ),
    (
        "src/effects.ts",
        "export function render(): void {\n  useEffect(() => {}, []);\n}\n",
    ),
    (
        "src/hash.ts",
        "import { x } from \"#unknown/x\";\n\nexport const hash = x;\n",
    ),
    (
        "src/swallowed.ts",
        "export function probe(): unknown {\n  try {\n    JSON.parse(\"bad\");\n  } catch (e) {\n    console.log(e);\n  }\n  return undefined;\n}\n",
    ),
    ("src/escape.ts", r#"export const text = "\x41";"#),
    ("src/absolute.ts", "import \"/tmp/x.ts\";\n"),
    (
        "src/literal-import.ts",
        "export async function load(name: string): Promise<unknown> {\n  return await import(name);\n}\n",
    ),
];

const PYTHON_PACK_FILES: [(&str, &str); 10] = [
    ("mimeograph.json", PYTHON_CONFIG),
    ("src/legacy/old.py", "# one\nx = 1  # two\n"),
    ("src/bad_docstring.py", "\"module docstring\"\n"),
    (
        "src/bad_except.py",
        "try:\n    value = 1\nexcept ValueError:\n    pass\n",
    ),
    (
        "src/bad_import.py",
        "import importlib\nname = \"x\"\nimportlib.import_module(name)\n",
    ),
    ("src/bad_escape.py", r#"value = "\x41""#),
    ("src/bad_shadow.py", "Exception = 1\n"),
    (
        "src/pkg/features/alpha/bad_relative.py",
        "from ..beta import value\n",
    ),
    (
        "src/pkg/shared/bad_shared.py",
        "from pkg.features import value\n",
    ),
    ("src/clean.py", "x = 1\n"),
];

const GO_PACK_FILES: [(&str, &str); 10] = [
    ("mimeograph.json", GO_CONFIG),
    ("go.mod", GO_MOD),
    (
        "internal/bad_comment.go",
        "package app\n\n// forbidden comment\nfunc Alpha() {}\n",
    ),
    (
        "internal/bad_err.go",
        "package app\n\nfunc beta() {\n\tif err != nil {\n\t}\n}\n",
    ),
    (
        "internal/bad_import.go",
        "package app\n\nimport _ \"fmt\"\n",
    ),
    (
        "internal/bad_escape.go",
        r#"package app

var text = "\x41"
"#,
    ),
    ("internal/bad_shadow.go", "package app\n\nfunc len() {}\n"),
    (
        "internal/bad_relative.go",
        "package app\n\nimport \"./local\"\n",
    ),
    ("internal/real.go", "package app\n\nfunc gamma() {}\n"),
    ("internal/clean.go", "package app\n"),
];

const RUST_PACK_FILES: [(&str, &str); 6] = [
    ("mimeograph.json", RUST_CONFIG),
    ("Cargo.toml", CARGO_TOML),
    (
        "src/legacy/old.rs",
        r#"// legacy one
// legacy two
pub fn old() { unsafe { let x = 1; } }
pub fn esc() -> &'static str { "\x41" }
"#,
    ),
    (
        "src/panic.rs",
        "pub fn f(v: Option<u8>) -> u8 { v.unwrap() }\n",
    ),
    ("src/shadow.rs", "pub struct Result;\n"),
    ("src/clean.rs", "pub fn clean() {}\n"),
];

const LEGACY_TS_FILES: [(&str, &str); 4] = [
    ("mimeograph.json", TS_CONFIG),
    (
        "src/legacy/a.ts",
        "// legacy comment one\nexport function parse(text: string): unknown {\n  try {\n    return JSON.parse(text);\n  } catch (e) {}\n  return undefined; // legacy comment two\n}\n",
    ),
    (
        "src/legacy/b.ts",
        "// legacy comment\nexport const b = 1;\n",
    ),
    ("src/clean.ts", "export const clean = 1;\n"),
];

const ALL_PACK_FILES: [(&str, &str); 11] = [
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
        "package legacy\n\n// legacy comment\n",
    ),
    ("app_src/legacy/d.rs", "// legacy comment\npub fn f() {}\n"),
    ("app_src/clean.ts", "export const clean = 1;\n"),
    (
        "outside.ts",
        "// outside comment\nexport const outside = 1;\n",
    ),
    ("outside.py", "# outside comment\noutside = 1\n"),
    (
        "outside.go",
        "package outside\n\n// outside comment\nfunc F() {}\n",
    ),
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

const PYTHON_SUPPRESSION_FILES: [(&str, &str); 5] = [
    ("mimeograph.json", PYTHON_CONFIG),
    ("src/ast.py", "# ast-grep-ignore\nx = 1\n"),
    ("src/noqa.py", "x = 1  # noqa\n"),
    ("src/type_ignore.py", "x = 1  # type: ignore\n"),
    ("src/pyright.py", "x = 1  # pyright: ignore\n"),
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

#[cfg(windows)]
fn create_junction(source: &Path, link: &Path) -> bool {
    Command::new("cmd")
        .arg("/C")
        .arg("mklink")
        .arg("/J")
        .arg(link)
        .arg(source)
        .output()
        .is_ok_and(|output| output.status.success())
}

fn provide_repository_dir(
    repository: &Path,
    repo: &Path,
    name: &str,
) -> Result<(), Box<dyn Error>> {
    let source = repository.join(name);
    let target = repo.join(name);
    if create_symlink(&source, &target)? {
        return Ok(());
    }
    #[cfg(windows)]
    {
        if create_junction(&source, &target) {
            return Ok(());
        }
    }
    copy_tree(&source, &target)?;
    Ok(())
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ParityMode {
    Standard,
    Strict,
    Usage,
}

struct Repo {
    dir: TempDir,
}

impl Repo {
    fn new(files: &[(&str, &str)], links: &[(&str, &str)]) -> Result<Option<Self>, Box<dyn Error>> {
        let repository = repository_root()?;
        let dir = tempfile::tempdir()?;
        let repo = Self { dir };
        copy_tree(&repository.join("rules"), &repo.path().join("rules"))?;
        fs::copy(
            repository.join("sgconfig.yml"),
            repo.path().join("sgconfig.yml"),
        )?;
        provide_repository_dir(&repository, repo.path(), "tools")?;
        provide_repository_dir(&repository, repo.path(), "node_modules")?;
        repo.write_files(&[(".gitignore", "node_modules\n")])?;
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

    fn remove_file(&self, path: &str) -> Result<(), Box<dyn Error>> {
        match fs::remove_file(self.path().join(path)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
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

    fn baseline(&self) -> Result<Option<Vec<u8>>, Box<dyn Error>> {
        match fs::read(self.path().join("adoption/baseline.json")) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn run_node(
        &self,
        args: &[&str],
        env: &[(OsString, OsString)],
    ) -> Result<CliOutcome, Box<dyn Error>> {
        let script = self.path().join("tools/adoption/cli.mts");
        let script_text = script.to_str().ok_or_else(|| {
            std::io::Error::other(format!("non-UTF-8 script path: {}", script.display()))
        })?;
        let mut command = Command::new("node");
        command
            .arg("--disable-warning=ExperimentalWarning")
            .arg(script_text)
            .args(args)
            .current_dir(self.path())
            .env_clear();
        for (key, value) in env {
            command.env(key, value);
        }
        outcome_from_output(command.output()?)
    }

    fn run_rust(
        &self,
        args: &[&str],
        env: &[(OsString, OsString)],
    ) -> Result<CliOutcome, Box<dyn Error>> {
        let mut command = Command::new(env!("CARGO_BIN_EXE_mimeograph"));
        command.args(args).current_dir(self.path()).env_clear();
        for (key, value) in env {
            command.env(key, value);
        }
        outcome_from_output(command.output()?)
    }
}

struct Pair {
    node: Repo,
    rust: Repo,
    env: Vec<(OsString, OsString)>,
}

impl Pair {
    fn new(files: &[(&str, &str)], links: &[(&str, &str)]) -> Result<Option<Self>, Box<dyn Error>> {
        let Some(node) = Repo::new(files, links)? else {
            return Ok(None);
        };
        let Some(rust) = Repo::new(files, links)? else {
            return Ok(None);
        };
        let env = cli_env(&repository_root()?)?;
        Ok(Some(Self { node, rust, env }))
    }

    fn write_file(&self, path: &str, content: &str) -> Result<(), Box<dyn Error>> {
        self.node.write_file(path, content)?;
        self.rust.write_file(path, content)?;
        Ok(())
    }

    fn remove_file(&self, path: &str) -> Result<(), Box<dyn Error>> {
        self.node.remove_file(path)?;
        self.rust.remove_file(path)?;
        Ok(())
    }

    fn commit(&self, message: &str) -> Result<(), Box<dyn Error>> {
        self.node.commit(message)?;
        self.rust.commit(message)?;
        Ok(())
    }

    fn git(&self, args: &[&str]) -> Result<(), Box<dyn Error>> {
        self.node.git(args)?;
        self.rust.git(args)?;
        Ok(())
    }

    fn run(&self, args: &[&str]) -> Result<(CliOutcome, CliOutcome), Box<dyn Error>> {
        let node = self.node.run_node(args, &self.env)?;
        let rust = self.rust.run_rust(args, &self.env)?;
        Ok((node, rust))
    }

    fn run_parity(
        &self,
        label: &str,
        args: &[&str],
        mode: ParityMode,
    ) -> Result<(CliOutcome, CliOutcome), Box<dyn Error>> {
        let (node, rust) = self.run(args)?;
        let node_baseline = self.node.baseline()?;
        let rust_baseline = self.rust.baseline()?;
        assert_eq!(node_baseline, rust_baseline, "{label}: baseline mismatch");
        assert_eq!(node.status, rust.status, "{label}: exit status mismatch");
        let node_stdout = normalize_text(&node.stdout, self.node.path())?;
        let rust_stdout = normalize_text(&rust.stdout, self.rust.path())?;
        let node_stderr = normalize_text(&node.stderr, self.node.path())?;
        let rust_stderr = normalize_text(&rust.stderr, self.rust.path())?;
        match mode {
            ParityMode::Standard => {
                assert_eq!(
                    key_lines(&node_stdout),
                    key_lines(&rust_stdout),
                    "{label}: stdout key lines mismatch\nnode:\n{node_stdout}\nrust:\n{rust_stdout}"
                );
                assert_eq!(
                    key_lines(&node_stderr),
                    key_lines(&rust_stderr),
                    "{label}: stderr key lines mismatch\nnode:\n{node_stderr}\nrust:\n{rust_stderr}"
                );
            }
            ParityMode::Strict => {
                assert_eq!(
                    record_lines(&node_stderr),
                    record_lines(&rust_stderr),
                    "{label}: stderr diagnostics mismatch\nnode:\n{node_stderr}\nrust:\n{rust_stderr}"
                );
                assert_eq!(
                    summary_lines(&node_stderr),
                    summary_lines(&rust_stderr),
                    "{label}: stderr summary mismatch\nnode:\n{node_stderr}\nrust:\n{rust_stderr}"
                );
                assert_eq!(
                    sorted_human_marks(&node_stdout),
                    sorted_human_marks(&rust_stdout),
                    "{label}: stdout diagnostic marks mismatch\nnode:\n{node_stdout}\nrust:\n{rust_stdout}"
                );
            }
            ParityMode::Usage => {
                assert!(
                    node_stdout.starts_with("usage:"),
                    "{label}: node usage output: {node_stdout}"
                );
                assert!(
                    rust_stdout.starts_with("usage:"),
                    "{label}: rust usage output: {rust_stdout}"
                );
                assert_eq!(node_stderr, "", "{label}: node stderr");
                assert_eq!(rust_stderr, "", "{label}: rust stderr");
            }
        }
        Ok((node, rust))
    }

    fn baseline_text(&self) -> Result<String, Box<dyn Error>> {
        let baseline = self
            .node
            .baseline()?
            .ok_or_else(|| std::io::Error::other("missing baseline"))?;
        Ok(String::from_utf8(baseline)?)
    }
}

fn repository_root() -> Result<PathBuf, Box<dyn Error>> {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    match manifest.parent() {
        Some(parent) => Ok(parent.to_path_buf()),
        None => Err("missing repository root".to_owned().into()),
    }
}

fn copy_tree(source: &Path, target: &Path) -> Result<(), Box<dyn Error>> {
    fs::create_dir_all(target)?;
    let mut entries = Vec::new();
    for entry in fs::read_dir(source)? {
        entries.push(entry?);
    }
    for entry in entries {
        let target_path = target.join(entry.file_name());
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            copy_tree(&entry.path(), &target_path)?;
        } else if file_type.is_file() {
            fs::copy(entry.path(), target_path)?;
        }
    }
    Ok(())
}

fn cli_env(repository: &Path) -> Result<Vec<(OsString, OsString)>, Box<dyn Error>> {
    let mut entries = Vec::new();
    for (key, value) in std::env::vars_os() {
        let text = key.to_string_lossy();
        if text.starts_with("GIT_")
            || text.starts_with("VITEST")
            || text == "ADOPTION_BASE"
            || text == "GITHUB_BASE_REF"
            || text == "MIMEOGRAPH_BIN"
            || text == "PATH"
        {
            continue;
        }
        entries.push((key, value));
    }
    let original = std::env::var_os("PATH").unwrap_or_default();
    let mut paths = vec![repository.join("node_modules/.bin")];
    paths.extend(std::env::split_paths(&original));
    entries.push((OsString::from("PATH"), std::env::join_paths(paths)?));
    entries.push((OsString::from("NO_COLOR"), OsString::from("1")));
    entries.push((
        OsString::from("GIT_CONFIG_GLOBAL"),
        OsString::from(null_device()),
    ));
    entries.push((
        OsString::from("GIT_CONFIG_SYSTEM"),
        OsString::from(null_device()),
    ));
    Ok(entries)
}

fn outcome_from_output(output: std::process::Output) -> Result<CliOutcome, Box<dyn Error>> {
    Ok(CliOutcome {
        status: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8(output.stdout)?,
        stderr: String::from_utf8(output.stderr)?,
    })
}

fn normalize_text(text: &str, root: &Path) -> Result<String, Box<dyn Error>> {
    let root_text = root
        .to_str()
        .ok_or_else(|| std::io::Error::other("non-UTF-8 repository path"))?;
    let replaced = text.replace(root_text, "<REPO>");
    let lines: Vec<String> = replaced.lines().map(normalize_base_line).collect();
    Ok(lines.join("\n"))
}

fn normalize_base_line(line: &str) -> String {
    line.strip_prefix("adoption: base ")
        .and_then(|rest| rest.split_once(", "))
        .map_or_else(
            || line.to_owned(),
            |(_, tail)| format!("adoption: base <base>, {tail}"),
        )
}

fn is_record_line(line: &str) -> bool {
    let mut parts = line.split(": ");
    let Some(first) = parts.next() else {
        return false;
    };
    let Some(rule) = parts.next() else {
        return false;
    };
    if parts.next().is_none() {
        return false;
    }
    if first.is_empty()
        || first.chars().next().is_some_and(char::is_whitespace)
        || first.starts_with("error[")
        || first.starts_with("warning[")
        || first.starts_with("adoption")
    {
        return false;
    }
    if rule.is_empty() || rule.contains(' ') {
        return false;
    }
    rule.chars().all(|character| {
        character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-'
    })
}

fn key_lines(text: &str) -> Vec<String> {
    let mut lines = Vec::new();
    for line in text.lines() {
        if line.is_empty() {
            continue;
        }
        if let Some(index) = line.find("┌─ ") {
            lines.push(line[index..].to_owned());
            continue;
        }
        if line.chars().next().is_some_and(char::is_whitespace) || line.contains(" │ ") {
            continue;
        }
        if let Some(summary) = summary_line(line) {
            lines.push(summary);
            continue;
        }
        if line.starts_with("adoption: ")
            || line.starts_with("adoption/baseline.json ")
            || line.starts_with("adoption/baseline.json: ")
            || line.starts_with("wrote ")
            || line.starts_with("STRICT ")
            || line.starts_with("NEW    ")
            || line.starts_with("STALE  ")
            || line.starts_with("GROWTH ")
            || line.starts_with("error[")
            || line.starts_with("warning[")
            || line.contains("suppression is prohibited")
            || is_record_line(line)
        {
            lines.push(line.to_owned());
        }
    }
    lines.sort();
    lines
}

const SUMMARY_SUFFIX: &str = "error(s) found in code.";

fn summary_line(line: &str) -> Option<String> {
    let without_suffix = line.strip_suffix(SUMMARY_SUFFIX)?.trim_end();
    let count = without_suffix
        .rsplit(|character: char| !character.is_ascii_digit())
        .next()?;
    if count.is_empty() || !count.chars().all(|character| character.is_ascii_digit()) {
        return None;
    }
    Some(format!("{count} {SUMMARY_SUFFIX}"))
}

fn summary_lines(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = text.lines().filter_map(summary_line).collect();
    lines.sort();
    lines
}

fn record_lines(text: &str) -> Vec<String> {
    text.lines()
        .filter(|line| is_record_line(line))
        .map(str::to_owned)
        .collect()
}

fn human_marks(text: &str) -> Vec<String> {
    let mut marks = Vec::new();
    for line in text.lines() {
        if let Some(index) = line.find("┌─ ") {
            marks.push(line[index..].to_owned());
        } else if line.starts_with("error[") || line.starts_with("warning[") {
            marks.push(line.to_owned());
        }
    }
    marks
}

fn sorted_human_marks(text: &str) -> Vec<String> {
    let mut marks = human_marks(text);
    marks.sort();
    marks
}

fn assert_contains(text: &str, needle: &str, label: &str) {
    assert!(
        text.contains(needle),
        "{label}: missing {needle:?} in:\n{text}"
    );
}

fn assert_status(outcome: &CliOutcome, expected: i32, label: &str) {
    let actual = outcome.status;
    let stdout = &outcome.stdout;
    let stderr = &outcome.stderr;
    assert_eq!(
        actual, expected,
        "{label}: status\nstdout:\n{stdout}\nstderr:\n{stderr}"
    );
}

fn check_pack_lifecycle(
    label: &str,
    files: &[(&str, &str)],
    expected_rules: &[&str],
) -> Result<(), Box<dyn Error>> {
    let Some(pair) = Pair::new(files, &[])? else {
        return Ok(());
    };
    let (strict_node, _) = pair.run_parity(
        &format!("{label} strict scan"),
        &["scan"],
        ParityMode::Strict,
    )?;
    assert_eq!(strict_node.status, 1, "{label}: strict status");
    let (init_node, _) =
        pair.run_parity(&format!("{label} init"), &["init"], ParityMode::Standard)?;
    assert_status(&init_node, 0, &format!("{label} init"));
    let baseline = pair.baseline_text()?;
    for rule in expected_rules {
        assert_contains(&baseline, rule, label);
    }
    let (update_node, _) = pair.run_parity(
        &format!("{label} update"),
        &["update"],
        ParityMode::Standard,
    )?;
    assert_status(&update_node, 0, &format!("{label} update"));
    assert_eq!(
        pair.baseline_text()?,
        baseline,
        "{label}: update changed clean baseline"
    );
    pair.commit("adopt")?;
    let (scan_node, _) = pair.run_parity(
        &format!("{label} adoption scan"),
        &["scan"],
        ParityMode::Standard,
    )?;
    assert_status(&scan_node, 0, &format!("{label} adoption scan"));
    assert_contains(&scan_node.stdout, "adoption: ok", label);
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

fn check_symlink_case(
    label: &str,
    files: &[(&str, &str)],
    link_path: &str,
    link_target: &str,
    rule_id: &str,
    expected_baseline: &str,
) -> Result<(), Box<dyn Error>> {
    let links = [(link_path, link_target)];
    let Some(pair) = Pair::new(files, &links)? else {
        return Ok(());
    };
    let (strict_node, strict_rust) = pair.run_parity(
        &format!("{label} strict scan"),
        &["scan"],
        ParityMode::Strict,
    )?;
    assert_eq!(strict_node.status, 1, "{label}: strict status");
    assert_eq!(strict_rust.status, 1, "{label}: strict status");
    for outcome in [&strict_node, &strict_rust] {
        assert!(
            !outcome.stdout.contains("suppression is prohibited")
                && !outcome.stderr.contains("suppression is prohibited"),
            "{label}: symlink target suppression leaked"
        );
    }
    assert_eq!(strict_rust.stdout, "", "{label}: stdout leaked diagnostics");
    assert_eq!(
        strict_rust.stderr,
        expected_symlink_stderr(link_path, rule_id, label == "rust"),
        "{label}: stderr"
    );
    let (init_node, _) =
        pair.run_parity(&format!("{label} init"), &["init"], ParityMode::Standard)?;
    assert_eq!(init_node.status, 0, "{label}: init status");
    let baseline = pair.baseline_text()?;
    assert_eq!(baseline, expected_baseline, "{label}: baseline");
    assert_contains(&baseline, rule_id, label);
    pair.commit("adopt symlink")?;
    let (scan_node, _) = pair.run_parity(
        &format!("{label} adoption scan"),
        &["scan"],
        ParityMode::Standard,
    )?;
    assert_eq!(scan_node.status, 0, "{label}: adoption status");
    assert_contains(&scan_node.stdout, "adoption: ok", label);
    Ok(())
}

fn check_suppression_case(
    label: &str,
    files: &[(&str, &str)],
    expected_paths: &[&str],
) -> Result<(), Box<dyn Error>> {
    let Some(pair) = Pair::new(files, &[])? else {
        return Ok(());
    };
    for command in ["scan", "init"] {
        let (node, rust) = pair.run_parity(
            &format!("{label} {command}"),
            &[command],
            ParityMode::Standard,
        )?;
        assert_eq!(node.status, 1, "{label} {command}: node status");
        assert_eq!(rust.status, 1, "{label} {command}: rust status");
        for path in expected_paths {
            assert_contains(
                &node.stderr,
                &format!("{path}: suppression is prohibited"),
                label,
            );
            assert_contains(
                &rust.stderr,
                &format!("{path}: suppression is prohibited"),
                label,
            );
        }
        assert!(
            pair.node.baseline()?.is_none(),
            "{label}: node baseline exists"
        );
        assert!(
            pair.rust.baseline()?.is_none(),
            "{label}: rust baseline exists"
        );
    }
    Ok(())
}

#[test]
fn typescript_pack_parity() -> Result<(), Box<dyn Error>> {
    let rules = [
        "no-comments",
        "no-swallowed-catch",
        "feature-public-api-only",
        "feature-no-parent-import",
        "shared-no-features",
        "no-shadow-native-error",
        "no-use-effect",
        "import-hash-specifier",
        "import-literal-specifier",
        "string-no-hex-unicode-escape",
        "absolute-specifier",
    ];
    check_pack_lifecycle("typescript", &TS_PACK_FILES, &rules)
}

#[test]
fn python_pack_parity() -> Result<(), Box<dyn Error>> {
    let rules = [
        "py-no-comments",
        "py-no-docstrings",
        "py-no-swallowed-except",
        "py-import-literal",
        "py-string-escape",
        "py-no-shadow-builtin-exception",
        "py-feature-boundaries",
        "py-shared-boundaries",
    ];
    check_pack_lifecycle("python", &PYTHON_PACK_FILES, &rules)
}

#[test]
fn go_pack_parity() -> Result<(), Box<dyn Error>> {
    let rules = [
        "go-no-comments",
        "go-no-swallowed-err",
        "go-import-allow",
        "go-string-escape",
        "go-no-shadow-predeclared",
        "go-feature-boundaries",
    ];
    check_pack_lifecycle("go", &GO_PACK_FILES, &rules)
}

#[test]
fn rust_pack_parity() -> Result<(), Box<dyn Error>> {
    let rules = [
        "rs-no-comments",
        "rs-no-unsafe",
        "rs-string-escape",
        "rs-no-panic-or-swallowed-err",
        "rs-no-shadow-prelude",
    ];
    check_pack_lifecycle("rust", &RUST_PACK_FILES, &rules)
}

#[test]
fn four_pack_custom_source_root_parity() -> Result<(), Box<dyn Error>> {
    let Some(pair) = Pair::new(&ALL_PACK_FILES, &[])? else {
        return Ok(());
    };
    let (strict_node, _) =
        pair.run_parity("all packs strict scan", &["scan"], ParityMode::Strict)?;
    assert_status(&strict_node, 1, "all packs strict scan");
    let (init_node, _) = pair.run_parity("all packs init", &["init"], ParityMode::Standard)?;
    assert_status(&init_node, 0, "all packs init");
    let baseline = pair.baseline_text()?;
    for expected in [
        "app_src/legacy/a.ts",
        "app_src/legacy/b.py",
        "app_src/legacy/c.go",
        "app_src/legacy/d.rs",
        "outside.ts",
        "outside.py",
        "outside.go",
    ] {
        assert_contains(&baseline, expected, "all packs");
    }
    let (update_node, _) =
        pair.run_parity("all packs update", &["update"], ParityMode::Standard)?;
    assert_status(&update_node, 0, "all packs update");
    pair.commit("adopt all packs")?;
    let (scan_node, _) = pair.run_parity("all packs scan", &["scan"], ParityMode::Standard)?;
    assert_status(&scan_node, 0, "all packs scan");
    assert_contains(&scan_node.stdout, "adoption: ok", "all packs");
    Ok(())
}

#[test]
fn tracked_symlinks_are_only_reported_as_symlink_rules() -> Result<(), Box<dyn Error>> {
    let ts_baseline = "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/link\": {\n      \"symlink-in-src\": 1\n    }\n  }\n}\n";
    check_symlink_case(
        "typescript",
        &TS_SYMLINK_FILES,
        "src/link",
        "../assets/target.txt",
        "symlink-in-src",
        ts_baseline,
    )?;
    let python_baseline = "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/link\": {\n      \"py-symlink-in-src\": 1\n    }\n  }\n}\n";
    check_symlink_case(
        "python",
        &PYTHON_SYMLINK_FILES,
        "src/link",
        "../assets/target.txt",
        "py-symlink-in-src",
        python_baseline,
    )?;
    let go_baseline = "{\n  \"version\": 1,\n  \"violations\": {\n    \"internal/link\": {\n      \"go-symlink-in-src\": 1\n    }\n  }\n}\n";
    check_symlink_case(
        "go",
        &GO_SYMLINK_FILES,
        "internal/link",
        "../assets/target.txt",
        "go-symlink-in-src",
        go_baseline,
    )?;
    let rust_baseline = "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/link\": {\n      \"rs-symlink-in-src\": 1\n    }\n  }\n}\n";
    check_symlink_case(
        "rust",
        &RUST_SYMLINK_FILES,
        "src/link",
        "../assets/target.txt",
        "rs-symlink-in-src",
        rust_baseline,
    )?;
    Ok(())
}

#[test]
fn suppression_markers_parity() -> Result<(), Box<dyn Error>> {
    check_suppression_case("typescript", &TS_SUPPRESSION_FILES, &["src/suppressed.ts"])?;
    check_suppression_case(
        "python",
        &PYTHON_SUPPRESSION_FILES,
        &[
            "src/ast.py",
            "src/noqa.py",
            "src/type_ignore.py",
            "src/pyright.py",
        ],
    )?;
    check_suppression_case(
        "go",
        &GO_SUPPRESSION_FILES,
        &["internal/ast.go", "internal/nolint.go", "internal/lint.go"],
    )?;
    check_suppression_case(
        "rust",
        &RUST_SUPPRESSION_FILES,
        &[
            "src/comment.rs",
            "src/allow.rs",
            "src/expect.rs",
            "src/cfg.rs",
        ],
    )?;
    Ok(())
}

#[test]
fn growth_strict_new_stale_parity() -> Result<(), Box<dyn Error>> {
    let Some(pair) = Pair::new(&LEGACY_TS_FILES, &[])? else {
        return Ok(());
    };
    let (init_node, _) = pair.run_parity("states init", &["init"], ParityMode::Standard)?;
    assert_status(&init_node, 0, "states init");
    let original_baseline = pair.baseline_text()?;
    pair.commit("adopt")?;
    pair.git(&["switch", "-q", "-c", "work"])?;
    pair.write_file("src/new.ts", "// nope\nexport const n = 1;\n")?;
    let (strict_node, _) = pair.run_parity("states strict", &["scan"], ParityMode::Standard)?;
    assert_status(&strict_node, 1, "states strict");
    assert_contains(
        &strict_node.stdout,
        "STRICT src/new.ts: no-comments x1",
        "states strict",
    );
    assert_eq!(pair.baseline_text()?, original_baseline);
    pair.remove_file("src/new.ts")?;
    let lowered = original_baseline.replace("\"no-comments\": 2", "\"no-comments\": 1");
    pair.write_file("adoption/baseline.json", &lowered)?;
    let (new_node, _) = pair.run_parity("states new", &["scan"], ParityMode::Standard)?;
    assert_eq!(new_node.status, 1);
    assert_contains(
        &new_node.stdout,
        "NEW    src/legacy/a.ts: no-comments x2, baseline allows 1",
        "states new",
    );
    pair.write_file("adoption/baseline.json", &original_baseline)?;
    let raised = original_baseline.replace("\"no-comments\": 1", "\"no-comments\": 2");
    pair.write_file("adoption/baseline.json", &raised)?;
    pair.write_file("src/legacy/b.ts", "// one\n// two\nexport const b = 1;\n")?;
    let (growth_node, _) = pair.run_parity("states growth", &["scan"], ParityMode::Standard)?;
    assert_eq!(growth_node.status, 1);
    assert_contains(
        &growth_node.stdout,
        "GROWTH src/legacy/b.ts: no-comments x2 in adoption/baseline.json, 1 at the base",
        "states growth",
    );
    pair.write_file("adoption/baseline.json", &original_baseline)?;
    pair.write_file(
        "src/legacy/b.ts",
        "// legacy comment\nexport const b = 1;\n",
    )?;
    pair.write_file(
        "src/legacy/a.ts",
        "export function parse(text: string): unknown {\n  return JSON.parse(text);\n}\n",
    )?;
    let (stale_node, _) = pair.run_parity("states stale", &["scan"], ParityMode::Standard)?;
    assert_eq!(stale_node.status, 1);
    assert_contains(
        &stale_node.stdout,
        "STALE  src/legacy/a.ts: no-comments",
        "states stale",
    );
    let (update_node, _) = pair.run_parity("states update", &["update"], ParityMode::Standard)?;
    assert_eq!(update_node.status, 0);
    let updated_baseline = pair.baseline_text()?;
    assert!(
        !updated_baseline.contains("src/legacy/a.ts"),
        "stale entry was not removed: {updated_baseline}"
    );
    let (ok_node, _) = pair.run_parity("states after update", &["scan"], ParityMode::Standard)?;
    assert_eq!(ok_node.status, 0);
    assert_contains(&ok_node.stdout, "adoption: ok", "states after update");
    Ok(())
}

#[test]
fn usage_and_config_and_baseline_errors_parity() -> Result<(), Box<dyn Error>> {
    let clean = [
        ("mimeograph.json", TS_CONFIG),
        ("src/clean.ts", "export const clean = 1;\n"),
    ];
    let Some(pair) = Pair::new(&clean, &[])? else {
        return Ok(());
    };
    let arg_sets: [&[&str]; 2] = [&[], &["nope"]];
    for args in arg_sets {
        let (node, rust) = pair.run_parity("usage", args, ParityMode::Usage)?;
        assert_eq!(node.status, 2);
        assert_eq!(rust.status, 2);
    }
    let invalid_config = [
        (
            "mimeograph.json",
            r#"{"version":2,"sourceRoot":"src","packs":["typescript"]}"#,
        ),
        ("src/clean.ts", "export const clean = 1;\n"),
    ];
    let Some(pair) = Pair::new(&invalid_config, &[])? else {
        return Ok(());
    };
    for command in ["scan", "init", "update"] {
        let (node, _) = pair.run_parity(
            &format!("invalid config {command}"),
            &[command],
            ParityMode::Standard,
        )?;
        assert_eq!(node.status, 2);
        assert_contains(
            &node.stderr,
            "adoption: mimeograph.json: unsupported \"version\", expected 1",
            "invalid config",
        );
    }
    let corrupt = [
        ("mimeograph.json", TS_CONFIG),
        ("src/clean.ts", "export const clean = 1;\n"),
        ("adoption/baseline.json", "{"),
    ];
    let Some(pair) = Pair::new(&corrupt, &[])? else {
        return Ok(());
    };
    let (node, _) = pair.run_parity("invalid baseline", &["scan"], ParityMode::Standard)?;
    assert_eq!(node.status, 2);
    assert_contains(
        &node.stderr,
        "adoption: adoption/baseline.json is not valid JSON",
        "invalid baseline",
    );
    Ok(())
}

#[test]
fn init_and_update_baseline_guards_parity() -> Result<(), Box<dyn Error>> {
    let Some(pair) = Pair::new(&LEGACY_TS_FILES, &[])? else {
        return Ok(());
    };
    let (first, first_rust) = pair.run_parity("init first", &["init"], ParityMode::Standard)?;
    assert_status(&first, 0, "init first");
    assert_status(&first_rust, 0, "init first rust");
    let baseline = pair.baseline_text()?;
    let (second, second_rust) =
        pair.run_parity("init existing", &["init"], ParityMode::Standard)?;
    assert_status(&second, 1, "init existing");
    assert_status(&second_rust, 1, "init existing rust");
    let existing =
        "adoption/baseline.json already exists. It can only shrink: use \"pnpm adoption:update\".";
    assert_contains(&second.stdout, existing, "init existing");
    assert_contains(&second_rust.stdout, existing, "init existing rust");
    assert_eq!(pair.baseline_text()?, baseline);
    let Some(missing) = Pair::new(&LEGACY_TS_FILES, &[])? else {
        return Ok(());
    };
    let (node, rust) = missing.run_parity("update missing", &["update"], ParityMode::Standard)?;
    assert_status(&node, 1, "update missing");
    assert_status(&rust, 1, "update missing rust");
    let absent = "adoption/baseline.json does not exist. Run \"pnpm adoption:init\" first.";
    assert_contains(&node.stdout, absent, "update missing");
    assert_contains(&rust.stdout, absent, "update missing rust");
    assert!(
        missing.node.baseline()?.is_none(),
        "missing update node baseline exists"
    );
    assert!(
        missing.rust.baseline()?.is_none(),
        "missing update rust baseline exists"
    );
    Ok(())
}

#[test]
fn rust_parse_error_adoption_and_strict_parity() -> Result<(), Box<dyn Error>> {
    let Some(pair) = Pair::new(&RUST_PARSE_FILES, &[])? else {
        return Ok(());
    };
    for command in ["init", "update"] {
        let (node, _) = pair.run_parity(
            &format!("parse {command}"),
            &[command],
            ParityMode::Standard,
        )?;
        assert_eq!(node.status, 2);
        assert_contains(&node.stderr, "Rust parse error (rs-parse-error)", "parse");
        assert_contains(&node.stderr, "src/broken.rs:1: rs-parse-error: ", "parse");
        assert!(
            pair.node.baseline()?.is_none(),
            "parse {command}: node baseline exists"
        );
        assert!(
            pair.rust.baseline()?.is_none(),
            "parse {command}: rust baseline exists"
        );
    }
    let (strict_node, strict_rust) =
        pair.run_parity("parse strict", &["scan"], ParityMode::Strict)?;
    assert_eq!(strict_node.status, 1);
    assert_eq!(strict_rust.status, 1);
    assert_contains(
        &strict_node.stderr,
        "src/broken.rs:1: rs-parse-error: ",
        "parse strict",
    );
    assert!(
        pair.node.baseline()?.is_none(),
        "parse strict: node baseline exists"
    );
    assert!(
        pair.rust.baseline()?.is_none(),
        "parse strict: rust baseline exists"
    );
    pair.write_file("src/broken.rs", "pub fn clean() {}\n")?;
    let (seeded, _) = pair.run_parity("parse seed", &["init"], ParityMode::Standard)?;
    assert_eq!(seeded.status, 0);
    let baseline = pair.baseline_text()?;
    pair.write_file("src/broken.rs", "fn broken() {\n")?;
    for command in ["scan", "init", "update"] {
        let (node, _) = pair.run_parity(
            &format!("parse with baseline {command}"),
            &[command],
            ParityMode::Standard,
        )?;
        assert_eq!(node.status, 2);
        assert_contains(&node.stderr, "Rust parse error (rs-parse-error)", "parse");
        assert_contains(&node.stderr, "src/broken.rs:1: rs-parse-error: ", "parse");
        assert_eq!(pair.baseline_text()?, baseline);
    }
    Ok(())
}

fn check_rust_script_symlink_case(
    label: &str,
    files: &[(&str, &str)],
    link_path: &str,
    rule_id: &str,
    expected_baseline: &str,
) -> Result<(), Box<dyn Error>> {
    let Some(repo) = Repo::new(files, &[(link_path, "../assets/target.txt")])? else {
        return Ok(());
    };
    let env = cli_env(&repository_root()?)?;
    let strict = repo.run_rust(&["scan"], &env)?;
    assert_status(&strict, 1, label);
    assert!(
        !strict.stdout.contains("suppression is prohibited")
            && !strict.stderr.contains("suppression is prohibited"),
        "{label}: symlink target suppression leaked"
    );
    assert_eq!(strict.stdout, "", "{label}: stdout leaked diagnostics");
    assert_eq!(
        strict.stderr,
        expected_symlink_stderr(link_path, rule_id, label == "rust"),
        "{label}: stderr"
    );
    let init = repo.run_rust(&["init"], &env)?;
    assert_status(&init, 0, label);
    let baseline = repo
        .baseline()?
        .ok_or_else(|| std::io::Error::other("missing rust baseline"))?;
    let baseline = String::from_utf8(baseline)?;
    assert_eq!(baseline, expected_baseline, "{label}: baseline");
    assert_contains(&baseline, rule_id, label);
    Ok(())
}

#[test]
fn rust_skips_script_symlink_targets_with_violations_and_suppressions() -> Result<(), Box<dyn Error>>
{
    check_rust_script_symlink_case(
        "typescript",
        &TS_SYMLINK_FILES,
        "src/link.ts",
        "symlink-in-src",
        "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/link.ts\": {\n      \"symlink-in-src\": 1\n    }\n  }\n}\n",
    )?;
    check_rust_script_symlink_case(
        "python",
        &PYTHON_SYMLINK_FILES,
        "src/link.py",
        "py-symlink-in-src",
        "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/link.py\": {\n      \"py-symlink-in-src\": 1\n    }\n  }\n}\n",
    )?;
    check_rust_script_symlink_case(
        "go",
        &GO_SYMLINK_FILES,
        "internal/link.go",
        "go-symlink-in-src",
        "{\n  \"version\": 1,\n  \"violations\": {\n    \"internal/link.go\": {\n      \"go-symlink-in-src\": 1\n    }\n  }\n}\n",
    )?;
    check_rust_script_symlink_case(
        "rust",
        &RUST_SYMLINK_FILES,
        "src/link.rs",
        "rs-symlink-in-src",
        "{\n  \"version\": 1,\n  \"violations\": {\n    \"src/link.rs\": {\n      \"rs-symlink-in-src\": 1\n    }\n  }\n}\n",
    )?;
    Ok(())
}

#[test]
fn strict_human_marks_reject_extra_and_duplicate_diagnostics() {
    let node_stdout = "error[no-comments]: forbidden comment\n  ┌─ src/a.ts:1:1\n";
    let rust_stdout = "error[no-comments]: forbidden comment\n  ┌─ src/a.ts:1:1\n";
    let extra_stdout = "error[no-comments]: forbidden comment\n  ┌─ src/a.ts:1:1\nerror[no-swallowed-catch]: catch\n  ┌─ src/a.ts:5:5\n";
    let duplicate_stdout = "error[no-comments]: forbidden comment\n  ┌─ src/a.ts:1:1\nerror[no-comments]: forbidden comment\n  ┌─ src/a.ts:1:1\n";
    assert_eq!(
        sorted_human_marks(node_stdout),
        sorted_human_marks(rust_stdout)
    );
    assert_ne!(
        sorted_human_marks(node_stdout),
        sorted_human_marks(extra_stdout)
    );
    assert_ne!(
        sorted_human_marks(node_stdout),
        sorted_human_marks(duplicate_stdout)
    );
}

#[test]
fn strict_summary_lines_reject_count_presence_and_duplicate_differences() {
    let node_stderr = "Error: 2 error(s) found in code.\nHelp: Scan succeeded and found error level diagnostics in the codebase.\n";
    let rust_stderr = "2 error(s) found in code.\n";
    assert_eq!(summary_lines(node_stderr), summary_lines(rust_stderr));
    assert_ne!(
        summary_lines(node_stderr),
        summary_lines("3 error(s) found in code.\n")
    );
    assert_ne!(summary_lines(node_stderr), summary_lines(""));
    assert_ne!(
        summary_lines(node_stderr),
        summary_lines("2 error(s) found in code.\n2 error(s) found in code.\n")
    );
}

#[test]
fn standard_key_lines_keep_baseline_guards_and_summary_differences() {
    let existing = "adoption/baseline.json already exists. It can only shrink: use \"pnpm adoption:update\".\n";
    let missing = "adoption/baseline.json does not exist. Run \"pnpm adoption:init\" first.\n";
    assert_eq!(key_lines(existing), vec![existing.trim_end().to_owned()]);
    assert_eq!(key_lines(missing), vec![missing.trim_end().to_owned()]);
    assert_ne!(key_lines(existing), key_lines(""));
    assert_ne!(key_lines(existing), key_lines(missing));
    let updated = "adoption/baseline.json: 3 -> 2 violation(s), 2 -> 2 file(s)\n";
    assert_eq!(key_lines(updated), vec![updated.trim_end().to_owned()]);
    let node = "Error: 2 error(s) found in code.\nHelp: Scan succeeded and found error level diagnostics in the codebase.\n";
    let rust = "2 error(s) found in code.\n";
    assert_eq!(key_lines(node), key_lines(rust));
    assert_ne!(key_lines(node), key_lines("3 error(s) found in code.\n"));
}
