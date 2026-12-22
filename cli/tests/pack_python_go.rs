use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use mimeograph::core::error::Outcome;
use mimeograph::core::output::{AstDiagnostic, format_ast_diagnostic};
use mimeograph::engine::{RuleOutcome, RuleSet};
use mimeograph::packs::go::Pack as GoPack;
use mimeograph::packs::python::Pack as PythonPack;
use mimeograph::packs::{Pack as PackTrait, PackContext, ScanMode, ScanResult};
use serde::Deserialize;
use tempfile::TempDir;

#[derive(Debug, Deserialize)]
struct RuleSuite {
    id: String,
    #[serde(default)]
    valid: Vec<String>,
    #[serde(default)]
    invalid: Vec<String>,
}

fn outcome_value<T>(outcome: Outcome<T>) -> Result<T, Box<dyn Error>> {
    match outcome {
        Outcome::Value(value) => Ok(value),
        Outcome::Failure(error) => Err(Box::new(error)),
    }
}

fn outcome_message<T>(outcome: Outcome<T>) -> Result<String, Box<dyn Error>> {
    match outcome {
        Outcome::Failure(error) => Ok(error.message().to_owned()),
        Outcome::Value(_) => Err(Box::new(std::io::Error::other("expected failure"))),
    }
}

fn rule_value<T>(outcome: RuleOutcome<T>) -> Result<T, Box<dyn Error>> {
    match outcome {
        RuleOutcome::Value(value) => Ok(value),
        RuleOutcome::Failure(error) => Err(Box::new(error)),
    }
}

fn context(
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

fn write_file(root: &Path, path: &str, content: &str) -> Result<(), Box<dyn Error>> {
    let target = root.join(path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(target, content)?;
    Ok(())
}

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

fn make_symlink(root: &Path, link: &str, target: &str) -> Result<bool, Box<dyn Error>> {
    let link_path = root.join(link);
    if let Some(parent) = link_path.parent() {
        fs::create_dir_all(parent)?;
    }
    create_symlink(Path::new(target), &link_path)
}

fn count_for(result: &ScanResult, file: &str, rule: &str) -> u64 {
    result
        .counts
        .get(file)
        .and_then(|rules| rules.get(rule))
        .copied()
        .unwrap_or(0)
}

fn total_rule(result: &ScanResult, rule: &str) -> u64 {
    let mut total = 0u64;
    for rules in result.counts.values() {
        if let Some(count) = rules.get(rule) {
            total = total.saturating_add(*count);
        }
    }
    total
}

#[test]
fn python_pack_reports_all_nine_rules() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "src/bad_comment.py", "# forbidden comment\n")?;
    write_file(root, "src/bad_docstring.py", "\"module docstring\"\n")?;
    write_file(
        root,
        "src/bad_except.py",
        "try:\n    value = 1\nexcept ValueError:\n    pass\n",
    )?;
    write_file(
        root,
        "src/bad_import.py",
        "import importlib\nname = \"x\"\nimportlib.import_module(name)\n",
    )?;
    write_file(root, "src/bad_escape.py", "value = \"\\x41\"\n")?;
    write_file(root, "src/bad_shadow.py", "Exception = 1\n")?;
    write_file(
        root,
        "src/pkg/features/alpha/bad_relative.py",
        "from ..beta import value\n",
    )?;
    write_file(
        root,
        "src/pkg/shared/bad_shared.py",
        "from pkg.features import value\n",
    )?;
    write_file(root, "src/real.py", "value = 1\n")?;
    let link_created = make_symlink(root, "src/link.py", "real.py")?;
    let ctx = context(root, "src", None, None, ScanMode::Strict);
    let result = outcome_value(PackTrait::scan(&PythonPack, &ctx))?;
    let rules = [
        "py-no-comments",
        "py-no-docstrings",
        "py-no-swallowed-except",
        "py-import-literal",
        "py-string-escape",
        "py-no-shadow-builtin-exception",
        "py-feature-boundaries",
        "py-shared-boundaries",
        "py-symlink-in-src",
    ];
    for rule in rules {
        if rule == "py-symlink-in-src" && !link_created {
            assert_eq!(total_rule(&result, rule), 0);
            continue;
        }
        assert!(
            total_rule(&result, rule) > 0,
            "expected violation for {rule}: {:?}",
            result.counts
        );
    }
    assert!(
        count_for(
            &result,
            "src/pkg/shared/bad_shared.py",
            "py-shared-boundaries"
        ) > 0
    );
    let expected_unchecked = if link_created {
        vec!["src/link.py".to_owned()]
    } else {
        Vec::new()
    };
    assert_eq!(
        result.unchecked_files, expected_unchecked,
        "symlinks must be reported as unchecked"
    );
    let link_diagnostic = "src/link.py: py-symlink-in-src: symbolic links are not allowed inside src/. Move the real file into src/ and import it with a normal path.";
    let expected_diagnostics = if link_created {
        vec![link_diagnostic.to_owned()]
    } else {
        Vec::new()
    };
    assert_eq!(result.diagnostics, expected_diagnostics);
    Ok(())
}

