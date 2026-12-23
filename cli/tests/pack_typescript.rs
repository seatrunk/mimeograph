use std::error::Error;
use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use mimeograph::core::baseline::{count_of, total};
use mimeograph::core::error::Outcome;
use mimeograph::core::output::Severity;
use mimeograph::packs::Pack as PackTrait;
use mimeograph::packs::typescript::Pack;
use mimeograph::packs::{PackContext, ScanMode, ScanResult};

fn value_or_error<T>(outcome: Outcome<T>) -> Result<T, Box<dyn Error>> {
    match outcome {
        Outcome::Value(value) => Ok(value),
        Outcome::Failure(error) => Err(Box::new(error)),
    }
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().copied().map(str::to_owned).collect()
}

fn symlink_diagnostic(file: &str) -> String {
    format!(
        "{file}: symlink-in-src: symbolic links are not allowed inside src/. Move the real file into src/ and import it with a normal path."
    )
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

fn require_symlink(target: &Path, link: &Path) -> Result<bool, Box<dyn Error>> {
    let created = make_symlink(target, link)?;
    if cfg!(target_os = "linux") {
        assert!(created, "symlink {} was not created", link.display());
    }
    Ok(created)
}

fn write_file(root: &Path, relative: &str, content: &str) -> Result<(), Box<dyn Error>> {
    let path = root.join(relative);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, content)?;
    Ok(())
}

fn make_context(
    root: &Path,
    source_root: &str,
    files: Option<Vec<String>>,
    paths: Option<Vec<String>>,
    mode: ScanMode,
) -> PackContext {
    PackContext {
        root: root.to_path_buf(),
        source_root: source_root.to_owned(),
        files,
        paths,
        mode,
    }
}

fn run_scan(
    root: &Path,
    source_root: &str,
    files: Option<Vec<String>>,
    paths: Option<Vec<String>>,
    mode: ScanMode,
) -> Result<ScanResult, Box<dyn Error>> {
    let ctx = make_context(root, source_root, files, paths, mode);
    value_or_error(Pack.scan(&ctx))
}

fn output_parts(output: &Output) -> Result<(i32, String, String), Box<dyn Error>> {
    let status = output.status.code().unwrap_or(-1);
    let stdout = String::from_utf8(output.stdout.clone())?;
    let stderr = String::from_utf8(output.stderr.clone())?;
    Ok((status, stdout, stderr))
}

fn filtered_path() -> Result<std::ffi::OsString, Box<dyn Error>> {
    let path = std::env::var_os("PATH").ok_or_else(|| std::io::Error::other("PATH is not set"))?;
    let mut entries = Vec::new();
    for entry in std::env::split_paths(&path) {
        let text = entry.to_string_lossy();
        if text.contains("node") || text.contains("ast-grep") {
            continue;
        }
        entries.push(entry);
    }
    Ok(std::env::join_paths(entries)?)
}

fn run_binary(cwd: &Path, path: &std::ffi::OsStr) -> Result<Output, Box<dyn Error>> {
    let output = Command::new(env!("CARGO_BIN_EXE_mimeograph"))
        .arg("scan")
        .current_dir(cwd)
        .env("PATH", path)
        .env_remove("ADOPTION_BASE")
        .env_remove("GITHUB_BASE_REF")
        .env("NO_COLOR", "1")
        .output()?;
    Ok(output)
}

fn write_yaml_rule_fixtures(root: &tempfile::TempDir) -> Result<(), Box<dyn Error>> {
    write_file(
        root.path(),
        "src/shared/use-feature.ts",
        "import { y } from \"#features/y\";\n\nexport const shared = y;\n",
    )?;
    write_file(
        root.path(),
        "src/features/a/index.ts",
        "import { b } from \"../b/inner.ts\";\n\nexport const a = b;\n",
    )?;
    write_file(
        root.path(),
        "src/comment.ts",
        "// nope\nexport const c = 1;\n",
    )?;
    write_file(
        root.path(),
        "src/error-name.ts",
        "export function f(Error: unknown): unknown {\n  return Error;\n}\n",
    )?;
    write_file(
        root.path(),
        "src/effects.ts",
        "export function render(): void {\n  useEffect(() => {}, []);\n}\n",
    )?;
    write_file(
        root.path(),
        "src/hash.ts",
        "import { x } from \"#unknown/x\";\n\nexport const hash = x;\n",
    )?;
    write_file(
        root.path(),
        "src/app/main.ts",
        "import { y } from \"../features/y/inner.ts\";\n\nexport const z = y;\n",
    )?;
    write_file(
        root.path(),
        "src/swallowed.ts",
        r#"export function probe(): unknown {
  try {
    JSON.parse("bad");
  } catch (e) {
    console.log(e);
  }
  return undefined;
}
"#,
    )?;
    write_file(
        root.path(),
        "src/catch-direct.ts",
        r#"export function probe(): string {
  try {
    return JSON.parse("bad");
  } catch (e) {
    return e.message;
  }
}
"#,
    )?;
    write_file(
        root.path(),
        "src/literal-import.ts",
        "export async function load(name: string): Promise<unknown> {\n  return await import(name);\n}\n",
    )?;
    write_file(
        root.path(),
        "src/escape.ts",
        "export const text = \"\\x41\";\n",
    )?;
    Ok(())
}

