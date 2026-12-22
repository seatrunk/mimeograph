use std::collections::HashSet;
use std::error::Error;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use mimeograph::engine::{RuleOutcome, RuleSet, rewrite_rule_text};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
struct RuleTestSuite {
    id: String,
    #[serde(default)]
    valid: Vec<String>,
    #[serde(default)]
    invalid: Vec<String>,
}

fn value_or_error<T>(outcome: RuleOutcome<T>) -> Result<T, Box<dyn Error>> {
    match outcome {
        RuleOutcome::Value(value) => Ok(value),
        RuleOutcome::Failure(error) => Err(Box::new(error)),
    }
}

fn collect_test_files(dir: &Path, suites: &mut Vec<PathBuf>) -> Result<(), Box<dyn Error>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        entries.push(entry?);
    }
    entries.sort_by_key(std::fs::DirEntry::path);
    for entry in entries {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let is_tests = path.file_name().and_then(OsStr::to_str) == Some("__tests__");
        if is_tests {
            collect_suite_yaml(&path, suites)?;
        } else {
            collect_test_files(&path, suites)?;
        }
    }
    Ok(())
}

fn collect_suite_yaml(dir: &Path, suites: &mut Vec<PathBuf>) -> Result<(), Box<dyn Error>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        entries.push(entry?);
    }
    entries.sort_by_key(std::fs::DirEntry::path);
    for entry in entries {
        let path = entry.path();
        let is_suite = path.is_file()
            && path
                .file_name()
                .and_then(OsStr::to_str)
                .is_some_and(|name| name.ends_with("-test.yml"));
        if is_suite {
            suites.push(path);
        }
    }
    Ok(())
}

#[test]
fn embedded_rules_match_all_repository_suites() -> Result<(), Box<dyn Error>> {
    let rules = value_or_error(RuleSet::compile("src"))?;
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut suites = Vec::new();
    collect_test_files(&repo_root.join("rules"), &mut suites)?;
    suites.sort();
    assert_eq!(suites.len(), 31, "expected 31 rule test suites");
    assert_eq!(rules.rules().len(), 31, "expected 31 embedded rules");
    let mut seen_ids = HashSet::new();
    for suite_path in &suites {
        let text = fs::read_to_string(suite_path.as_path())?;
        let suite: RuleTestSuite = serde_saphyr::from_str(&text)?;
        let suite_id = suite.id.as_str();
        let rule = rules.rule(suite_id).ok_or_else(|| {
            std::io::Error::other(format!("missing embedded rule for suite {suite_id}"))
        })?;
        for (index, source) in suite.valid.iter().enumerate() {
            let matches = value_or_error(rule.scan(source))?;
            assert!(
                matches.is_empty(),
                "valid case {index} in suite {suite_id} matched: {matches:?}"
            );
        }
        for (index, source) in suite.invalid.iter().enumerate() {
            let matches = value_or_error(rule.scan(source))?;
            assert!(
                !matches.is_empty(),
                "invalid case {index} in suite {suite_id} did not match source: {source:?}"
            );
        }
        let inserted = seen_ids.insert(suite_id.to_owned());
        assert!(inserted, "duplicate suite {suite_id}");
    }
    assert_eq!(seen_ids.len(), 31, "expected 31 unique suite ids");
    for rule in rules.rules() {
        let rule_id = rule.id();
        assert!(
            seen_ids.contains(rule_id),
            "embedded rule {rule_id} has no test suite"
        );
    }
    Ok(())
}

#[test]
fn rewrite_rule_text_and_compile_honor_custom_source_root() -> Result<(), Box<dyn Error>> {
    let text = "id: sample\nmessage: \"use src/shared\"\nfiles:\n  - src/**\nignores:\n  - src/ignored/**\nrule:\n  pattern: src/keep\n";
    let rewritten = rewrite_rule_text(text, "app");
    let expected = "id: sample\nmessage: \"use app/shared\"\nfiles:\n  - app/**\nignores:\n  - app/ignored/**\nrule:\n  pattern: src/keep\n";
    assert_eq!(rewritten, expected);
    let rules = value_or_error(RuleSet::compile("app"))?;
    let shared = rules
        .rule("shared-no-features")
        .ok_or_else(|| std::io::Error::other("missing shared-no-features rule"))?;
    assert!(shared.matches_path("app/shared/x.ts"));
    assert!(!shared.matches_path("src/shared/x.ts"));
    assert!(
        shared
            .message()
            .contains("app/shared cannot depend on features")
    );
    let python = rules
        .rule("py-feature-boundaries")
        .ok_or_else(|| std::io::Error::other("missing py-feature-boundaries rule"))?;
    assert!(python.matches_path("app/pkg/a.py"));
    assert!(!python.matches_path("src/pkg/a.py"));
    Ok(())
}
