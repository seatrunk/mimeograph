use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

use ast_grep_core::AstGrep;
use ast_grep_core::tree_sitter::StrDoc;
use ast_grep_language::SupportLang;

use crate::core::baseline::{Counts, add, compare_text};
use crate::core::error::CoreError;
use crate::core::output::{AstDiagnostic, Severity};
use crate::engine::{RuleOutcome, RuleSet, ScanMatch};
use crate::packs::{PackContext, ScanMode, ScanResult};

use super::boundary::{FeatureViolation, SyntaxCategory, SyntaxEntry, scan_boundary};
use super::lexer::{
    ClosureEvent, LexedIdentifier, byte_offset, closure_events, followed_by_double_colon,
    has_rs_suffix, is_member_access, lex_chars, lex_identifiers, line_of, next_non_whitespace,
    normalize_identifier, opens_closure_parameters, previous_non_whitespace,
};
use super::manifest::read_manifest;

const NO_COMMENTS_RULE_ID: &str = "rs-no-comments";
const UNSAFE_RULE_ID: &str = "rs-no-unsafe";
const PANIC_RULE_ID: &str = "rs-no-panic-or-swallowed-err";
const SHADOW_RULE_ID: &str = "rs-no-shadow-prelude";
const SYMLINK_RULE_ID: &str = "rs-symlink-in-src";
const PARSE_RULE_ID: &str = "rs-parse-error";

const NO_COMMENTS_MESSAGE: &str = "Rust files must not contain any comment or doc attribute. Remove every line and block comment (including doc comments, `ast-grep-ignore`, `///`, `//!`, `/** ... */`, `/*! ... */`) and any `#[doc = ...]` / `#![doc = ...]` attribute, including raw `r#doc` and attributes inside `cfg_attr`; documentation belongs outside the source file.";

const NO_UNSAFE_MESSAGE: &str = "Do not use `unsafe`: no `unsafe` blocks, functions, traits, impls or function pointer types, no `#[unsafe(...)]` attributes, no `extern` blocks (`foreign_mod_item`) and no `transmute` or `transmute_copy`. Keep code safe; declare FFI functions as safe `pub extern \"C\" fn` without `#[unsafe(...)]` and use safe function pointer types such as `extern \"C\" fn()`.";

const PANIC_MESSAGE: &str = "Do not panic or swallow fallible results in Rust: never call or reference `unwrap`, `expect`, `unwrap_unchecked`, `unwrap_err`, `expect_err` or `unwrap_err_unchecked` (including UFCS and `r#` names), never invoke `panic!`, `todo!`, `unimplemented!`, `unreachable!` or `dbg!` (including qualified and raw names), never leave an `Err(...)` match or `if let` arm with an empty or unit body, and never discard a call, macro or `await` with `let _ = ...;` or `_ = ...;`. Propagate errors with `?` or return them; assertions are allowed but their arguments are still audited.";

const SHADOW_MESSAGE: &str = "Do not shadow the Rust prelude in declarations, imports, parameters, generic parameters or bindings: rename so `Result`, `Ok`, `Err`, `Option`, `Some` and `None` are not introduced, and do not redefine the macros `panic`, `todo`, `unimplemented`, `unreachable`, `dbg`, `assert`, `assert_eq`, `assert_ne`, `debug_assert`, `debug_assert_eq` or `debug_assert_ne` with `macro_rules!`. Uses of the prelude variants in patterns (`None`, `Some(_)`, `Ok(v)`, `Err(e)`) are allowed.";