#[test]
fn yaml_rules_cover_all_eleven_cases() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    write_yaml_rule_fixtures(&root)?;
    let files = strings(&[
        "src/shared/use-feature.ts",
        "src/features/a/index.ts",
        "src/comment.ts",
        "src/error-name.ts",
        "src/effects.ts",
        "src/hash.ts",
        "src/app/main.ts",
        "src/swallowed.ts",
        "src/catch-direct.ts",
        "src/literal-import.ts",
        "src/escape.ts",
    ]);
    let result = run_scan(
        root.path(),
        "src",
        Some(files),
        Some(Vec::new()),
        ScanMode::Adoption,
    )?;
    let expected = [
        ("src/shared/use-feature.ts", "shared-no-features"),
        ("src/features/a/index.ts", "feature-no-parent-import"),
        ("src/comment.ts", "no-comments"),
        ("src/error-name.ts", "no-shadow-native-error"),
        ("src/effects.ts", "no-use-effect"),
        ("src/hash.ts", "import-hash-specifier"),
        ("src/app/main.ts", "feature-public-api-only"),
        ("src/swallowed.ts", "no-swallowed-catch"),
        ("src/catch-direct.ts", "catch-direct-propagation"),
        ("src/literal-import.ts", "import-literal-specifier"),
        ("src/escape.ts", "string-no-hex-unicode-escape"),
    ];
    for (file, rule) in expected {
        assert_eq!(count_of(&result.counts, file, rule), 1, "{file} {rule}");
    }
    assert_eq!(total(&result.counts), 11);
    assert_eq!(result.diagnostics, Vec::<String>::new());
    assert_eq!(result.unchecked_files, Vec::<String>::new());
    Ok(())
}

