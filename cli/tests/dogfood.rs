use std::error::Error;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use mimeograph::core::error::Outcome;
use mimeograph::engine::{RuleOutcome, RuleSet, rust_parse_errors};
use mimeograph::packs::rust::Pack as RustPack;
use mimeograph::packs::{Pack as PackTrait, PackContext, ScanMode};

const RUST_RULE_IDS: [&str; 6] = [
    "rs-no-comments",
    "rs-no-panic-or-swallowed-err",
    "rs-no-shadow-prelude",
    "rs-no-suppression-attr",
    "rs-no-unsafe",
    "rs-string-escape",
];

const HYGIENE_RULE_IDS: [&str; 7] = [
    "rs-no-comments",
    "rs-no-panic-or-swallowed-err",
    "rs-no-shadow-prelude",
    "rs-no-suppression-attr",
    "rs-no-unsafe",
    "rs-string-escape",
    "rs-parse-error",
];

fn value_or_error<T>(outcome: RuleOutcome<T>) -> Result<T, Box<dyn Error>> {
    match outcome {
        RuleOutcome::Value(value) => Ok(value),
        RuleOutcome::Failure(error) => Err(Box::new(error)),
    }
}

fn outcome_value<T>(outcome: Outcome<T>) -> Result<T, Box<dyn Error>> {
    match outcome {
        Outcome::Value(value) => Ok(value),
        Outcome::Failure(error) => Err(Box::new(error)),
    }
}

fn collect_rust_files(dir: &Path, files: &mut Vec<PathBuf>) -> Result<(), Box<dyn Error>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        entries.push(entry?);
    }
    entries.sort_by_key(std::fs::DirEntry::path);
    for entry in entries {
        let path = entry.path();
        if path.is_dir() {
            collect_rust_files(&path, files)?;
        } else if path.is_file() && path.extension().and_then(OsStr::to_str) == Some("rs") {
            files.push(path);
        }
    }
    Ok(())
}

#[test]
fn cli_rust_sources_pass_embedded_rules_and_parse() -> Result<(), Box<dyn Error>> {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    collect_rust_files(&manifest_dir.join("src"), &mut files)?;
    collect_rust_files(&manifest_dir.join("tests"), &mut files)?;
    files.sort();
    assert!(!files.is_empty(), "expected Rust source files");
    let rules = value_or_error(RuleSet::compile("src"))?;
    for rule_id in RUST_RULE_IDS {
        assert!(
            rules.rule(rule_id).is_some(),
            "missing embedded Rust rule {rule_id}"
        );
    }
    for file in &files {
        let relative = file.strip_prefix(manifest_dir)?;
        let relative_text = relative.to_str().ok_or_else(|| {
            std::io::Error::other(format!("non-UTF-8 path: {}", relative.display()))
        })?;
        let source = fs::read_to_string(file.as_path())?;
        let matches = value_or_error(rules.scan_file(relative_text, &source))?;
        assert!(
            matches.is_empty(),
            "dogfood violations in {relative_text}: {matches:?}"
        );
        let parse_errors = value_or_error(rust_parse_errors(&source))?;
        assert!(
            parse_errors.is_empty(),
            "parse errors in {relative_text}: {parse_errors:?}"
        );
    }
    Ok(())
}

fn relative_paths(files: &[PathBuf], manifest_dir: &Path) -> Result<Vec<String>, Box<dyn Error>> {
    let mut paths = Vec::new();
    for file in files {
        let relative = file.strip_prefix(manifest_dir)?;
        let text = relative.to_str().ok_or_else(|| {
            std::io::Error::other(format!("non-UTF-8 path: {}", relative.display()))
        })?;
        paths.push(text.to_owned());
    }
    Ok(paths)
}

#[test]
fn cli_rust_sources_pass_rust_pack_hygiene_without_feature_boundaries() -> Result<(), Box<dyn Error>>
{
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    collect_rust_files(&manifest_dir.join("src"), &mut files)?;
    collect_rust_files(&manifest_dir.join("tests"), &mut files)?;
    files.sort();
    assert!(!files.is_empty(), "expected Rust source files");
    let relative = relative_paths(&files, manifest_dir)?;
    let ctx = PackContext {
        root: manifest_dir.to_path_buf(),
        source_root: "hygiene-only".to_owned(),
        files: Some(relative),
        paths: None,
        mode: ScanMode::Strict,
    };
    let result = outcome_value(RustPack::new().scan(&ctx))?;
    for (file, rules) in &result.counts {
        for (rule, count) in rules {
            if HYGIENE_RULE_IDS.contains(&rule.as_str()) {
                assert_eq!(*count, 0, "hygiene violation in {file}: {rule} x{count}");
            }
        }
    }
    let suppressed = outcome_value(RustPack::new().check_suppressions(&ctx))?;
    assert!(
        suppressed.is_empty(),
        "suppression violations: {suppressed:?}"
    );
    Ok(())
}