#[test]
fn python_pack_scans_pyi_files() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "src/stub.pyi", "# forbidden comment\n")?;
    let ctx = context(root, "src", None, None, ScanMode::Strict);
    let result = outcome_value(PackTrait::scan(&PythonPack, &ctx))?;
    assert!(count_for(&result, "src/stub.pyi", "py-no-comments") > 0);
    Ok(())
}

#[test]
fn python_pack_rewrites_rules_for_custom_source_root() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(
        root,
        "app/src/pkg/features/alpha/bad.py",
        "from ..beta import value\n",
    )?;
    write_file(
        root,
        "app/src/pkg/shared/bad.py",
        "from pkg.features import value\n",
    )?;
    write_file(root, "outside/bad.py", "from ..beta import value\n")?;
    let files = vec![
        "app/src/pkg/features/alpha/bad.py".to_owned(),
        "app/src/pkg/shared/bad.py".to_owned(),
        "outside/bad.py".to_owned(),
    ];
    let ctx = context(root, "app/src", Some(files), None, ScanMode::Strict);
    let result = outcome_value(PackTrait::scan(&PythonPack, &ctx))?;
    assert!(
        count_for(
            &result,
            "app/src/pkg/features/alpha/bad.py",
            "py-feature-boundaries"
        ) > 0
    );
    assert!(count_for(&result, "app/src/pkg/shared/bad.py", "py-shared-boundaries") > 0);
    assert_eq!(
        count_for(&result, "outside/bad.py", "py-feature-boundaries"),
        0,
        "feature boundary rule must use the configured source root"
    );
    Ok(())
}

#[test]
fn python_pack_excludes_only_root_venv_in_git_and_walk() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, ".venv/hidden.py", "# hidden comment\n")?;
    write_file(root, "pkg/.venv/live.py", "# live comment\n")?;
    let walked = context(root, "src", None, None, ScanMode::Strict);
    let walk_result = outcome_value(PackTrait::scan(&PythonPack, &walked))?;
    assert_eq!(
        count_for(&walk_result, ".venv/hidden.py", "py-no-comments"),
        0
    );
    assert!(count_for(&walk_result, "pkg/.venv/live.py", "py-no-comments") > 0);
    let listed_files = vec![".venv/hidden.py".to_owned(), "pkg/.venv/live.py".to_owned()];
    let listed = context(
        root,
        "src",
        Some(listed_files.clone()),
        Some(listed_files),
        ScanMode::Adoption,
    );
    let listed_result = outcome_value(PackTrait::scan(&PythonPack, &listed))?;
    assert_eq!(
        count_for(&listed_result, ".venv/hidden.py", "py-no-comments"),
        0
    );
    assert!(count_for(&listed_result, "pkg/.venv/live.py", "py-no-comments") > 0);
    Ok(())
}