const PARSE_ERROR_MESSAGE: &str = "Rust files must parse without parser ERROR nodes; fix the syntax error reported by the Rust parser.";

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedRange {
    line: usize,
    start_byte: usize,
    end_byte: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MatchRecord {
    pub file: String,
    pub rule_id: String,
    pub start_byte: usize,
    pub end_byte: usize,
    pub line: usize,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParseErrorRecord {
    file: String,
    line: usize,
    start_byte: usize,
    end_byte: usize,
}

pub struct Analysis {
    links: Vec<String>,
    counts: Counts,
    records: Vec<MatchRecord>,
    diagnostics: Vec<String>,
    parse_errors: Vec<ParseErrorRecord>,
    suppression_files: Vec<String>,
}

pub(super) type Cache = Mutex<Option<CacheEntry>>;

const PHASE_CHECK_SUPPRESSIONS: u8 = 1;
const PHASE_SCAN: u8 = 2;
const PHASE_DESCRIBE: u8 = 4;

pub(super) struct CacheEntry {
    context: PackContext,
    analysis: Arc<Analysis>,
    used_phases: u8,
}

fn analyze_for_phase(
    ctx: &PackContext,
    cache: &Cache,
    phase: u8,
) -> Result<Arc<Analysis>, CoreError> {
    if let Ok(mut guard) = cache.lock() {
        let reuse = match guard.as_mut() {
            Some(entry) if entry.context == *ctx && (entry.used_phases & phase) == 0 => {
                entry.used_phases |= phase;
                Some(Arc::clone(&entry.analysis))
            }
            _ => None,
        };
        if let Some(analysis) = reuse {
            return Ok(analysis);
        }
        *guard = None;
    }
    Ok(Arc::new(analyze(ctx)?))
}

struct Accumulator {
    counts: Counts,
    seen: HashSet<(String, String, usize, usize)>,
    records: Vec<MatchRecord>,
    unsafe_ranges: HashMap<String, Vec<ParsedRange>>,
    matched_ranges: HashMap<(String, String), Vec<ParsedRange>>,
}

impl Accumulator {
    fn new() -> Self {
        Self {
            counts: Counts::new(),
            seen: HashSet::new(),
            records: Vec::new(),
            unsafe_ranges: HashMap::new(),
            matched_ranges: HashMap::new(),
        }
    }
}

fn symlink_message(source_root: &str) -> String {
    format!(
        "symbolic links are not allowed inside {source_root}/. Move the real file or directory into {source_root}/ and use a normal path."
    )
}

fn record_match(
    accumulator: &mut Accumulator,
    file: &str,
    rule_id: &str,
    range: &ParsedRange,
    message: &str,
) {
    let key = (
        file.to_owned(),
        rule_id.to_owned(),
        range.start_byte,
        range.end_byte,
    );
    if accumulator.seen.contains(&key) {
        return;
    }
    accumulator.seen.insert(key);
    add(&mut accumulator.counts, file, rule_id);
    accumulator.records.push(MatchRecord {
        file: file.to_owned(),
        rule_id: rule_id.to_owned(),
        start_byte: range.start_byte,
        end_byte: range.end_byte,
        line: range.line,
        message: message.to_owned(),
    });
}

fn add_matched_range(
    accumulator: &mut Accumulator,
    file: &str,
    rule_id: &str,
    range: &ParsedRange,
) {
    let key = (file.to_owned(), rule_id.to_owned());
    accumulator
        .matched_ranges
        .entry(key)
        .or_default()
        .push(range.clone());
}

fn is_covered_match(
    accumulator: &Accumulator,
    file: &str,
    rule_id: &str,
    start_byte: usize,
    end_byte: usize,
) -> bool {
    let key = (file.to_owned(), rule_id.to_owned());
    accumulator.matched_ranges.get(&key).is_some_and(|ranges| {
        ranges
            .iter()
            .any(|range| range.start_byte <= start_byte && end_byte <= range.end_byte)
    })
}

fn format_record(record: &MatchRecord) -> String {
    format!(
        "{}:{}: {}: {}",
        record.file,
        record.line + 1,
        record.rule_id,
        record.message
    )
}

fn parse_error_diagnostic(record: &ParseErrorRecord) -> String {
    format!(
        "{}:{}: {PARSE_RULE_ID}: {PARSE_ERROR_MESSAGE}",
        record.file,
        record.line + 1
    )
}

fn compare_records(left: &MatchRecord, right: &MatchRecord) -> Ordering {
    compare_text(&left.file, &right.file)
        .then_with(|| left.line.cmp(&right.line))
        .then_with(|| left.start_byte.cmp(&right.start_byte))
        .then_with(|| compare_text(&left.rule_id, &right.rule_id))
        .then_with(|| left.end_byte.cmp(&right.end_byte))
}

fn compare_parse_errors(left: &ParseErrorRecord, right: &ParseErrorRecord) -> Ordering {
    compare_text(&left.file, &right.file)
        .then_with(|| left.line.cmp(&right.line))
        .then_with(|| left.start_byte.cmp(&right.start_byte))
        .then_with(|| left.end_byte.cmp(&right.end_byte))
}

fn lstat(path: &Path) -> Result<Option<std::fs::Metadata>, CoreError> {
    match std::fs::symlink_metadata(path) {
        Ok(info) => Ok(Some(info)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(CoreError::new(error.to_string())),
    }
}

fn entry_name(entry: &std::fs::DirEntry) -> String {
    entry.file_name().to_string_lossy().into_owned()
}

fn read_lossy(path: &Path) -> Result<String, CoreError> {
    let bytes = std::fs::read(path).map_err(|error| CoreError::new(error.to_string()))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn wanted_rust_file(path: &str) -> bool {
    if !has_rs_suffix(path) {
        return false;
    }
    if path == "target" || path.starts_with("target/") {
        return false;
    }
    !path.split('/').any(|part| part == "node_modules")
}

fn is_rust_usable_file(root: &Path, path: &str) -> Result<bool, CoreError> {
    let parts: Vec<&str> = path.split('/').collect();
    let mut current = String::new();
    for (index, part) in parts.iter().enumerate() {
        if index == 0 {
            current.clear();
            current.push_str(part);
        } else {
            current.push('/');
            current.push_str(part);
        }
        let Some(info) = lstat(&root.join(&current))? else {
            return Ok(false);
        };
        let file_type = info.file_type();
        if index + 1 == parts.len() {
            return Ok(file_type.is_file() && !file_type.is_symlink());
        }
        if file_type.is_symlink() || !file_type.is_dir() {
            return Ok(false);
        }
    }
    Ok(false)
}

fn walk_rust_files(
    root: &Path,
    relative_dir: &str,
    depth: usize,
    found: &mut Vec<String>,
) -> Result<(), CoreError> {
    let absolute = if relative_dir.is_empty() {
        root.to_path_buf()
    } else {
        root.join(relative_dir)
    };
    let entries =
        std::fs::read_dir(&absolute).map_err(|error| CoreError::new(error.to_string()))?;
    for entry in entries {
        let entry = entry.map_err(|error| CoreError::new(error.to_string()))?;
        let name = entry_name(&entry);
        let relative = if relative_dir.is_empty() {
            name.clone()
        } else {
            format!("{relative_dir}/{name}")
        };
        let Some(info) = lstat(&root.join(&relative))? else {
            continue;
        };
        let file_type = info.file_type();
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if name == ".git" || name == "node_modules" {
                continue;
            }
            if depth == 0 && name == "target" {
                continue;
            }
            walk_rust_files(root, &relative, depth + 1, found)?;
            continue;
        }
        if file_type.is_file() && wanted_rust_file(&relative) {
            found.push(relative);
        }
    }
    Ok(())
}

fn collect_rust_files(ctx: &PackContext) -> Result<Vec<String>, CoreError> {
    if let Some(files) = &ctx.files {
        let mut selected: BTreeSet<String> = BTreeSet::new();
        for file in files {
            if wanted_rust_file(file) && is_rust_usable_file(&ctx.root, file)? {
                selected.insert(file.clone());
            }
        }
        return Ok(selected.into_iter().collect());
    }
    let mut found = Vec::new();
    walk_rust_files(&ctx.root, "", 0, &mut found)?;
    found.sort();
    Ok(found)
}

fn walk_source_links(
    cwd: &Path,
    relative_dir: &str,
    links: &mut Vec<String>,
) -> Result<(), CoreError> {
    let entries = std::fs::read_dir(cwd.join(relative_dir))
        .map_err(|error| CoreError::new(error.to_string()))?;
    for entry in entries {
        let entry = entry.map_err(|error| CoreError::new(error.to_string()))?;
        let name = entry_name(&entry);
        let relative = format!("{relative_dir}/{name}");
        let Some(info) = lstat(&cwd.join(&relative))? else {
            continue;
        };
        let file_type = info.file_type();
        if file_type.is_symlink() {
            links.push(relative);
            continue;
        }
        if !file_type.is_dir() {
            continue;
        }
        if name == ".git" || name == "node_modules" {
            continue;
        }
        if relative == "target" {
            continue;
        }
        walk_source_links(cwd, &relative, links)?;
    }
    Ok(())
}

fn source_links(cwd: &Path, source_root: &str) -> Result<Vec<String>, CoreError> {
    let mut links = Vec::new();
    let Some(root_info) = lstat(&cwd.join(source_root))? else {
        return Ok(links);
    };
    if root_info.file_type().is_symlink() {
        links.push(source_root.to_owned());
        return Ok(links);
    }
    if !root_info.is_dir() {
        return Ok(links);
    }
    walk_source_links(cwd, source_root, &mut links)?;
    links.sort();
    Ok(links)
}

fn adoption_links(
    cwd: &Path,
    source_root: &str,
    paths: &[String],
) -> Result<Vec<String>, CoreError> {
    let mut links: BTreeSet<String> = BTreeSet::new();
    let prefix = format!("{source_root}/");
    for path in paths {
        if path != source_root && !path.starts_with(&prefix) {
            continue;
        }
        let Some(info) = lstat(&cwd.join(path))? else {
            continue;
        };
        if info.file_type().is_symlink() {
            links.insert(path.clone());
        }
    }
    Ok(links.into_iter().collect())
}

fn collect_links(ctx: &PackContext) -> Result<Vec<String>, CoreError> {
    if ctx.mode == ScanMode::Strict || ctx.paths.is_none() {
        return source_links(&ctx.root, &ctx.source_root);
    }
    let paths = ctx.paths.as_deref().unwrap_or(&[]);
    adoption_links(&ctx.root, &ctx.source_root, paths)
}

fn compile_rules(source_root: &str) -> Result<RuleSet, CoreError> {
    match RuleSet::compile(source_root) {
        RuleOutcome::Value(rules) => Ok(rules),
        RuleOutcome::Failure(error) => Err(CoreError::new(error.message().to_owned())),
    }
}

fn parse_rust_ast(source: &str) -> Result<AstGrep<StrDoc<SupportLang>>, CoreError> {
    match StrDoc::<SupportLang>::try_new(source, SupportLang::Rust) {
        Ok(doc) => Ok(AstGrep::doc(doc)),
        Err(message) => Err(CoreError::new(format!(
            "failed to parse document: {message}"
        ))),
    }
}

fn char_index_at_line_col(source: &str, line: usize, column: usize) -> usize {
    let mut current_line = 0usize;
    let mut line_start = 0usize;
    for (index, character) in source.chars().enumerate() {
        if current_line == line {
            return line_start + column;
        }
        if character == '\n' {
            current_line += 1;
            line_start = index + 1;
        }
    }
    line_start + column
}

fn range_from_scan_match(source: &str, matched: &ScanMatch) -> ParsedRange {
    let char_index = char_index_at_line_col(source, matched.line, matched.col);
    let start_byte = byte_offset(source, char_index);
    ParsedRange {
        line: matched.line,
        start_byte,
        end_byte: start_byte.saturating_add(matched.text.len()),
    }
}

fn scan_rules(rules: &RuleSet, file: &str, source: &str) -> Result<Vec<ScanMatch>, CoreError> {
    match rules.scan_file(file, source) {
        RuleOutcome::Value(matches) => Ok(matches),
        RuleOutcome::Failure(error) => Err(CoreError::new(error.message().to_owned())),
    }
}

fn process_rule_matches(
    file: &str,
    source: &str,
    matches: &[ScanMatch],
    accumulator: &mut Accumulator,
) {
    for matched in matches {
        let range = range_from_scan_match(source, matched);
        if matched.rule_id == UNSAFE_RULE_ID {
            accumulator
                .unsafe_ranges
                .entry(file.to_owned())
                .or_default()
                .push(range.clone());
        }
        if matched.rule_id == NO_COMMENTS_RULE_ID {
            continue;
        }
        if matched.rule_id == PANIC_RULE_ID || matched.rule_id == SHADOW_RULE_ID {
            add_matched_range(accumulator, file, &matched.rule_id, &range);
        }
        let message = if matched.message.is_empty() {
            matched.rule_id.as_str()
        } else {
            matched.message.as_str()
        };
        record_match(accumulator, file, &matched.rule_id, &range, message);
    }
}

fn token_range(content: &str, token: &LexedIdentifier) -> ParsedRange {
    ParsedRange {
        line: line_of(content, token.start),
        start_byte: byte_offset(content, token.start),
        end_byte: byte_offset(content, token.end),
    }
}

fn add_unsafe_token_matches(
    contents: &HashMap<String, String>,
    files: &[String],
    accumulator: &mut Accumulator,
) {
    for file in files {
        let content = contents.get(file).map_or("", String::as_str);
        for token in lex_identifiers(content) {
            if token.text != "unsafe" {
                continue;
            }
            let range = token_range(content, &token);
            let covered = accumulator.unsafe_ranges.get(file).is_some_and(|ranges| {
                ranges.iter().any(|candidate| {
                    candidate.start_byte <= range.start_byte && range.end_byte <= candidate.end_byte
                })
            });
            if covered {
                continue;
            }
            record_match(accumulator, file, UNSAFE_RULE_ID, &range, NO_UNSAFE_MESSAGE);
        }
    }
}

fn add_panic_token_matches(
    contents: &HashMap<String, String>,
    files: &[String],
    accumulator: &mut Accumulator,
) {
    for file in files {
        let content = contents.get(file).map_or("", String::as_str);
        let chars: Vec<char> = content.chars().collect();
        for token in lex_chars(&chars) {
            let name = normalize_identifier(&token.text);
            let bang = next_non_whitespace(&chars, token.end);
            let is_method = matches!(
                name,
                "unwrap"
                    | "expect"
                    | "unwrap_unchecked"
                    | "unwrap_err"
                    | "expect_err"
                    | "unwrap_err_unchecked"
            ) && is_member_access(&chars, token.start);
            let is_macro = matches!(
                name,
                "panic" | "todo" | "unimplemented" | "unreachable" | "dbg"
            ) && chars.get(bang) == Some(&'!')
                && chars.get(bang + 1) != Some(&'=');
            if !is_method && !is_macro {
                continue;
            }
            let range = token_range(content, &token);
            if is_covered_match(
                accumulator,
                file,
                PANIC_RULE_ID,
                range.start_byte,
                range.end_byte,
            ) {
                continue;
            }
            record_match(accumulator, file, PANIC_RULE_ID, &range, PANIC_MESSAGE);
        }
    }
}

fn shadow_event_step(
    chars: &[char],
    events: &[ClosureEvent],
    event_index: &mut usize,
    in_closure_parameters: &mut bool,
    closure_depth: &mut usize,
    token_start: usize,
) {
    while let Some(event) = events.get(*event_index).copied() {
        if event.position >= token_start {
            break;
        }
        *event_index += 1;
        if event.character == '|' {
            if *in_closure_parameters {
                *in_closure_parameters = false;
                *closure_depth = 0;
            } else if opens_closure_parameters(chars, event.position) {
                *in_closure_parameters = true;
                *closure_depth = 0;
            }
            continue;
        }
        if !*in_closure_parameters {
            continue;
        }
        if matches!(event.character, '(' | '[' | '{' | '<') {
            *closure_depth += 1;
        } else {
            *closure_depth = (*closure_depth).saturating_sub(1);
        }
    }
}

struct ShadowFacts<'a> {
    previous_name: &'a str,
    next_name: &'a str,
    between: &'a [char],
    in_closure_parameters: bool,
    closure_depth: usize,
    use_seen: bool,
}

fn shadow_token_is_violation(
    chars: &[char],
    token: &LexedIdentifier,
    facts: &ShadowFacts<'_>,
) -> bool {
    let name = normalize_identifier(&token.text);
    let is_prelude = matches!(name, "Result" | "Ok" | "Err" | "Option" | "Some" | "None");
    let is_macro = matches!(
        name,
        "panic"
            | "todo"
            | "unimplemented"
            | "unreachable"
            | "dbg"
            | "assert"
            | "assert_eq"
            | "assert_ne"
            | "debug_assert"
            | "debug_assert_eq"
            | "debug_assert_ne"
    );
    if !is_prelude && !is_macro {
        return false;
    }
    if is_macro && facts.previous_name == "macro_rules" && facts.between.contains(&'!') {
        return true;
    }
    if !is_prelude {
        return false;
    }
    if matches!(
        facts.previous_name,
        "struct" | "enum" | "union" | "trait" | "type" | "fn" | "const" | "static" | "mod"
    ) {
        return true;
    }
    let after = next_non_whitespace(chars, token.end);
    let before = previous_non_whitespace(chars, token.start);
    let before_char = before.map_or(' ', |index| chars[index]);
    let after_char = chars.get(after).copied().unwrap_or(' ');
    let after_next = chars.get(after + 1).copied().unwrap_or(' ');
    let bound_name = matches!(name, "Result" | "Ok" | "Err" | "Option" | "Some");
    let let_or_for_binding = bound_name
        && matches!(facts.previous_name, "let" | "for")
        && !matches!(after_char, '(' | '{' | ':' | '|' | ',');
    let parameter_binding = bound_name
        && after_char == ':'
        && after_next != ':'
        && matches!(before_char, '(' | ',' | '|' | '<');
    let pipe_binding = bound_name
        && facts.in_closure_parameters
        && facts.closure_depth == 0
        && matches!(before_char, '|' | ',')
        && matches!(after_char, '|' | ',');
    let use_binding = facts.use_seen
        && facts.next_name != "as"
        && !parameter_binding
        && !followed_by_double_colon(chars, token.end);
    let_or_for_binding || parameter_binding || pipe_binding || use_binding
}

fn process_shadow_file(file: &str, content: &str, accumulator: &mut Accumulator) {
    let chars: Vec<char> = content.chars().collect();
    let tokens = lex_chars(&chars);
    let events = closure_events(&chars);
    let mut event_index = 0usize;
    let mut in_closure_parameters = false;
    let mut closure_depth = 0usize;
    let mut use_seen = false;
    for (index, token) in tokens.iter().enumerate() {
        shadow_event_step(
            &chars,
            &events,
            &mut event_index,
            &mut in_closure_parameters,
            &mut closure_depth,
            token.start,
        );
        let previous = if index > 0 {
            tokens.get(index - 1)
        } else {
            None
        };
        let next = tokens.get(index + 1);
        let between_start = previous.map_or(0, |entry| entry.end);
        let between = &chars[between_start..token.start];
        if between.contains(&';') {
            use_seen = false;
        }
        let name = normalize_identifier(&token.text);
        let previous_name = previous.map_or("", |entry| normalize_identifier(&entry.text));
        let next_name = next.map_or("", |entry| normalize_identifier(&entry.text));
        if name == "use" {
            use_seen = true;
        }
        let facts = ShadowFacts {
            previous_name,
            next_name,
            between,
            in_closure_parameters,
            closure_depth,
            use_seen,
        };
        if !shadow_token_is_violation(&chars, token, &facts) {
            continue;
        }
        let range = token_range(content, token);
        if is_covered_match(
            accumulator,
            file,
            SHADOW_RULE_ID,
            range.start_byte,
            range.end_byte,
        ) {
            continue;
        }
        record_match(accumulator, file, SHADOW_RULE_ID, &range, SHADOW_MESSAGE);
    }
}

fn add_shadow_token_matches(
    contents: &HashMap<String, String>,
    files: &[String],
    accumulator: &mut Accumulator,
) {
    for file in files {
        let content = contents.get(file).map_or("", String::as_str);
        process_shadow_file(file, content, accumulator);
    }
}

fn boundary_kind(kind: &str) -> bool {
    matches!(
        kind,
        "use_declaration"
            | "scoped_identifier"
            | "mod_item"
            | "function_item"
            | "struct_item"
            | "enum_item"
            | "union_item"
            | "trait_item"
            | "type_item"
            | "const_item"
            | "static_item"
    )
}

fn traverse_source(
    file: &str,
    source: &str,
    accumulator: &mut Accumulator,
    suppression_files: &mut BTreeSet<String>,
    parse_errors: &mut Vec<ParseErrorRecord>,
    parse_seen: &mut HashSet<(String, usize, usize)>,
    syntax_entries: &mut Vec<SyntaxEntry>,
) -> Result<(), CoreError> {
    let ast = parse_rust_ast(source)?;
    let root = ast.root();
    for node in root.dfs() {
        let kind_cow = node.kind();
        let kind = kind_cow.as_ref();
        let range = node.range();
        let line = node.start_pos().line();
        if kind == "line_comment" || kind == "block_comment" {
            let text = node.text().into_owned();
            if text.starts_with("//") || text.starts_with("/*") {
                if text.contains("ast-grep-ignore") {
                    suppression_files.insert(file.to_owned());
                }
                record_match(
                    accumulator,
                    file,
                    NO_COMMENTS_RULE_ID,
                    &ParsedRange {
                        line,
                        start_byte: range.start,
                        end_byte: range.end,
                    },
                    NO_COMMENTS_MESSAGE,
                );
            }
        } else if kind == "attribute" {
            let text = node.text().into_owned();
            if super::lexer::has_suppression_attribute(&text) {
                suppression_files.insert(file.to_owned());
            }
            for token in lex_identifiers(&text) {
                if normalize_identifier(&token.text) != "doc" {
                    continue;
                }
                let start_byte = range.start.saturating_add(byte_offset(&text, token.start));
                let end_byte = start_byte.saturating_add(token.text.len());
                record_match(
                    accumulator,
                    file,
                    NO_COMMENTS_RULE_ID,
                    &ParsedRange {
                        line: line.saturating_add(line_of(&text, token.start)),
                        start_byte,
                        end_byte,
                    },
                    NO_COMMENTS_MESSAGE,
                );
            }
            syntax_entries.push(SyntaxEntry {
                file: file.to_owned(),
                text,
                line,
                start_byte: range.start,
                end_byte: range.end,
                category: SyntaxCategory::Attribute,
            });
        }
        if boundary_kind(kind) {
            syntax_entries.push(SyntaxEntry {
                file: file.to_owned(),
                text: node.text().into_owned(),
                line,
                start_byte: range.start,
                end_byte: range.end,
                category: SyntaxCategory::Syntax,
            });
        }
        if node.is_error() {
            let key = (file.to_owned(), range.start, range.end);
            if parse_seen.insert(key) {
                parse_errors.push(ParseErrorRecord {
                    file: file.to_owned(),
                    line,
                    start_byte: range.start,
                    end_byte: range.end,
                });
            }
        }
    }
    Ok(())
}

fn analyze(ctx: &PackContext) -> Result<Analysis, CoreError> {
    let manifest = read_manifest(&ctx.root)?;
    let files = collect_rust_files(ctx)?;
    let links = collect_links(ctx)?;
    let mut accumulator = Accumulator::new();
    let mut suppression_files: BTreeSet<String> = BTreeSet::new();
    let mut parse_errors = Vec::new();
    let mut parse_seen: HashSet<(String, usize, usize)> = HashSet::new();
    let mut syntax_entries = Vec::new();
    let link_message = symlink_message(&ctx.source_root);
    for link in &links {
        record_match(
            &mut accumulator,
            link,
            SYMLINK_RULE_ID,
            &ParsedRange {
                line: 0,
                start_byte: 0,
                end_byte: 0,
            },
            &link_message,
        );
    }
    if !files.is_empty() {
        let mut contents: HashMap<String, String> = HashMap::new();
        for file in &files {
            contents.insert(file.clone(), read_lossy(&ctx.root.join(file))?);
        }
        let rules = compile_rules(&ctx.source_root)?;
        for file in &files {
            let source = contents.get(file).map_or("", String::as_str);
            let matches = scan_rules(&rules, file, source)?;
            process_rule_matches(file, source, &matches, &mut accumulator);
        }
        for file in &files {
            let source = contents.get(file).map_or("", String::as_str);
            traverse_source(
                file,
                source,
                &mut accumulator,
                &mut suppression_files,
                &mut parse_errors,
                &mut parse_seen,
                &mut syntax_entries,
            )?;
        }
        add_unsafe_token_matches(&contents, &files, &mut accumulator);
        add_panic_token_matches(&contents, &files, &mut accumulator);
        add_shadow_token_matches(&contents, &files, &mut accumulator);
        let boundary_matches =
            scan_boundary(ctx, &files, &syntax_entries, &manifest.crate_prefixes)?;
        for matched in boundary_matches {
            let FeatureViolation {
                file,
                rule_id,
                start_byte,
                end_byte,
                line,
                message,
            } = matched;
            record_match(
                &mut accumulator,
                &file,
                rule_id,
                &ParsedRange {
                    line,
                    start_byte,
                    end_byte,
                },
                message,
            );
        }
    }
    parse_errors.sort_by(compare_parse_errors);
    let mut records = accumulator.records;
    records.sort_by(compare_records);
    let diagnostics = records.iter().map(format_record).collect();
    Ok(Analysis {
        links,
        counts: accumulator.counts,
        records,
        diagnostics,
        parse_errors,
        suppression_files: suppression_files.into_iter().collect(),
    })
}

fn ensure_no_parse_errors(analysis: &Analysis) -> Result<(), CoreError> {
    if analysis.parse_errors.is_empty() {
        return Ok(());
    }
    let mut files: Vec<&str> = Vec::new();
    for error in &analysis.parse_errors {
        if !files.contains(&error.file.as_str()) {
            files.push(error.file.as_str());
        }
    }
    let mut parts: Vec<String> = Vec::new();
    for file in files {
        for error in analysis
            .parse_errors
            .iter()
            .filter(|error| error.file.as_str() == file)
        {
            parts.push(parse_error_diagnostic(error));
        }
        let recognized: Vec<String> = analysis
            .records
            .iter()
            .filter(|record| record.file.as_str() == file)
            .map(format_record)
            .collect();
        if !recognized.is_empty() {
            parts.push(format!(
                "recognized diagnostics in {file}: {}",
                recognized.join(" | ")
            ));
        }
    }
    Err(CoreError::new(format!(
        "Rust parse error ({PARSE_RULE_ID}) in examined files: {}",
        parts.join("\n")
    )))
}

pub fn prepare(ctx: &PackContext, cache: &Cache) -> Result<(), CoreError> {
    if let Ok(mut guard) = cache.lock() {
        *guard = None;
    }
    let analysis = Arc::new(analyze(ctx)?);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(CacheEntry {
            context: ctx.clone(),
            analysis: Arc::clone(&analysis),
            used_phases: 0,
        });
    }
    if ctx.mode == ScanMode::Adoption {
        ensure_no_parse_errors(&analysis)?;
    }
    Ok(())
}

pub fn scan(ctx: &PackContext, cache: &Cache) -> Result<ScanResult, CoreError> {
    let analysis = analyze_for_phase(ctx, cache, PHASE_SCAN)?;
    if ctx.mode == ScanMode::Adoption {
        ensure_no_parse_errors(&analysis)?;
        return Ok(ScanResult {
            counts: analysis.counts.clone(),
            diagnostics: analysis.diagnostics.clone(),
            status: None,
            unchecked_files: analysis.links.clone(),
        });
    }
    let mut counts = analysis.counts.clone();
    let parse_records: Vec<MatchRecord> = analysis
        .parse_errors
        .iter()
        .map(|error| MatchRecord {
            file: error.file.clone(),
            rule_id: PARSE_RULE_ID.to_owned(),
            start_byte: error.start_byte,
            end_byte: error.end_byte,
            line: error.line,
            message: PARSE_ERROR_MESSAGE.to_owned(),
        })
        .collect();
    for error in &analysis.parse_errors {
        add(&mut counts, &error.file, PARSE_RULE_ID);
    }
    if parse_records.is_empty() {
        return Ok(ScanResult {
            counts,
            diagnostics: analysis.diagnostics.clone(),
            status: None,
            unchecked_files: analysis.links.clone(),
        });
    }
    let mut records = analysis.records.clone();
    records.extend(parse_records);
    records.sort_by(compare_records);
    let diagnostics = records.iter().map(format_record).collect();
    Ok(ScanResult {
        counts,
        diagnostics,
        status: None,
        unchecked_files: analysis.links.clone(),
    })
}

pub fn check_suppressions(ctx: &PackContext, cache: &Cache) -> Result<Vec<String>, CoreError> {
    let analysis = analyze_for_phase(ctx, cache, PHASE_CHECK_SUPPRESSIONS)?;
    if ctx.mode == ScanMode::Adoption {
        ensure_no_parse_errors(&analysis)?;
    }
    Ok(analysis.suppression_files.clone())
}

fn diagnostic_for_record(record: &MatchRecord) -> AstDiagnostic {
    AstDiagnostic {
        file: record.file.clone(),
        rule_id: record.rule_id.clone(),
        message: record.message.clone(),
        line: record.line,
        col: 0,
        end_line: record.line,
        end_col: 0,
        text: String::new(),
        severity: Severity::Error,
    }
}

fn diagnostic_for_parse_error(record: &ParseErrorRecord) -> AstDiagnostic {
    AstDiagnostic {
        file: record.file.clone(),
        rule_id: PARSE_RULE_ID.to_owned(),
        message: PARSE_ERROR_MESSAGE.to_owned(),
        line: record.line,
        col: 0,
        end_line: record.line,
        end_col: 0,
        text: String::new(),
        severity: Severity::Warning,
    }
}

pub fn describe(
    ctx: &PackContext,
    files: Option<&[String]>,
    cache: &Cache,
) -> Result<Vec<AstDiagnostic>, CoreError> {
    if let Some(selected) = files {
        if selected.is_empty() {
            return Ok(Vec::new());
        }
        if ctx.mode == ScanMode::Adoption && (ctx.files.is_some() || ctx.paths.is_some()) {
            return Ok(Vec::new());
        }
    }
    let analysis = analyze_for_phase(ctx, cache, PHASE_DESCRIBE)?;
    let Some(selected) = files else {
        let mut diagnostics: Vec<AstDiagnostic> =
            analysis.records.iter().map(diagnostic_for_record).collect();
        diagnostics.extend(analysis.parse_errors.iter().map(diagnostic_for_parse_error));
        return Ok(diagnostics);
    };
    let mut diagnostics: Vec<AstDiagnostic> = analysis
        .records
        .iter()
        .filter(|record| selected.iter().any(|file| file == &record.file))
        .map(diagnostic_for_record)
        .collect();
    diagnostics.extend(
        analysis
            .parse_errors
            .iter()
            .filter(|record| selected.iter().any(|file| file == &record.file))
            .map(diagnostic_for_parse_error),
    );
    Ok(diagnostics)
}
