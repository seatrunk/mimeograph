mod catalog;
mod scanner;

use std::error::Error;
use std::fmt::{self, Formatter};
use std::path::Path;

use ast_grep_config::RuleConfig;
use ast_grep_language::SupportLang;
use globset::GlobSet;

struct RuleSpec {
    id: &'static str,
    yaml: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanError {
    message: String,
}

impl ScanError {
    #[must_use]
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }

    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for ScanError {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl Error for ScanError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuleOutcome<T> {
    Value(T),
    Failure(ScanError),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanMatch {
    pub rule_id: String,
    pub message: String,
    pub line: usize,
    pub col: usize,
    pub end_line: usize,
    pub end_col: usize,
    pub text: String,
    pub line_text: String,
}

pub struct CompiledRule {
    config: RuleConfig<SupportLang>,
    files: Option<GlobSet>,
    ignores: Option<GlobSet>,
}

impl CompiledRule {
    #[must_use]
    pub fn id(&self) -> &str {
        &self.config.id
    }

    #[must_use]
    pub fn language(&self) -> SupportLang {
        self.config.language
    }

    #[must_use]
    pub fn message(&self) -> &str {
        &self.config.message
    }

    #[must_use]
    pub fn matches_path(&self, path: &str) -> bool {
        if self
            .ignores
            .as_ref()
            .is_some_and(|ignores| ignores.is_match(path))
        {
            return false;
        }
        self.files.as_ref().is_none_or(|files| files.is_match(path))
    }

    #[must_use]
    pub fn scan(&self, source: &str) -> RuleOutcome<Vec<ScanMatch>> {
        let root = match scanner::parse_document(source, self.language()) {
            RuleOutcome::Value(root) => root,
            RuleOutcome::Failure(error) => return RuleOutcome::Failure(error),
        };
        let mut matches = scanner::match_rule(self, &root, source);
        sort_matches(&mut matches);
        RuleOutcome::Value(matches)
    }
}

pub struct RuleSet {
    rules: Vec<CompiledRule>,
}

impl RuleSet {
    #[must_use]
    pub fn compile(source_root: &str) -> RuleOutcome<Self> {
        match scanner::compile_rules(source_root) {
            RuleOutcome::Value(rules) => RuleOutcome::Value(Self { rules }),
            RuleOutcome::Failure(error) => RuleOutcome::Failure(error),
        }
    }

    #[must_use]
    pub fn rules(&self) -> &[CompiledRule] {
        &self.rules
    }

    #[must_use]
    pub fn rule(&self, id: &str) -> Option<&CompiledRule> {
        self.rules.iter().find(|rule| rule.id() == id)
    }

    #[must_use]
    pub fn scan_source(&self, language: SupportLang, source: &str) -> RuleOutcome<Vec<ScanMatch>> {
        let has_rules = self.rules.iter().any(|rule| rule.language() == language);
        if !has_rules {
            return RuleOutcome::Value(Vec::new());
        }
        let root = match scanner::parse_document(source, language) {
            RuleOutcome::Value(root) => root,
            RuleOutcome::Failure(error) => return RuleOutcome::Failure(error),
        };
        let mut matches = Vec::new();
        for rule in &self.rules {
            if rule.language() == language {
                matches.extend(scanner::match_rule(rule, &root, source));
            }
        }
        sort_matches(&mut matches);
        RuleOutcome::Value(matches)
    }

    #[must_use]
    pub fn scan_file(&self, path: &str, source: &str) -> RuleOutcome<Vec<ScanMatch>> {
        let normalized_path = path.strip_prefix("./").unwrap_or(path);
        let Some(language) = language_for_path(normalized_path) else {
            return RuleOutcome::Value(Vec::new());
        };
        let has_rules = self
            .rules
            .iter()
            .any(|rule| rule.language() == language && rule.matches_path(normalized_path));
        if !has_rules {
            return RuleOutcome::Value(Vec::new());
        }
        let root = match scanner::parse_document(source, language) {
            RuleOutcome::Value(root) => root,
            RuleOutcome::Failure(error) => return RuleOutcome::Failure(error),
        };
        let mut matches = Vec::new();
        for rule in &self.rules {
            if rule.language() == language && rule.matches_path(normalized_path) {
                matches.extend(scanner::match_rule(rule, &root, source));
            }
        }
        sort_matches(&mut matches);
        RuleOutcome::Value(matches)
    }
}

#[must_use]
pub fn rewrite_rule_text(text: &str, source_root: &str) -> String {
    let replacement = format!("{source_root}/");
    let mut output = String::with_capacity(text.len());
    let mut block: Option<&str> = None;
    for (index, line) in text.split('\n').enumerate() {
        if index > 0 {
            output.push('\n');
        }
        if let Some(header) = header_name(line) {
            block = Some(header);
        }
        if matches!(block, Some("files" | "ignores" | "message")) {
            output.push_str(&line.replace("src/", &replacement));
        } else {
            output.push_str(line);
        }
    }
    output
}

#[must_use]
pub fn rust_parse_errors(source: &str) -> RuleOutcome<Vec<ScanMatch>> {
    let root = match scanner::parse_document(source, SupportLang::Rust) {
        RuleOutcome::Value(root) => root,
        RuleOutcome::Failure(error) => return RuleOutcome::Failure(error),
    };
    let mut errors = scanner::parse_errors(&root, source);
    sort_matches(&mut errors);
    RuleOutcome::Value(errors)
}

fn header_name(line: &str) -> Option<&str> {
    let (name, _) = line.split_once(':')?;
    if name.is_empty() {
        return None;
    }
    let is_header = name
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
    is_header.then_some(name)
}

fn language_for_path(path: &str) -> Option<SupportLang> {
    let extension = Path::new(path).extension()?.to_str()?;
    match extension {
        "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" => Some(SupportLang::Tsx),
        "py" | "pyi" => Some(SupportLang::Python),
        "go" => Some(SupportLang::Go),
        "rs" => Some(SupportLang::Rust),
        _ => None,
    }
}

fn sort_matches(matches: &mut [ScanMatch]) {
    matches.sort_by(|left, right| {
        left.line
            .cmp(&right.line)
            .then_with(|| left.col.cmp(&right.col))
            .then_with(|| left.rule_id.cmp(&right.rule_id))
    });
}