#[test]
fn python_pack_detects_suppressions_only_in_comments() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "src/a.py", "# noqa\n")?;
    write_file(root, "src/b.py", "# ast-grep-ignore\n")?;
    write_file(root, "src/c.py", "# type: ignore\n")?;
    write_file(root, "src/d.py", "# pyright: ignore\n")?;
    write_file(root, "src/e.py", "text = \"noqa\"\n")?;
    write_file(root, "src/f.py", "text = \"# ast-grep-ignore\"\n")?;
    write_file(root, "src/g.py", "# ordinary comment\n")?;
    let ctx = context(root, "src", None, None, ScanMode::Strict);
    let found = outcome_value(PackTrait::check_suppressions(&PythonPack, &ctx))?;
    let expected = vec![
        "src/a.py".to_owned(),
        "src/b.py".to_owned(),
        "src/c.py".to_owned(),
        "src/d.py".to_owned(),
    ];
    assert_eq!(found, expected);
    let filtered = context(
        root,
        "src",
        Some(vec!["src/a.py".to_owned(), "src/e.py".to_owned()]),
        None,
        ScanMode::Strict,
    );
    assert_eq!(
        outcome_value(PackTrait::check_suppressions(&PythonPack, &filtered))?,
        vec!["src/a.py".to_owned()]
    );
    let empty = context(root, "src", Some(Vec::new()), None, ScanMode::Strict);
    let empty_found = outcome_value(PackTrait::check_suppressions(&PythonPack, &empty))?;
    assert_eq!(empty_found, Vec::<String>::new());
    Ok(())
}

#[test]
fn python_pack_detects_ty_suppressions_in_py_and_pyi() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "src/bare.py", "# ty: ignore\n")?;
    write_file(
        root,
        "src/with_code.py",
        "value = 1  # ty: ignore[invalid-assignment]\n",
    )?;
    write_file(root, "src/bare.pyi", "# ty: ignore\n")?;
    write_file(
        root,
        "src/with_code.pyi",
        "value: int = 1  # ty: ignore[invalid-assignment]\n",
    )?;
    write_file(
        root,
        "src/shebang.py",
        "#!/usr/bin/env -S python3 -X identity:local\nvalue = 1\n",
    )?;
    write_file(root, "src/plain_string.py", "text = \"ty: ignore\"\n")?;
    write_file(root, "src/plain_string.pyi", "text: str = \"ty: ignore\"\n")?;
    write_file(root, "src/comment_string.py", "text = \"# ty: ignore\"\n")?;
    let ctx = context(root, "src", None, None, ScanMode::Strict);
    let found = outcome_value(PackTrait::check_suppressions(&PythonPack, &ctx))?;
    assert_eq!(
        found,
        vec![
            "src/bare.py".to_owned(),
            "src/bare.pyi".to_owned(),
            "src/with_code.py".to_owned(),
            "src/with_code.pyi".to_owned(),
        ]
    );
    let result = outcome_value(PackTrait::scan(&PythonPack, &ctx))?;
    for file in [
        "src/bare.py",
        "src/bare.pyi",
        "src/with_code.py",
        "src/with_code.pyi",
    ] {
        assert!(count_for(&result, file, "py-no-comments") > 0, "{file}");
    }
    for file in [
        "src/plain_string.py",
        "src/plain_string.pyi",
        "src/comment_string.py",
        "src/shebang.py",
    ] {
        assert_eq!(count_for(&result, file, "py-no-comments"), 0, "{file}");
    }
    Ok(())
}

#[test]
fn python_no_comments_carets_align_on_multibyte_lines() -> Result<(), Box<dyn Error>> {
    const MESSAGE: &str = "Only a `#!` shebang on line 1 and the exact line `# -*- coding: utf-8 -*-` on line 1 or 2 are accepted in Python files. Remove the comment and make the code or the test name explain the behavior; suppression comments such as `# noqa`, `# type: ignore`, `# pyright:`, `# ty:`, `# fmt:`, `# pragma` and `ast-grep-ignore` are not allowed.";
    let rules = rule_value(RuleSet::compile("src"))?;
    let rule = rules
        .rule("py-no-comments")
        .ok_or_else(|| std::io::Error::other("missing py-no-comments rule"))?;
    let cases = [
        ("é=1 #éé\n", "é=1 #éé", 4usize, 3usize),
        ("🚀 = 1 # ação\n", "🚀 = 1 # ação", 6usize, 6usize),
    ];
    for (source, line_text, column, width) in cases {
        let matches = rule_value(rule.scan(source))?;
        assert_eq!(matches.len(), 1, "{source}");
        let matched = matches
            .first()
            .ok_or_else(|| std::io::Error::other("missing match"))?;
        let diagnostic = AstDiagnostic::from_scan_match("src/a.py", matched);
        let output = format_ast_diagnostic(&diagnostic);
        let header_column = column.saturating_add(1);
        let indent = " ".repeat(column);
        let carets = "^".repeat(width);
        let expected = format!(
            "error[py-no-comments]: {MESSAGE}\n  ┌─ src/a.py:1:{header_column}\n  │\n1 │ {line_text}\n  │ {indent}{carets}\n"
        );
        assert_eq!(output, expected, "{line_text}");
    }
    Ok(())
}

