use ast_grep_config::{DeserializeEnv, GlobalRules, RuleConfig, SerializableGlobalRule};
use ast_grep_core::AstGrep;
use ast_grep_core::tree_sitter::StrDoc;
use ast_grep_language::SupportLang;
use globset::{Glob, GlobBuilder, GlobSet, GlobSetBuilder};
use serde::{Deserialize, Serialize};

use super::catalog::{embedded_rules, load_specifier_yaml};
use super::rewrite_rule_text;
use super::{CompiledRule, RuleOutcome, ScanError, ScanMatch};

const PARSE_ERROR_MESSAGE: &str = "Rust files must parse without parser ERROR nodes; fix the syntax error reported by the Rust parser.";

#[derive(Deserialize)]
#[serde(untagged)]
enum GlobPattern {
    Glob(String),
    #[serde(rename_all = "camelCase")]
    Config {
        glob: String,
        #[serde(default)]
        case_insensitive: bool,
    },
}

pub(super) fn compile_rules(source_root: &str) -> RuleOutcome<Vec<CompiledRule>> {
    let utility_yaml = rewrite_rule_text(load_specifier_yaml(), source_root);
    let global_rule: SerializableGlobalRule<SupportLang> =
        match ast_grep_config::from_str(&utility_yaml) {
            Ok(rule) => rule,
            Err(error) => {
                return RuleOutcome::Failure(ScanError::new(format!(
                    "invalid global utility YAML: {error}"
                )));
            }
        };
    let global_rules: GlobalRules =
        match DeserializeEnv::<SupportLang>::parse_global_utils(vec![global_rule]) {
            Ok(parsed) => parsed,
            Err(error) => {
                return RuleOutcome::Failure(ScanError::new(format!(
                    "invalid global utility rule: {error}"
                )));
            }
        };

    let mut compiled = Vec::with_capacity(embedded_rules().len());
    for spec in embedded_rules() {
        let rule_id = spec.id;
        let yaml_text = rewrite_rule_text(spec.yaml, source_root);
        let configs =
            match ast_grep_config::from_yaml_string::<SupportLang>(&yaml_text, &global_rules) {
                Ok(configs) => configs,
                Err(error) => {
                    return RuleOutcome::Failure(ScanError::new(format!(
                        "invalid rule {rule_id}: {error}"
                    )));
                }
            };
        let config = match extract_single_config(configs, rule_id) {
            RuleOutcome::Value(config) => config,
            RuleOutcome::Failure(error) => return RuleOutcome::Failure(error),
        };
        let files = match build_glob_set(config.files.as_ref()) {
            RuleOutcome::Value(files) => files,
            RuleOutcome::Failure(error) => return RuleOutcome::Failure(error),
        };
        let ignores = match build_glob_set(config.ignores.as_ref()) {
            RuleOutcome::Value(ignores) => ignores,
            RuleOutcome::Failure(error) => return RuleOutcome::Failure(error),
        };
        compiled.push(CompiledRule {
            config,
            files,
            ignores,
        });
    }
    RuleOutcome::Value(compiled)
}

fn extract_single_config(
    mut configs: Vec<RuleConfig<SupportLang>>,
    rule_id: &str,
) -> RuleOutcome<RuleConfig<SupportLang>> {
    let Some(config) = configs.pop() else {
        return RuleOutcome::Failure(ScanError::new(format!(
            "rule {rule_id} has no YAML document"
        )));
    };
    if !configs.is_empty() {
        return RuleOutcome::Failure(ScanError::new(format!(
            "rule {rule_id} must define exactly one rule"
        )));
    }
    RuleOutcome::Value(config)
}

fn build_glob_set<T: Serialize>(patterns: Option<&T>) -> RuleOutcome<Option<GlobSet>> {
    let Some(patterns) = patterns else {
        return RuleOutcome::Value(None);
    };
    let value = match serde_json::to_value(patterns) {
        Ok(value) => value,
        Err(error) => {
            return RuleOutcome::Failure(ScanError::new(format!("invalid glob list: {error}")));
        }
    };
    let parsed: Vec<GlobPattern> = match serde_json::from_value(value) {
        Ok(parsed) => parsed,
        Err(error) => {
            return RuleOutcome::Failure(ScanError::new(format!("invalid glob list: {error}")));
        }
    };
    let mut builder = GlobSetBuilder::new();
    for pattern in parsed {
        let glob = match pattern {
            GlobPattern::Glob(glob) => Glob::new(&glob),
            GlobPattern::Config {
                glob,
                case_insensitive,
            } => GlobBuilder::new(&glob)
                .case_insensitive(case_insensitive)
                .build(),
        };
        match glob {
            Ok(glob) => {
                builder.add(glob);
            }
            Err(error) => {
                return RuleOutcome::Failure(ScanError::new(format!(
                    "invalid glob pattern: {error}"
                )));
            }
        }
    }
    match builder.build() {
        Ok(set) => RuleOutcome::Value(Some(set)),
        Err(error) => RuleOutcome::Failure(ScanError::new(format!("invalid glob set: {error}"))),
    }
}

pub(super) fn parse_document(
    source: &str,
    language: SupportLang,
) -> RuleOutcome<AstGrep<StrDoc<SupportLang>>> {
    match StrDoc::<SupportLang>::try_new(source, language) {
        Ok(doc) => {
            let root: AstGrep<StrDoc<SupportLang>> = AstGrep::doc(doc);
            RuleOutcome::Value(root)
        }
        Err(message) => RuleOutcome::Failure(ScanError::new(format!(
            "failed to parse document: {message}"
        ))),
    }
}

fn source_line(source: &str, line: usize) -> String {
    let text = source.split('\n').nth(line).unwrap_or("");
    text.strip_suffix('\r').unwrap_or(text).to_owned()
}

pub(super) fn match_rule(
    rule: &CompiledRule,
    root: &AstGrep<StrDoc<SupportLang>>,
    source: &str,
) -> Vec<ScanMatch> {
    let mut matches = Vec::new();
    for matched in root.root().find_all(&rule.config.matcher) {
        let start = matched.start_pos();
        let end = matched.end_pos();
        let node = matched.get_node();
        matches.push(ScanMatch {
            rule_id: rule.config.id.clone(),
            message: rule.config.message.clone(),
            line: start.line(),
            col: start.column(node),
            end_line: end.line(),
            end_col: end.column(node),
            text: matched.text().into_owned(),
            line_text: source_line(source, start.line()),
        });
    }
    matches
}

pub(super) fn parse_errors(root: &AstGrep<StrDoc<SupportLang>>, source: &str) -> Vec<ScanMatch> {
    let mut errors = Vec::new();
    for node in root.root().dfs() {
        if !node.is_error() {
            continue;
        }
        let start = node.start_pos();
        let end = node.end_pos();
        errors.push(ScanMatch {
            rule_id: "rs-parse-error".to_owned(),
            message: PARSE_ERROR_MESSAGE.to_owned(),
            line: start.line(),
            col: start.column(&node),
            end_line: end.line(),
            end_col: end.column(&node),
            text: node.text().into_owned(),
            line_text: source_line(source, start.line()),
        });
    }
    errors
}