#[test]
fn boundary_and_symlink_rules_cover_all_five_cases() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    write_file(
        root.path(),
        "src/backslash.ts",
        r#"export const a = 1;
export const b = 2;
import ".\\x.ts";
"#,
    )?;
    write_file(root.path(), "src/absolute.ts", "import \"/tmp/x.ts\";\n")?;
    write_file(
        root.path(),
        "src/url.ts",
        "import \"https://example.test/x.ts\";\n",
    )?;
    write_file(root.path(), "src/node-builtin.ts", "import \"node:fs\";\n")?;
    write_file(root.path(), "src/inside.ts", "import \"./helper.ts\";\n")?;
    write_file(
        root.path(),
        "src/outside.ts",
        "import \"../outside/clean.ts\";\n",
    )?;
    write_file(root.path(), "outside/clean.ts", "export const clean = 1;\n")?;
    write_file(root.path(), "outside/logo.png", "png\n")?;
    let link_created = make_symlink(
        Path::new("../outside/clean.ts"),
        &root.path().join("src/link.ts"),
    )?;
    let logo_created = make_symlink(
        Path::new("../outside/logo.png"),
        &root.path().join("src/logo.png"),
    )?;
    let files = strings(&[
        "src/backslash.ts",
        "src/absolute.ts",
        "src/url.ts",
        "src/node-builtin.ts",
        "src/inside.ts",
        "src/outside.ts",
    ]);
    let result = run_scan(root.path(), "src", Some(files), None, ScanMode::Strict)?;
    assert_eq!(
        count_of(&result.counts, "src/backslash.ts", "backslash-in-specifier"),
        1
    );
    assert_eq!(
        count_of(&result.counts, "src/absolute.ts", "absolute-specifier"),
        1
    );
    assert_eq!(count_of(&result.counts, "src/url.ts", "url-specifier"), 1);
    assert_eq!(
        count_of(&result.counts, "src/outside.ts", "relative-outside-src"),
        1
    );
    if link_created {
        assert_eq!(count_of(&result.counts, "src/link.ts", "symlink-in-src"), 1);
    } else {
        assert_eq!(count_of(&result.counts, "src/link.ts", "symlink-in-src"), 0);
    }
    if logo_created {
        assert_eq!(
            count_of(&result.counts, "src/logo.png", "symlink-in-src"),
            1
        );
    } else {
        assert_eq!(
            count_of(&result.counts, "src/logo.png", "symlink-in-src"),
            0
        );
    }
    let mut expected_unchecked = Vec::new();
    if link_created {
        expected_unchecked.push("src/link.ts".to_owned());
    }
    if logo_created {
        expected_unchecked.push("src/logo.png".to_owned());
    }
    assert_eq!(result.unchecked_files, expected_unchecked);
    assert_eq!(
        total(&result.counts),
        4 + u64::try_from(expected_unchecked.len())?
    );
    let mut expected_diagnostics = vec![
        "src/absolute.ts:1: absolute-specifier: absolute specifier \"/tmp/x.ts\" is not allowed. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside src/.".to_owned(),
        "src/backslash.ts:3: backslash-in-specifier: backslashes are not allowed in specifiers. Write the specifier without escapes or use #features/<name> or #shared/<file> for aliases.".to_owned(),
    ];
    if link_created {
        expected_diagnostics.push(symlink_diagnostic("src/link.ts"));
    }
    if logo_created {
        expected_diagnostics.push(symlink_diagnostic("src/logo.png"));
    }
    expected_diagnostics.push(
        "src/outside.ts:1: relative-outside-src: relative specifier \"../outside/clean.ts\" resolves outside src/. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside src/.".to_owned(),
    );
    expected_diagnostics.push(
        "src/url.ts:1: url-specifier: URL specifier \"https://example.test/x.ts\" is not allowed; only node: built-ins may use a scheme. Use a bare package name, #features/<name> or #shared/<file>.".to_owned(),
    );
    assert_eq!(result.diagnostics, expected_diagnostics);
    Ok(())
}

fn assert_symlink_scope_scan(
    result: &ScanResult,
    inside_created: bool,
    broken_inside_created: bool,
) {
    assert_eq!(
        count_of(&result.counts, "outside/real.ts", "no-comments"),
        1
    );
    assert_eq!(
        count_of(&result.counts, "scripts/link.ts", "no-comments"),
        0
    );
    assert_eq!(
        count_of(&result.counts, "scripts/link.ts", "symlink-in-src"),
        0
    );
    assert_eq!(
        count_of(&result.counts, "scripts/broken.ts", "symlink-in-src"),
        0
    );
    if inside_created {
        assert_eq!(count_of(&result.counts, "src/link.ts", "symlink-in-src"), 1);
        assert_eq!(count_of(&result.counts, "src/link.ts", "no-comments"), 0);
    } else {
        assert_eq!(count_of(&result.counts, "src/link.ts", "symlink-in-src"), 0);
    }
    if broken_inside_created {
        assert_eq!(
            count_of(&result.counts, "src/broken.ts", "symlink-in-src"),
            1
        );
    } else {
        assert_eq!(
            count_of(&result.counts, "src/broken.ts", "symlink-in-src"),
            0
        );
    }
    let mut expected_unchecked = Vec::new();
    if broken_inside_created {
        expected_unchecked.push("src/broken.ts".to_owned());
    }
    if inside_created {
        expected_unchecked.push("src/link.ts".to_owned());
    }
    assert_eq!(result.unchecked_files, expected_unchecked);
    let mut expected_diagnostics = Vec::new();
    if broken_inside_created {
        expected_diagnostics.push(symlink_diagnostic("src/broken.ts"));
    }
    if inside_created {
        expected_diagnostics.push(symlink_diagnostic("src/link.ts"));
    }
    assert_eq!(result.diagnostics, expected_diagnostics);
}