#[test]
fn python_pack_describes_violations_with_file_filters() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "src/a.py", "# bad\n")?;
    write_file(root, "src/b.py", "\"doc\"\n")?;
    write_file(root, "src/c.py", "value = 1\n")?;
    let ctx = context(root, "src", None, None, ScanMode::Strict);
    let all = outcome_value(PackTrait::describe_violations(&PythonPack, &ctx, None))?;
    assert!(
        all.iter()
            .any(|item| item.file == "src/a.py" && item.rule_id == "py-no-comments")
    );
    assert!(
        all.iter()
            .any(|item| item.file == "src/b.py" && item.rule_id == "py-no-docstrings")
    );
    assert!(all.iter().all(|item| item.file != "src/c.py"));
    let empty = outcome_value(PackTrait::describe_violations(&PythonPack, &ctx, Some(&[])))?;
    assert_eq!(empty, Vec::<AstDiagnostic>::new());
    let only_one = vec!["src/a.py".to_owned(), "src/none.txt".to_owned()];
    let filtered = outcome_value(PackTrait::describe_violations(
        &PythonPack,
        &ctx,
        Some(&only_one),
    ))?;
    assert_ne!(filtered, Vec::<AstDiagnostic>::new());
    assert!(filtered.iter().all(|item| item.file == "src/a.py"));
    Ok(())
}

#[test]
fn go_pack_reports_all_seven_rules() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "go.mod", "module example.com/app\n\ngo 1.27\n")?;
    write_file(
        root,
        "internal/bad_comment.go",
        "package app\n\n// forbidden comment\nfunc Alpha() {}\n",
    )?;
    write_file(
        root,
        "internal/bad_err.go",
        "package app\n\nfunc beta() {\n\tif err != nil {\n\t}\n}\n",
    )?;
    write_file(
        root,
        "internal/bad_import.go",
        "package app\n\nimport _ \"fmt\"\n",
    )?;
    write_file(
        root,
        "internal/bad_escape.go",
        "package app\n\nvar text = \"\\x41\"\n",
    )?;
    write_file(
        root,
        "internal/bad_shadow.go",
        "package app\n\nfunc len() {}\n",
    )?;
    write_file(
        root,
        "internal/bad_relative.go",
        "package app\n\nimport \"./local\"\n",
    )?;
    write_file(root, "internal/real.go", "package app\n\nfunc gamma() {}\n")?;
    let link_created = make_symlink(root, "internal/link.go", "real.go")?;
    let ctx = context(root, "internal", None, None, ScanMode::Strict);
    let result = outcome_value(PackTrait::scan(&GoPack, &ctx))?;
    let rules = [
        "go-no-comments",
        "go-no-swallowed-err",
        "go-import-allow",
        "go-string-escape",
        "go-no-shadow-predeclared",
        "go-feature-boundaries",
        "go-symlink-in-src",
    ];
    for rule in rules {
        if rule == "go-symlink-in-src" && !link_created {
            assert_eq!(total_rule(&result, rule), 0);
            continue;
        }
        assert!(
            total_rule(&result, rule) > 0,
            "expected violation for {rule}: {:?}",
            result.counts
        );
    }
    let expected_unchecked = if link_created {
        vec!["internal/link.go".to_owned()]
    } else {
        Vec::new()
    };
    assert_eq!(result.unchecked_files, expected_unchecked);
    let link_diagnostic = "internal/link.go: go-symlink-in-src: symbolic links are not allowed inside internal/. Move the real file into internal/ and import it with a normal path.";
    let expected_diagnostics = if link_created {
        vec![link_diagnostic.to_owned()]
    } else {
        Vec::new()
    };
    assert_eq!(result.diagnostics, expected_diagnostics);
    Ok(())
}

#[test]
fn go_pack_reads_and_validates_go_mod() -> Result<(), Box<dyn Error>> {
    let missing_dir = tempfile::tempdir()?;
    let missing_root = missing_dir.path();
    write_file(missing_root, "src/a.go", "package app\n")?;
    let missing_ctx = context(missing_root, "src", None, None, ScanMode::Strict);
    let missing_scan = outcome_message(PackTrait::scan(&GoPack, &missing_ctx))?;
    assert_eq!(
        missing_scan,
        "go.mod: missing at the repository root; add go.mod with a \"module\" line before enabling the \"go\" pack"
    );
    let missing_suppressions =
        outcome_message(PackTrait::check_suppressions(&GoPack, &missing_ctx))?;
    assert_eq!(missing_suppressions, missing_scan);
    let missing_described =
        outcome_message(PackTrait::describe_violations(&GoPack, &missing_ctx, None))?;
    assert_eq!(missing_described, missing_scan);
    let invalid_dir = tempfile::tempdir()?;
    let invalid_root = invalid_dir.path();
    write_file(invalid_root, "go.mod", "go 1.27\n")?;
    write_file(invalid_root, "src/a.go", "package app\n")?;
    let invalid_ctx = context(invalid_root, "src", None, None, ScanMode::Strict);
    assert_eq!(
        outcome_message(PackTrait::scan(&GoPack, &invalid_ctx))?,
        "go.mod: missing the \"module\" line; add \"module <path>\" to go.mod"
    );
    let valid_dir = tempfile::tempdir()?;
    let valid_root = valid_dir.path();
    write_file(
        valid_root,
        "go.mod",
        "// module declaration\nmodule \"example.com/quoted\" // trailing comment\n\ngo 1.27\n",
    )?;
    write_file(
        valid_root,
        "src/features/b/use.go",
        "package b\n\nimport `example.com/quoted/src/features/a/sub`\n",
    )?;
    let valid_ctx = context(valid_root, "src", None, None, ScanMode::Strict);
    let valid_result = outcome_value(PackTrait::scan(&GoPack, &valid_ctx))?;
    assert!(
        count_for(
            &valid_result,
            "src/features/b/use.go",
            "go-feature-boundaries"
        ) > 0
    );
    assert!(
        valid_result
            .diagnostics
            .iter()
            .any(|line| line.contains("feature \"a\" has subpackages"))
    );
    Ok(())
}

#[test]
fn go_pack_checks_feature_and_shared_boundaries() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "go.mod", "module example.com/m\n")?;
    write_file(
        root,
        "internal/features/b/b.go",
        "package b\n\nimport `example.com/m/internal/features/a/sub`\n",
    )?;
    write_file(
        root,
        "internal/shared/text/text.go",
        "package text\n\nimport \"example.com/m/internal/features/a\"\n",
    )?;
    write_file(
        root,
        "internal/features/c/c.go",
        "package c\n\nimport \"example.com/m/internal/features/c/sub\"\n",
    )?;
    write_file(
        root,
        "internal/features/a/rel.go",
        "package a\n\nimport \"./local\"\n",
    )?;
    let ctx = context(root, "internal", None, None, ScanMode::Strict);
    let result = outcome_value(PackTrait::scan(&GoPack, &ctx))?;
    assert_eq!(
        count_for(&result, "internal/features/b/b.go", "go-feature-boundaries"),
        1
    );
    assert_eq!(
        count_for(
            &result,
            "internal/shared/text/text.go",
            "go-feature-boundaries"
        ),
        1
    );
    assert_eq!(
        count_for(&result, "internal/features/c/c.go", "go-feature-boundaries"),
        0
    );
    let relative_count = count_for(
        &result,
        "internal/features/a/rel.go",
        "go-feature-boundaries",
    );
    assert_eq!(relative_count, 1);
    assert!(
        result
            .diagnostics
            .iter()
            .any(|line| line.starts_with("internal/features/b/b.go:3: go-feature-boundaries: feature \"a\" has subpackages that must stay inside it."))
    );
    assert!(
        result
            .diagnostics
            .iter()
            .any(|line| line.starts_with("internal/shared/text/text.go:3: go-feature-boundaries: files in shared/ cannot import features or anything below them."))
    );
    assert!(
        result
            .diagnostics
            .iter()
            .all(|line| !line.starts_with("internal/features/a/rel.go:"))
    );
    Ok(())
}