#[test]
fn symlink_scope_ignores_outside_links_and_reports_inside_links_without_reading_targets()
-> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    write_file(root.path(), "src/clean.ts", "export const clean = 1;\n")?;
    write_file(
        root.path(),
        "assets/target.txt",
        "// ast-grep-ignore\nexport function probe(): unknown {\n  try {\n    JSON.parse(\"bad\");\n  } catch (e) {}\n  return undefined;\n}\n",
    )?;
    write_file(
        root.path(),
        "outside/real.ts",
        "// nope\nexport const real = 1;\n",
    )?;
    fs::create_dir_all(root.path().join("scripts"))?;
    let _outside_created = make_symlink(
        Path::new("../assets/target.txt"),
        &root.path().join("scripts/link.ts"),
    )?;
    let _broken_outside_created = make_symlink(
        Path::new("../missing.ts"),
        &root.path().join("scripts/broken.ts"),
    )?;
    let inside_created = make_symlink(
        Path::new("../assets/target.txt"),
        &root.path().join("src/link.ts"),
    )?;
    let broken_inside_created = make_symlink(
        Path::new("../missing.ts"),
        &root.path().join("src/broken.ts"),
    )?;
    let files = strings(&[
        "src/clean.ts",
        "src/link.ts",
        "src/broken.ts",
        "scripts/link.ts",
        "scripts/broken.ts",
        "outside/real.ts",
    ]);
    let ctx = make_context(
        root.path(),
        "src",
        Some(files.clone()),
        Some(files),
        ScanMode::Strict,
    );
    let result = value_or_error(Pack.scan(&ctx))?;
    assert_symlink_scope_scan(&result, inside_created, broken_inside_created);
    let suppressed = value_or_error(Pack.check_suppressions(&ctx))?;
    assert_eq!(suppressed, Vec::<String>::new());
    let described = value_or_error(Pack.describe_violations(&ctx, None))?;
    assert_eq!(described.len(), 1);
    assert_eq!(described[0].file, "outside/real.ts");
    assert_eq!(described[0].rule_id, "no-comments");
    let links = strings(&[
        "scripts/link.ts",
        "scripts/broken.ts",
        "src/link.ts",
        "src/broken.ts",
    ]);
    let link_diagnostics = value_or_error(Pack.describe_violations(&ctx, Some(&links)))?;
    assert_eq!(link_diagnostics, Vec::new());
    Ok(())
}

#[test]
fn outside_symlink_to_examined_file_counts_only_real_path() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    write_file(
        root.path(),
        "outside/real.ts",
        "// nope\nexport const real = 1;\n",
    )?;
    write_file(root.path(), "src/clean.ts", "export const clean = 1;\n")?;
    fs::create_dir_all(root.path().join("scripts"))?;
    let _link_created = require_symlink(
        Path::new("../outside/real.ts"),
        &root.path().join("scripts/link.ts"),
    )?;
    let ctx = make_context(root.path(), "src", None, None, ScanMode::Strict);
    let result = value_or_error(Pack.scan(&ctx))?;
    assert_eq!(
        count_of(&result.counts, "outside/real.ts", "no-comments"),
        1
    );
    assert_eq!(
        count_of(&result.counts, "scripts/link.ts", "no-comments"),
        0
    );
    assert_eq!(
        count_of(&result.counts, "scripts/link.ts", "symlink-in-src"),
        0
    );
    assert_eq!(total(&result.counts), 1);
    let paths: Vec<&str> = result.counts.keys().map(String::as_str).collect();
    assert_eq!(paths, vec!["outside/real.ts"]);
    assert_eq!(result.diagnostics, Vec::<String>::new());
    assert_eq!(result.unchecked_files, Vec::<String>::new());
    let described = value_or_error(Pack.describe_violations(&ctx, None))?;
    assert_eq!(described.len(), 1);
    assert_eq!(described[0].file, "outside/real.ts");
    assert_eq!(described[0].rule_id, "no-comments");
    Ok(())
}

#[test]
fn outside_directory_symlink_is_ignored_and_reports_nothing_through_it()
-> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    write_file(
        root.path(),
        "outside/real-dir/bad.ts",
        "// nope\nexport const bad = 1;\n",
    )?;
    write_file(root.path(), "src/clean.ts", "export const clean = 1;\n")?;
    fs::create_dir_all(root.path().join("scripts"))?;
    let _link_created = require_symlink(
        Path::new("../outside/real-dir"),
        &root.path().join("scripts/link-dir"),
    )?;
    let ctx = make_context(root.path(), "src", None, None, ScanMode::Strict);
    let result = value_or_error(Pack.scan(&ctx))?;
    assert_eq!(
        count_of(&result.counts, "outside/real-dir/bad.ts", "no-comments"),
        1
    );
    assert_eq!(
        count_of(&result.counts, "scripts/link-dir/bad.ts", "no-comments"),
        0
    );
    assert_eq!(
        count_of(&result.counts, "scripts/link-dir", "symlink-in-src"),
        0
    );
    assert_eq!(total(&result.counts), 1);
    let paths: Vec<&str> = result.counts.keys().map(String::as_str).collect();
    assert_eq!(paths, vec!["outside/real-dir/bad.ts"]);
    assert_eq!(result.diagnostics, Vec::<String>::new());
    assert_eq!(result.unchecked_files, Vec::<String>::new());
    let described = value_or_error(Pack.describe_violations(&ctx, None))?;
    assert_eq!(described.len(), 1);
    assert_eq!(described[0].file, "outside/real-dir/bad.ts");
    assert_eq!(described[0].rule_id, "no-comments");
    Ok(())
}