#[test]
fn go_pack_detects_suppressions_only_in_comments() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "go.mod", "module example.com/app\n")?;
    write_file(
        root,
        "internal/a.go",
        "package app\n\n// nolint\nfunc alpha() {}\n",
    )?;
    write_file(root, "internal/b.go", "// ast-grep-ignore\npackage app\n")?;
    write_file(
        root,
        "internal/c.go",
        "package app\n\n// lint:ignore SA1000\nfunc gamma() {}\n",
    )?;
    write_file(
        root,
        "internal/d.go",
        "package app\n\nvar text = \"nolint\"\n",
    )?;
    write_file(
        root,
        "internal/e.go",
        "package app\n\nvar text = \"ast-grep-ignore lint:ignore\"\n",
    )?;
    write_file(
        root,
        "internal/f.go",
        "package app\n\n// ordinary comment\nfunc delta() {}\n",
    )?;
    let ctx = context(root, "internal", None, None, ScanMode::Strict);
    let found = outcome_value(PackTrait::check_suppressions(&GoPack, &ctx))?;
    assert_eq!(
        found,
        vec![
            "internal/a.go".to_owned(),
            "internal/b.go".to_owned(),
            "internal/c.go".to_owned(),
        ]
    );
    let filtered = context(
        root,
        "internal",
        Some(vec!["internal/a.go".to_owned(), "internal/d.go".to_owned()]),
        None,
        ScanMode::Strict,
    );
    assert_eq!(
        outcome_value(PackTrait::check_suppressions(&GoPack, &filtered))?,
        vec!["internal/a.go".to_owned()]
    );
    Ok(())
}

#[test]
fn go_pack_describes_violations_with_file_filters() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "go.mod", "module example.com/app\n")?;
    write_file(
        root,
        "internal/a.go",
        "package app\n\n// bad\nfunc alpha() {}\n",
    )?;
    write_file(
        root,
        "internal/b.go",
        "package app\n\n// also bad\nfunc beta() {}\n",
    )?;
    write_file(root, "internal/c.go", "package app\n\nfunc gamma() {}\n")?;
    let ctx = context(root, "internal", None, None, ScanMode::Strict);
    let all = outcome_value(PackTrait::describe_violations(&GoPack, &ctx, None))?;
    assert!(all.iter().any(|item| item.file == "internal/a.go"));
    assert!(all.iter().any(|item| item.file == "internal/b.go"));
    assert!(all.iter().all(|item| item.file != "internal/c.go"));
    let empty = outcome_value(PackTrait::describe_violations(&GoPack, &ctx, Some(&[])))?;
    assert_eq!(empty, Vec::<AstDiagnostic>::new());
    let only_one = vec!["internal/a.go".to_owned(), "internal/c.go".to_owned()];
    let filtered = outcome_value(PackTrait::describe_violations(
        &GoPack,
        &ctx,
        Some(&only_one),
    ))?;
    assert_ne!(filtered, Vec::<AstDiagnostic>::new());
    assert!(filtered.iter().all(|item| item.file == "internal/a.go"));
    Ok(())
}

#[test]
fn go_swallowed_err_suite_matches_embedded_engine() -> Result<(), Box<dyn Error>> {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let suite_path = manifest
        .join("..")
        .join("rules")
        .join("go")
        .join("__tests__")
        .join("go-no-swallowed-err-test.yml");
    let text = fs::read_to_string(suite_path)?;
    let suite: RuleSuite = serde_saphyr::from_str(&text)?;
    assert_eq!(suite.id, "go-no-swallowed-err");
    assert_ne!(suite.valid, Vec::<String>::new());
    assert_ne!(suite.invalid, Vec::<String>::new());
    let valid_text = suite.valid.join("\n");
    let invalid_text = suite.invalid.join("\n");
    assert!(valid_text.contains("type D (M)"));
    assert!(valid_text.contains("type M[K comparable"));
    assert!(valid_text.contains("return Q{err: true}"));
    assert!(valid_text.contains("type M struct{ err error }"));
    assert!(invalid_text.contains("return R{err: true}"));
    assert!(invalid_text.contains("case 1:"));
    let rules = rule_value(RuleSet::compile("src"))?;
    let rule = rules
        .rule("go-no-swallowed-err")
        .ok_or_else(|| std::io::Error::other("missing go-no-swallowed-err rule"))?;
    for (index, source) in suite.valid.iter().enumerate() {
        let matches = rule_value(rule.scan(source))?;
        assert!(
            matches.is_empty(),
            "valid case {index} matched: {matches:?}\nsource: {source:?}"
        );
    }
    for (index, source) in suite.invalid.iter().enumerate() {
        let matches = rule_value(rule.scan(source))?;
        assert!(
            !matches.is_empty(),
            "invalid case {index} did not match source: {source:?}"
        );
    }
    Ok(())
}