#[test]
fn inside_directory_symlink_reports_only_symlink_and_skips_target_through_link()
-> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    write_file(
        root.path(),
        "src/real-dir/bad.ts",
        "// nope\nexport const bad = 1;\n",
    )?;
    let link_created = require_symlink(
        Path::new("real-dir"),
        &root.path().join("src/link-dir"),
    )?;
    let ctx = make_context(root.path(), "src", None, None, ScanMode::Strict);
    let result = value_or_error(Pack.scan(&ctx))?;
    if link_created {
        assert_eq!(
            count_of(&result.counts, "src/link-dir", "symlink-in-src"),
            1
        );
        assert_eq!(
            result.diagnostics,
            vec![symlink_diagnostic("src/link-dir")]
        );
        assert_eq!(result.unchecked_files, vec!["src/link-dir".to_owned()]);
        assert_eq!(total(&result.counts), 2);
    } else {
        assert_eq!(
            count_of(&result.counts, "src/link-dir", "symlink-in-src"),
            0
        );
        assert_eq!(result.diagnostics, Vec::<String>::new());
        assert_eq!(result.unchecked_files, Vec::<String>::new());
        assert_eq!(total(&result.counts), 1);
    }
    assert_eq!(
        count_of(&result.counts, "src/real-dir/bad.ts", "no-comments"),
        1
    );
    assert_eq!(
        count_of(&result.counts, "src/link-dir/bad.ts", "no-comments"),
        0
    );
    assert_eq!(
        count_of(&result.counts, "src/link-dir/bad.ts", "symlink-in-src"),
        0
    );
    let paths: Vec<&str> = result.counts.keys().map(String::as_str).collect();
    if link_created {
        assert_eq!(paths, vec!["src/link-dir", "src/real-dir/bad.ts"]);
    } else {
        assert_eq!(paths, vec!["src/real-dir/bad.ts"]);
    }
    let described = value_or_error(Pack.describe_violations(&ctx, None))?;
    assert_eq!(described.len(), 1);
    assert_eq!(described[0].file, "src/real-dir/bad.ts");
    assert_eq!(described[0].rule_id, "no-comments");
    Ok(())
}

fn write_custom_source_root_fixtures(root: &tempfile::TempDir) -> Result<(), Box<dyn Error>> {
    write_file(
        root.path(),
        "app/shared/use-feature.ts",
        "import { y } from \"#features/y\";\n\nexport const shared = y;\n",
    )?;
    write_file(
        root.path(),
        "app/effects-outside.ts",
        "export function render(): void {\n  useEffect(() => {}, []);\n}\n",
    )?;
    write_file(
        root.path(),
        "app/shared/effects/hook.ts",
        "export function useHook(): void {\n  useEffect(() => {}, []);\n}\n",
    )?;
    write_file(
        root.path(),
        "src/effects-outside.ts",
        "export function render(): void {\n  useEffect(() => {}, []);\n}\n",
    )?;
    write_file(root.path(), "app/absolute.ts", "import \"/tmp/x.ts\";\n")?;
    write_file(
        root.path(),
        "app/outside.ts",
        "import \"../outside/clean.ts\";\n",
    )?;
    write_file(
        root.path(),
        "tools/comment.ts",
        "// nope\nexport const c = 1;\n",
    )?;
    Ok(())
}