fn find_git() -> Result<PathBuf, Box<dyn Error>> {
    let path_env =
        std::env::var_os("PATH").ok_or_else(|| std::io::Error::other("PATH is not set"))?;
    for dir in std::env::split_paths(&path_env) {
        for name in ["git", "git.exe"] {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    Err(Box::new(std::io::Error::other("git is not available")))
}

fn write_git_shim(git: &Path, directory: &Path) -> Result<(), Box<dyn Error>> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let shim = directory.join("git");
        fs::write(
            &shim,
            format!("#!/bin/sh\nexec \"{}\" \"$@\"\n", git.display()),
        )?;
        fs::set_permissions(&shim, fs::Permissions::from_mode(0o755))?;
    }
    #[cfg(windows)]
    {
        let shim = directory.join("git.cmd");
        fs::write(shim, format!("@\"{}\" %*\r\n", git.display()))?;
    }
    Ok(())
}

fn isolated_path() -> Result<TempDir, Box<dyn Error>> {
    let bin_dir = tempfile::tempdir()?;
    let git = find_git()?;
    write_git_shim(&git, bin_dir.path())?;
    Ok(bin_dir)
}

fn init_repository(repo: &Path) -> Result<(), Box<dyn Error>> {
    let git = find_git()?;
    let output = Command::new(git)
        .args(["init", "-q", "-b", "main"])
        .current_dir(repo)
        .output()?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(Box::new(std::io::Error::other(format!(
            "git init failed: {detail}"
        ))));
    }
    Ok(())
}

fn run_scan(repo: &Path, bin_dir: &Path) -> Result<Output, Box<dyn Error>> {
    let output = Command::new(env!("CARGO_BIN_EXE_mimeograph"))
        .arg("scan")
        .current_dir(repo)
        .env("PATH", bin_dir)
        .output()?;
    Ok(output)
}

#[test]
fn python_pack_skips_listed_symlinks_in_scan_and_suppressions() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "src/real.py", "# noqa\n")?;
    let link_created = make_symlink(root, "src/link.py", "real.py")?;
    let listed = if link_created {
        vec!["src/real.py".to_owned(), "src/link.py".to_owned()]
    } else {
        vec!["src/real.py".to_owned()]
    };
    let ctx = context(root, "src", Some(listed), None, ScanMode::Strict);
    let result = outcome_value(PackTrait::scan(&PythonPack, &ctx))?;
    assert!(count_for(&result, "src/real.py", "py-no-comments") > 0);
    let link_diagnostic = "src/link.py: py-symlink-in-src: symbolic links are not allowed inside src/. Move the real file into src/ and import it with a normal path.";
    let expected_unchecked = if link_created {
        assert_eq!(count_for(&result, "src/link.py", "py-no-comments"), 0);
        assert_eq!(count_for(&result, "src/link.py", "py-symlink-in-src"), 1);
        assert_eq!(result.diagnostics, vec![link_diagnostic.to_owned()]);
        vec!["src/link.py".to_owned()]
    } else {
        assert_eq!(count_for(&result, "src/link.py", "py-symlink-in-src"), 0);
        assert_eq!(result.diagnostics, Vec::<String>::new());
        Vec::new()
    };
    assert_eq!(result.unchecked_files, expected_unchecked);
    assert!(
        result
            .diagnostics
            .iter()
            .all(|line| !line.starts_with("src/real.py:"))
    );
    let found = outcome_value(PackTrait::check_suppressions(&PythonPack, &ctx))?;
    assert_eq!(found, vec!["src/real.py".to_owned()]);
    Ok(())
}