#[test]
fn custom_source_root_rewrites_files_messages_and_diagnostics() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    write_custom_source_root_fixtures(&root)?;
    let files = strings(&[
        "app/shared/use-feature.ts",
        "app/effects-outside.ts",
        "app/shared/effects/hook.ts",
        "src/effects-outside.ts",
        "app/absolute.ts",
        "app/outside.ts",
        "tools/comment.ts",
    ]);
    let ctx = make_context(
        root.path(),
        "app",
        Some(files.clone()),
        Some(files),
        ScanMode::Adoption,
    );
    let result = value_or_error(Pack.scan(&ctx))?;
    assert_eq!(
        count_of(
            &result.counts,
            "app/shared/use-feature.ts",
            "shared-no-features"
        ),
        1
    );
    assert_eq!(
        count_of(&result.counts, "app/effects-outside.ts", "no-use-effect"),
        1
    );
    assert_eq!(
        count_of(
            &result.counts,
            "app/shared/effects/hook.ts",
            "no-use-effect"
        ),
        0
    );
    assert_eq!(
        count_of(&result.counts, "src/effects-outside.ts", "no-use-effect"),
        0
    );
    assert_eq!(
        count_of(&result.counts, "app/absolute.ts", "absolute-specifier"),
        1
    );
    assert_eq!(
        count_of(&result.counts, "app/outside.ts", "relative-outside-src"),
        1
    );
    assert_eq!(
        count_of(&result.counts, "tools/comment.ts", "no-comments"),
        1
    );
    assert_eq!(
        result.diagnostics,
        vec![
            "app/absolute.ts:1: absolute-specifier: absolute specifier \"/tmp/x.ts\" is not allowed. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside app/.".to_owned(),
            "app/outside.ts:1: relative-outside-src: relative specifier \"../outside/clean.ts\" resolves outside app/. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside app/.".to_owned(),
        ]
    );
    let diagnostics = value_or_error(Pack.describe_violations(&ctx, None))?;
    assert_eq!(diagnostics.len(), 3);
    assert_eq!(diagnostics[0].file, "app/shared/use-feature.ts");
    assert_eq!(diagnostics[0].rule_id, "shared-no-features");
    assert!(
        diagnostics[0]
            .message
            .contains("app/shared cannot depend on features")
    );
    assert_eq!(diagnostics[1].file, "app/effects-outside.ts");
    assert_eq!(diagnostics[1].rule_id, "no-use-effect");
    assert_eq!(
        diagnostics[1].message,
        "useEffect, useLayoutEffect and useInsertionEffect are only allowed in app/shared/effects/**, including importing, renaming, destructuring or accessing them with brackets. Move the effect there and expose a specific hook, or derive the value during render."
    );
    assert_eq!(diagnostics[2].file, "tools/comment.ts");
    assert_eq!(diagnostics[2].rule_id, "no-comments");
    Ok(())
}

fn assert_non_git_symlink_results(
    result: &ScanResult,
    link_created: bool,
    logo_created: bool,
    nested_link_created: bool,
) -> Result<(), Box<dyn Error>> {
    if link_created {
        assert_eq!(count_of(&result.counts, "src/link.ts", "symlink-in-src"), 1);
    } else {
        assert_eq!(count_of(&result.counts, "src/link.ts", "symlink-in-src"), 0);
    }
    if logo_created {
        assert_eq!(
            count_of(&result.counts, "src/logo.png", "symlink-in-src"),
            1
        );
    } else {
        assert_eq!(
            count_of(&result.counts, "src/logo.png", "symlink-in-src"),
            0
        );
    }
    if nested_link_created {
        assert_eq!(
            count_of(&result.counts, "src/node_modules/link.ts", "symlink-in-src"),
            1
        );
    } else {
        assert_eq!(
            count_of(&result.counts, "src/node_modules/link.ts", "symlink-in-src"),
            0
        );
    }
    let mut expected_unchecked = Vec::new();
    if link_created {
        expected_unchecked.push("src/link.ts".to_owned());
    }
    if logo_created {
        expected_unchecked.push("src/logo.png".to_owned());
    }
    if nested_link_created {
        expected_unchecked.push("src/node_modules/link.ts".to_owned());
    }
    assert_eq!(result.unchecked_files, expected_unchecked);
    assert_eq!(
        total(&result.counts),
        2 + u64::try_from(expected_unchecked.len())?
    );
    let expected_diagnostics: Vec<String> = expected_unchecked
        .iter()
        .map(|file| symlink_diagnostic(file))
        .collect();
    assert_eq!(result.diagnostics, expected_diagnostics);
    Ok(())
}

#[test]
fn non_git_walk_skips_node_modules_and_git_but_keeps_source_symlinks() -> Result<(), Box<dyn Error>>
{
    let root = tempfile::tempdir()?;
    write_file(root.path(), "src/clean.ts", "export const clean = 1;\n")?;
    write_file(
        root.path(),
        "src/comment.ts",
        "// nope\nexport const c = 1;\n",
    )?;
    write_file(
        root.path(),
        "node_modules/pkg/comment.ts",
        "// ignored\nexport const n = 1;\n",
    )?;
    write_file(
        root.path(),
        ".git/hooks/comment.ts",
        "// ignored\nexport const g = 1;\n",
    )?;
    write_file(
        root.path(),
        ".hidden/comment.ts",
        "// hidden\nexport const h = 1;\n",
    )?;
    write_file(
        root.path(),
        "src/node_modules/comment.ts",
        "// ignored\nexport const nested = 1;\n",
    )?;
    write_file(root.path(), "outside/clean.ts", "export const clean = 1;\n")?;
    write_file(root.path(), "outside/logo.png", "png\n")?;
    let link_created = make_symlink(
        Path::new("../outside/clean.ts"),
        &root.path().join("src/link.ts"),
    )?;
    let logo_created = make_symlink(
        Path::new("../outside/logo.png"),
        &root.path().join("src/logo.png"),
    )?;
    let nested_link_created = make_symlink(
        Path::new("../../outside/clean.ts"),
        &root.path().join("src/node_modules/link.ts"),
    )?;
    let result = run_scan(root.path(), "src", None, None, ScanMode::Strict)?;
    assert_eq!(count_of(&result.counts, "src/comment.ts", "no-comments"), 1);
    assert_eq!(
        count_of(&result.counts, ".hidden/comment.ts", "no-comments"),
        1
    );
    assert_eq!(
        count_of(&result.counts, "node_modules/pkg/comment.ts", "no-comments"),
        0
    );
    assert_eq!(
        count_of(&result.counts, ".git/hooks/comment.ts", "no-comments"),
        0
    );
    assert_eq!(
        count_of(&result.counts, "src/node_modules/comment.ts", "no-comments"),
        0
    );
    assert_non_git_symlink_results(&result, link_created, logo_created, nested_link_created)?;
    Ok(())
}

#[test]
fn suppressions_use_ast_nodes_and_ignore_string_literals() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    write_file(
        root.path(),
        "src/comment.ts",
        "// ast-grep-ignore\nexport const a = 1;\n",
    )?;
    write_file(
        root.path(),
        "src/block.ts",
        "/* ast-grep-ignore: no-comments */\nexport const b = 1;\n",
    )?;
    write_file(
        root.path(),
        "src/html.cjs",
        "<!-- ast-grep-ignore\nconst probe = 1;\n",
    )?;
    write_file(
        root.path(),
        "src/hash.ts",
        "#!ast-grep-ignore\nexport const c = 1;\n",
    )?;
    write_file(
        root.path(),
        "src/wrong-order.ts",
        "// note ast-grep-ignore\nexport const d = 1;\n",
    )?;
    write_file(
        root.path(),
        "src/string.ts",
        "export const text = \"ast-grep-ignore\";\n",
    )?;
    write_file(
        root.path(),
        "src/string-comment.ts",
        "export const text = \"// ast-grep-ignore\";\n",
    )?;
    write_file(root.path(), "src/readme.md", "// ast-grep-ignore\n")?;
    write_file(
        root.path(),
        "node_modules/pkg/sup.ts",
        "// ast-grep-ignore\nexport const s = 1;\n",
    )?;
    write_file(
        root.path(),
        ".git/sup.ts",
        "// ast-grep-ignore\nexport const g = 1;\n",
    )?;
    let files = strings(&[
        "src/comment.ts",
        "src/block.ts",
        "src/html.cjs",
        "src/hash.ts",
        "src/wrong-order.ts",
        "src/string.ts",
        "src/string-comment.ts",
        "src/readme.md",
    ]);
    let expected = strings(&[
        "src/block.ts",
        "src/comment.ts",
        "src/hash.ts",
        "src/html.cjs",
    ]);
    let ctx = make_context(
        root.path(),
        "src",
        Some(files),
        Some(Vec::new()),
        ScanMode::Adoption,
    );
    let found = value_or_error(Pack.check_suppressions(&ctx))?;
    assert_eq!(found, expected);
    let empty_ctx = make_context(
        root.path(),
        "src",
        Some(Vec::new()),
        Some(Vec::new()),
        ScanMode::Adoption,
    );
    let empty = value_or_error(Pack.check_suppressions(&empty_ctx))?;
    assert_eq!(empty, Vec::<String>::new());
    let walk_ctx = make_context(root.path(), "src", None, None, ScanMode::Strict);
    let walked = value_or_error(Pack.check_suppressions(&walk_ctx))?;
    assert_eq!(walked, expected);
    Ok(())
}