#[test]
fn python_binary_scan_is_self_contained() -> Result<(), Box<dyn Error>> {
    let bin_dir = isolated_path()?;
    let repo = tempfile::tempdir()?;
    init_repository(repo.path())?;
    write_file(
        repo.path(),
        "mimeograph.json",
        r#"{"version":1,"sourceRoot":"src","packs":["python"]}"#,
    )?;
    write_file(
        repo.path(),
        "src/app.py",
        "def add(a: int, b: int) -> int:\n    return a + b\n",
    )?;
    assert!(!repo.path().join("rules").exists());
    assert!(!repo.path().join("sgconfig.yml").exists());
    let clean = run_scan(repo.path(), bin_dir.path())?;
    assert_eq!(clean.status.code(), Some(0));
    assert_eq!(clean.stdout, Vec::<u8>::new());
    assert_eq!(clean.stderr, Vec::<u8>::new());
    write_file(repo.path(), "src/bad.py", "# forbidden\n")?;
    let dirty = run_scan(repo.path(), bin_dir.path())?;
    assert_eq!(dirty.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&dirty.stdout).contains("error[py-no-comments]"));
    Ok(())
}

#[test]
fn go_pack_skips_listed_symlinks_in_scan_and_suppressions() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(root, "go.mod", "module example.com/app\n\ngo 1.27\n")?;
    write_file(
        root,
        "internal/real.go",
        "package app\n\n// nolint\nfunc alpha() {}\n",
    )?;
    let link_created = make_symlink(root, "internal/link.go", "real.go")?;
    let listed = if link_created {
        vec!["internal/real.go".to_owned(), "internal/link.go".to_owned()]
    } else {
        vec!["internal/real.go".to_owned()]
    };
    let ctx = context(root, "internal", Some(listed), None, ScanMode::Strict);
    let result = outcome_value(PackTrait::scan(&GoPack, &ctx))?;
    assert!(count_for(&result, "internal/real.go", "go-no-comments") > 0);
    let link_diagnostic = "internal/link.go: go-symlink-in-src: symbolic links are not allowed inside internal/. Move the real file into internal/ and import it with a normal path.";
    let expected_unchecked = if link_created {
        assert_eq!(count_for(&result, "internal/link.go", "go-no-comments"), 0);
        assert_eq!(
            count_for(&result, "internal/link.go", "go-symlink-in-src"),
            1
        );
        assert_eq!(result.diagnostics, vec![link_diagnostic.to_owned()]);
        vec!["internal/link.go".to_owned()]
    } else {
        assert_eq!(
            count_for(&result, "internal/link.go", "go-symlink-in-src"),
            0
        );
        assert_eq!(result.diagnostics, Vec::<String>::new());
        Vec::new()
    };
    assert_eq!(result.unchecked_files, expected_unchecked);
    assert!(
        result
            .diagnostics
            .iter()
            .all(|line| !line.starts_with("internal/real.go:"))
    );
    let found = outcome_value(PackTrait::check_suppressions(&GoPack, &ctx))?;
    assert_eq!(found, vec!["internal/real.go".to_owned()]);
    Ok(())
}

#[test]
fn go_binary_scan_is_self_contained() -> Result<(), Box<dyn Error>> {
    let bin_dir = isolated_path()?;
    let repo = tempfile::tempdir()?;
    init_repository(repo.path())?;
    write_file(
        repo.path(),
        "mimeograph.json",
        r#"{"version":1,"sourceRoot":"internal","packs":["go"]}"#,
    )?;
    write_file(repo.path(), "go.mod", "module example.com/app\n\ngo 1.27\n")?;
    write_file(
        repo.path(),
        "internal/app.go",
        "package app\n\nfunc Add(a int, b int) int {\n\treturn a + b\n}\n",
    )?;
    assert!(!repo.path().join("rules").exists());
    assert!(!repo.path().join("sgconfig.yml").exists());
    let clean = run_scan(repo.path(), bin_dir.path())?;
    assert_eq!(clean.status.code(), Some(0));
    assert_eq!(clean.stdout, Vec::<u8>::new());
    assert_eq!(clean.stderr, Vec::<u8>::new());
    write_file(
        repo.path(),
        "internal/bad.go",
        "package app\n\n// forbidden\nfunc Bad() {}\n",
    )?;
    let dirty = run_scan(repo.path(), bin_dir.path())?;
    assert_eq!(dirty.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&dirty.stdout).contains("error[go-no-comments]"));
    Ok(())
}