#[test]
fn describe_violations_handles_empty_selected_and_strict_modes() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    write_file(
        root.path(),
        "src/comment.ts",
        "// nope\nexport const a = 1;\n",
    )?;
    write_file(root.path(), "src/clean.ts", "export const clean = 1;\n")?;
    write_file(
        root.path(),
        "src/shared/use-feature.ts",
        "import { y } from \"#features/y\";\n\nexport const shared = y;\n",
    )?;
    write_file(
        root.path(),
        "outside/target.ts",
        "// link comment\nexport const target = 1;\n",
    )?;
    let _link_created = make_symlink(
        Path::new("../outside/target.ts"),
        &root.path().join("src/link.ts"),
    )?;
    let files = strings(&[
        "src/comment.ts",
        "src/clean.ts",
        "src/shared/use-feature.ts",
    ]);
    let ctx = make_context(
        root.path(),
        "src",
        Some(files),
        Some(Vec::new()),
        ScanMode::Strict,
    );
    let no_files = make_context(root.path(), "src", None, None, ScanMode::Strict);
    let no_selection: [String; 0] = [];
    let empty = value_or_error(Pack.describe_violations(&no_files, Some(&no_selection)))?;
    assert_eq!(empty, Vec::new());
    let selected = strings(&["src/comment.ts"]);
    let described = value_or_error(Pack.describe_violations(&ctx, Some(&selected)))?;
    assert_eq!(described.len(), 1);
    assert_eq!(described[0].file, "src/comment.ts");
    assert_eq!(described[0].rule_id, "no-comments");
    assert_eq!(described[0].line, 0);
    assert_eq!(described[0].col, 0);
    assert_eq!(described[0].text, "// nope");
    assert_eq!(described[0].severity, Severity::Error);
    assert!(described[0].message.contains("Comments are forbidden"));
    let clean = strings(&["src/clean.ts"]);
    let clean_diagnostics = value_or_error(Pack.describe_violations(&ctx, Some(&clean)))?;
    assert_eq!(clean_diagnostics, Vec::new());
    let link = strings(&["src/link.ts"]);
    let link_diagnostics = value_or_error(Pack.describe_violations(&ctx, Some(&link)))?;
    assert_eq!(link_diagnostics, Vec::new());
    let missing = strings(&["src/missing.ts"]);
    let missing_diagnostics = value_or_error(Pack.describe_violations(&ctx, Some(&missing)))?;
    assert_eq!(missing_diagnostics, Vec::new());
    let all = value_or_error(Pack.describe_violations(&ctx, None))?;
    assert_eq!(all.len(), 2);
    let mut rule_ids: Vec<&str> = all.iter().map(|item| item.rule_id.as_str()).collect();
    rule_ids.sort_unstable();
    assert_eq!(rule_ids, vec!["no-comments", "shared-no-features"]);
    Ok(())
}

#[test]
fn binary_runs_without_node_or_ast_grep_and_without_repo_tool_files() -> Result<(), Box<dyn Error>>
{
    let root = tempfile::tempdir()?;
    write_file(root.path(), "src/clean.ts", "export const clean = 1;\n")?;
    let clean_path = filtered_path()?;
    let output = run_binary(root.path(), clean_path.as_os_str())?;
    let (status, stdout, stderr) = output_parts(&output)?;
    assert_eq!(status, 0);
    assert_eq!(stdout, "");
    assert_eq!(stderr, "");
    for entry in ["rules", "sgconfig.yml", "tools", "node_modules"] {
        assert!(!root.path().join(entry).exists(), "unexpected {entry}");
    }
    write_file(root.path(), "src/absolute.ts", "import \"/tmp/x.ts\";\n")?;
    let output = run_binary(root.path(), clean_path.as_os_str())?;
    let (status, stdout, stderr) = output_parts(&output)?;
    assert_eq!(status, 1);
    assert_eq!(stdout, "");
    assert!(stderr.contains("src/absolute.ts:1: absolute-specifier"));
    write_file(
        root.path(),
        "src/bad.ts",
        "// nope\nexport const bad = 1;\n",
    )?;
    let output = run_binary(root.path(), clean_path.as_os_str())?;
    let (status, stdout, stderr) = output_parts(&output)?;
    assert_eq!(status, 1);
    assert!(stdout.contains("error[no-comments]"));
    assert!(stderr.contains("error(s) found in code."));
    Ok(())
}
