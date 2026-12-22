use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::LazyLock;

use regex::Regex;

use crate::core::error::CoreError;
use crate::packs::PackContext;

use super::lexer::{
    byte_offset, has_rs_suffix, is_identifier_continue, is_identifier_start, is_whitespace,
    lex_chars, lex_identifiers, line_of, next_non_whitespace, normalize_identifier,
    raw_string_hash_count, skip_block_comment, skip_char_literal, skip_quoted, skip_raw_string,
    starts_with_chars,
};

pub const BOUNDARY_RULE_ID: &str = "rs-feature-boundaries";

const PATH_ATTRIBUTE_MESSAGE: &str = "Rust feature boundaries forbid `#[path = ...]` and `#![path = ...]` attributes (including raw `r#path` and attributes inside `cfg_attr`); keep each module at its normal file path.";
const INCLUDE_MESSAGE: &str = "Rust feature boundaries forbid `include!(...)` in source files; move the included code into a real module file.";
const FEATURE_MOD_MESSAGE: &str = "Modules inside a feature must stay private and use a separate file (`mod name;`); visibility modifiers on `mod` and inline `mod name { ... }` bodies outside `#[cfg(test)]` are forbidden.";
const SHARED_MESSAGE: &str = "Files under shared cannot reference `features` (including a feature root); keep shared independent of features.";
const FEATURE_ROOT_MESSAGE: &str = "Use-of-feature boundary violation: access another feature only through its root public exports; feature submodules, private root items and unresolved root names are not reachable from outside the feature.";
const GLOB_MESSAGE: &str = "Rust feature boundaries forbid glob imports of `features` or of another feature (`features::*`, `features::<name>::*`).";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyntaxCategory {
    Attribute,
    Syntax,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyntaxEntry {
    pub file: String,
    pub text: String,
    pub line: usize,
    pub start_byte: usize,
    pub end_byte: usize,
    pub category: SyntaxCategory,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeatureViolation {
    pub file: String,
    pub rule_id: &'static str,
    pub start_byte: usize,
    pub end_byte: usize,
    pub line: usize,
    pub message: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UseTokenKind {
    Ident,
    Punct,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UseToken {
    kind: UseTokenKind,
    text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UseLeaf {
    segments: Vec<String>,
    alias: Option<String>,
    glob: bool,
}

struct ParsedUse {
    exported: bool,
    leaves: Vec<UseLeaf>,
}

#[derive(Debug, Clone)]
struct FeatureInfo {
    name: String,
    root_files: BTreeSet<String>,
    member_files: BTreeSet<String>,
    submodules: BTreeSet<String>,
    exports: BTreeMap<String, String>,
}

impl FeatureInfo {
    fn new(name: String) -> Self {
        Self {
            name,
            root_files: BTreeSet::new(),
            member_files: BTreeSet::new(),
            submodules: BTreeSet::new(),
            exports: BTreeMap::new(),
        }
    }
}

#[derive(Default)]
struct FileSyntax {
    attributes: Vec<SyntaxEntry>,
    mods: Vec<SyntaxEntry>,
    uses: Vec<SyntaxEntry>,
    items: Vec<SyntaxEntry>,
    scoped: Vec<SyntaxEntry>,
}

struct ResolveContext<'a> {
    module_segments: &'a [String],
    aliases: &'a BTreeMap<String, Vec<String>>,
    crate_prefixes: &'a BTreeSet<String>,
}

struct ItemDeclaration {
    name: String,
    kind: String,
    exported: bool,
}

struct FeatureMembership {
    name: String,
    root: bool,
}

static MOD_TEXT_RE: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
    Regex::new(r"(?s)^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?mod\s+(?:r#)?[A-Za-z_][A-Za-z0-9_]*")
});
static USE_TEXT_RE: LazyLock<Result<Regex, regex::Error>> =
    LazyLock::new(|| Regex::new(r"(?s)^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?use\s+"));
static ITEM_TEXT_RE: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
    Regex::new(
        r#"(?s)^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?(?:(?:default|const|async|unsafe|extern)\b\s*(?:"[^"]*"\s*)?)*(?:fn|struct|enum|union|trait|type|const|static)\b"#,
    )
});
static MOD_NAME_RE: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
    Regex::new(r"(?s)^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?mod\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)")
});
static MOD_VISIBILITY_RE: LazyLock<Result<Regex, regex::Error>> =
    LazyLock::new(|| Regex::new(r"(?s)^\s*pub\s*(?:\([^)]*\)\s*)?mod\b"));
static MOD_INLINE_RE: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
    Regex::new(r"(?s)^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?mod\s+(?:r#)?[A-Za-z_][A-Za-z0-9_]*\s*\{")
});
static VISIBILITY_PAREN_RE: LazyLock<Result<Regex, regex::Error>> =
    LazyLock::new(|| Regex::new(r"(?s)^pub\s*\(\s*([^)]*?)\s*\)\s*"));
static VISIBILITY_RE: LazyLock<Result<Regex, regex::Error>> =
    LazyLock::new(|| Regex::new(r"(?s)^pub\s+"));

fn compiled_regex(expression: &LazyLock<Result<Regex, regex::Error>>) -> Result<&Regex, CoreError> {
    match expression.as_ref() {
        Ok(regex) => Ok(regex),
        Err(error) => Err(CoreError::new(format!("invalid static regex: {error}"))),
    }
}

fn matches_pattern(
    expression: &LazyLock<Result<Regex, regex::Error>>,
    text: &str,
) -> Result<bool, CoreError> {
    Ok(compiled_regex(expression)?.is_match(text))
}

fn parse_path_segments(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut segments = Vec::new();
    let mut cursor = 0usize;
    while cursor < chars.len() {
        let character = chars[cursor];
        if is_whitespace(character) || character == ':' {
            cursor += 1;
            continue;
        }
        if character == '<' {
            let mut depth = 1usize;
            cursor += 1;
            while cursor < chars.len() && depth > 0 {
                let current = chars[cursor];
                if current == '<' {
                    depth += 1;
                } else if current == '>' {
                    depth -= 1;
                }
                cursor += 1;
            }
            continue;
        }
        if character == 'r'
            && chars.get(cursor + 1) == Some(&'#')
            && chars
                .get(cursor + 2)
                .is_some_and(|next| is_identifier_start(*next))
        {
            let mut end = cursor + 3;
            while end < chars.len() && is_identifier_continue(chars[end]) {
                end += 1;
            }
            let segment: String = chars[cursor..end].iter().collect();
            segments.push(normalize_identifier(&segment).to_owned());
            cursor = end;
            continue;
        }
        if is_identifier_start(character) {
            let mut end = cursor + 1;
            while end < chars.len() && is_identifier_continue(chars[end]) {
                end += 1;
            }
            let segment: String = chars[cursor..end].iter().collect();
            segments.push(normalize_identifier(&segment).to_owned());
            cursor = end;
            continue;
        }
        cursor += 1;
    }
    segments
}

fn tokenize_use(text: &str) -> Vec<UseToken> {
    let chars: Vec<char> = text.chars().collect();
    let mut tokens = Vec::new();
    let mut cursor = 0usize;
    while cursor < chars.len() {
        let character = chars[cursor];
        if is_whitespace(character) {
            cursor += 1;
            continue;
        }
        if starts_with_chars(&chars, cursor, "//") {
            let mut newline = cursor + 2;
            while newline < chars.len() && chars[newline] != '\n' {
                newline += 1;
            }
            cursor = if newline == chars.len() {
                chars.len()
            } else {
                newline + 1
            };
            continue;
        }
        if starts_with_chars(&chars, cursor, "/*") {
            cursor = skip_block_comment(&chars, cursor);
            continue;
        }
        if starts_with_chars(&chars, cursor, "::") {
            tokens.push(UseToken {
                kind: UseTokenKind::Punct,
                text: "::".to_owned(),
            });
            cursor += 2;
            continue;
        }
        if "{}*,;()".contains(character) {
            tokens.push(UseToken {
                kind: UseTokenKind::Punct,
                text: character.to_string(),
            });
            cursor += 1;
            continue;
        }
        if character == 'r'
            && chars.get(cursor + 1) == Some(&'#')
            && chars
                .get(cursor + 2)
                .is_some_and(|next| is_identifier_start(*next))
        {
            let mut end = cursor + 3;
            while end < chars.len() && is_identifier_continue(chars[end]) {
                end += 1;
            }
            let text: String = chars[cursor..end].iter().collect();
            tokens.push(UseToken {
                kind: UseTokenKind::Ident,
                text: normalize_identifier(&text).to_owned(),
            });
            cursor = end;
            continue;
        }
        if is_identifier_start(character) {
            let mut end = cursor + 1;
            while end < chars.len() && is_identifier_continue(chars[end]) {
                end += 1;
            }
            tokens.push(UseToken {
                kind: UseTokenKind::Ident,
                text: chars[cursor..end].iter().collect(),
            });
            cursor = end;
            continue;
        }
        cursor += 1;
    }
    tokens
}

struct UseParser {
    tokens: Vec<UseToken>,
    cursor: usize,
    leaves: Vec<UseLeaf>,
}

impl UseParser {
    fn add_leaf(&mut self, segments: Vec<String>, alias: Option<String>, glob: bool) {
        self.leaves.push(UseLeaf {
            segments,
            alias,
            glob,
        });
    }

    fn parse_as_alias(&mut self) -> Option<String> {
        let as_token = self.tokens.get(self.cursor);
        let matches_as =
            as_token.is_some_and(|token| token.kind == UseTokenKind::Ident && token.text == "as");
        if !matches_as {
            return None;
        }
        self.cursor += 1;
        let alias_token = self.tokens.get(self.cursor);
        if let Some(token) = alias_token
            && token.kind == UseTokenKind::Ident
        {
            self.cursor += 1;
            return Some(normalize_identifier(&token.text).to_owned());
        }
        None
    }

    fn parse_group(&mut self, prefix: &[String]) {
        while self.cursor < self.tokens.len() {
            let Some(token) = self.tokens.get(self.cursor) else {
                return;
            };
            if token.kind == UseTokenKind::Punct && token.text == "}" {
                self.cursor += 1;
                return;
            }
            if token.kind == UseTokenKind::Punct && token.text == "," {
                self.cursor += 1;
                continue;
            }
            if token.kind == UseTokenKind::Punct && token.text == ";" {
                return;
            }
            let before = self.cursor;
            self.parse_one(prefix);
            if self.cursor == before {
                self.cursor += 1;
            }
        }
    }

    fn parse_one(&mut self, prefix: &[String]) {
        let mut segments = prefix.to_vec();
        while self.cursor < self.tokens.len() {
            let Some(token) = self.tokens.get(self.cursor).cloned() else {
                return;
            };
            if token.kind == UseTokenKind::Punct {
                match token.text.as_str() {
                    "*" => {
                        segments.push("*".to_owned());
                        self.add_leaf(segments, None, true);
                        self.cursor += 1;
                        return;
                    }
                    "{" => {
                        self.cursor += 1;
                        self.parse_group(&segments);
                        return;
                    }
                    "," | ";" | "}" => return,
                    _ => {
                        self.cursor += 1;
                        continue;
                    }
                }
            }
            let name = normalize_identifier(&token.text).to_owned();
            if name == "as" {
                let alias = self.parse_as_alias();
                self.add_leaf(segments, alias, false);
                return;
            }
            let next = self.tokens.get(self.cursor + 1);
            let next_is_path = next.is_some_and(|candidate| {
                candidate.kind == UseTokenKind::Punct && candidate.text == "::"
            });
            if name == "self" && !next_is_path {
                self.cursor += 1;
                let alias = self.parse_as_alias();
                self.add_leaf(segments, alias, false);
                return;
            }
            segments.push(name);
            self.cursor += 1;
            let after = self.tokens.get(self.cursor);
            if after.is_some_and(|candidate| {
                candidate.kind == UseTokenKind::Punct && candidate.text == "::"
            }) {
                self.cursor += 1;
                let branch = self.tokens.get(self.cursor);
                if branch.is_some_and(|candidate| {
                    candidate.kind == UseTokenKind::Punct && candidate.text == "*"
                }) {
                    let mut glob_segments = segments;
                    glob_segments.push("*".to_owned());
                    self.add_leaf(glob_segments, None, true);
                    self.cursor += 1;
                    return;
                }
                if branch.is_some_and(|candidate| {
                    candidate.kind == UseTokenKind::Punct && candidate.text == "{"
                }) {
                    self.cursor += 1;
                    self.parse_group(&segments);
                    return;
                }
                continue;
            }
            if after.is_some_and(|candidate| {
                candidate.kind == UseTokenKind::Ident && candidate.text == "as"
            }) {
                let alias = self.parse_as_alias();
                self.add_leaf(segments, alias, false);
                return;
            }
            self.add_leaf(segments, None, false);
            return;
        }
    }
}

fn parse_use_text(text: &str) -> ParsedUse {
    let tokens = tokenize_use(text);
    let mut use_index: Option<usize> = None;
    for (index, token) in tokens.iter().enumerate() {
        if token.kind == UseTokenKind::Ident && token.text == "use" {
            use_index = Some(index);
            break;
        }
    }
    let Some(use_index) = use_index else {
        return ParsedUse {
            exported: false,
            leaves: Vec::new(),
        };
    };
    let prefix_tokens = &tokens[..use_index];
    let exported = (prefix_tokens.len() == 1
        && prefix_tokens
            .first()
            .is_some_and(|token| token.kind == UseTokenKind::Ident && token.text == "pub"))
        || (prefix_tokens.len() == 4
            && prefix_tokens
                .first()
                .is_some_and(|token| token.kind == UseTokenKind::Ident && token.text == "pub")
            && prefix_tokens
                .get(1)
                .is_some_and(|token| token.kind == UseTokenKind::Punct && token.text == "(")
            && prefix_tokens
                .get(2)
                .is_some_and(|token| token.kind == UseTokenKind::Ident && token.text == "crate")
            && prefix_tokens
                .get(3)
                .is_some_and(|token| token.kind == UseTokenKind::Punct && token.text == ")"));
    let mut parser = UseParser {
        tokens,
        cursor: use_index + 1,
        leaves: Vec::new(),
    };
    parser.parse_one(&[]);
    ParsedUse {
        exported,
        leaves: parser.leaves,
    }
}

fn local_name_for_leaf(leaf: &UseLeaf, resolved: Option<&[String]>) -> Option<String> {
    if let Some(alias) = &leaf.alias {
        return Some(alias.clone());
    }
    if leaf.glob {
        return None;
    }
    if let Some(last) = leaf.segments.last()
        && last != "self"
        && last != "*"
    {
        return Some(normalize_identifier(last).to_owned());
    }
    if let Some(resolved) = resolved
        && let Some(last) = resolved.last()
    {
        return Some(last.clone());
    }
    None
}

fn resolve_path(segments: &[String], context: &ResolveContext<'_>) -> Option<Vec<String>> {
    if segments.is_empty() {
        return None;
    }
    let normalized: Vec<String> = segments
        .iter()
        .map(|segment| {
            if segment == "*" {
                "*".to_owned()
            } else {
                normalize_identifier(segment).to_owned()
            }
        })
        .collect();
    let first = normalized.first()?.clone();
    let first = first.as_str();
    if let Some(alias) = context.aliases.get(first) {
        let mut output = alias.clone();
        output.extend(normalized[1..].iter().cloned());
        return Some(output);
    }
    if first == "crate" {
        return Some(normalized[1..].to_vec());
    }
    if first == "self" {
        let mut output = context.module_segments.to_vec();
        output.extend(normalized[1..].iter().cloned());
        return Some(output);
    }
    if first == "super" {
        let mut base = context.module_segments.to_vec();
        let mut index = 0usize;
        while normalized
            .get(index)
            .is_some_and(|segment| segment == "super")
        {
            base.pop();
            index += 1;
        }
        base.extend(normalized[index..].iter().cloned());
        return Some(base);
    }
    if context.crate_prefixes.contains(first) {
        return Some(normalized[1..].to_vec());
    }
    if first == "features" {
        return Some(normalized);
    }
    None
}

fn module_segments(source_root: &str, file: &str) -> Vec<String> {
    let prefix = format!("{source_root}/");
    let Some(relative) = file.strip_prefix(&prefix) else {
        return Vec::new();
    };
    let parts: Vec<&str> = relative.split('/').collect();
    let file_part = parts.last().copied().unwrap_or("");
    let directories: Vec<String> = parts
        .get(..parts.len().saturating_sub(1))
        .unwrap_or(&[])
        .iter()
        .map(|part| (*part).to_owned())
        .collect();
    if file_part == "lib.rs" || file_part == "main.rs" || file_part == "mod.rs" {
        return directories;
    }
    let Some(stem) = file_part.strip_suffix(".rs") else {
        return directories;
    };
    let mut segments = directories;
    segments.push(stem.to_owned());
    segments
}

fn feature_membership(source_root: &str, file: &str) -> Option<FeatureMembership> {
    let prefix = format!("{source_root}/features/");
    let relative = file.strip_prefix(&prefix)?;
    if relative.is_empty() || relative == "mod.rs" {
        return None;
    }
    if let Some(slash) = relative.find('/') {
        let name = &relative[..slash];
        if name.is_empty() {
            return None;
        }
        return Some(FeatureMembership {
            name: name.to_owned(),
            root: relative == format!("{name}/mod.rs"),
        });
    }
    if !has_rs_suffix(relative) || relative == ".rs" {
        return None;
    }
    Some(FeatureMembership {
        name: relative[..relative.len() - 3].to_owned(),
        root: true,
    })
}

fn is_shared_file(source_root: &str, file: &str) -> bool {
    file == format!("{source_root}/shared.rs")
        || file.starts_with(&format!("{source_root}/shared/"))
}

fn is_mod_text(text: &str) -> Result<bool, CoreError> {
    matches_pattern(&MOD_TEXT_RE, text)
}

fn is_use_text(text: &str) -> Result<bool, CoreError> {
    matches_pattern(&USE_TEXT_RE, text)
}

fn is_item_text(text: &str) -> Result<bool, CoreError> {
    matches_pattern(&ITEM_TEXT_RE, text)
}

fn classify_entries(entries: &[SyntaxEntry]) -> Result<BTreeMap<String, FileSyntax>, CoreError> {
    let mut files: BTreeMap<String, FileSyntax> = BTreeMap::new();
    for entry in entries {
        let syntax = files.entry(entry.file.clone()).or_default();
        if entry.category == SyntaxCategory::Attribute {
            syntax.attributes.push(entry.clone());
        } else if is_mod_text(&entry.text)? {
            syntax.mods.push(entry.clone());
        } else if is_use_text(&entry.text)? {
            syntax.uses.push(entry.clone());
        } else if is_item_text(&entry.text)? {
            syntax.items.push(entry.clone());
        } else {
            syntax.scoped.push(entry.clone());
        }
    }
    Ok(files)
}

fn parse_mod_name(text: &str) -> Result<Option<String>, CoreError> {
    let expression = compiled_regex(&MOD_NAME_RE)?;
    Ok(expression
        .captures(text)
        .and_then(|captures| captures.get(1).map(|value| value.as_str().to_owned())))
}

fn mod_has_visibility(text: &str) -> Result<bool, CoreError> {
    matches_pattern(&MOD_VISIBILITY_RE, text)
}

fn mod_is_inline(text: &str) -> Result<bool, CoreError> {
    matches_pattern(&MOD_INLINE_RE, text)
}

fn is_attribute_gap(text: &str) -> bool {
    text.chars().all(|character| {
        character == '#' || character == '[' || character == ']' || is_whitespace(character)
    })
}

fn is_cfg_test_attribute(text: &str) -> bool {
    let names: Vec<String> = lex_identifiers(text)
        .iter()
        .map(|token| normalize_identifier(&token.text).to_owned())
        .collect();
    names.len() == 2
        && names.first().is_some_and(|name| name == "cfg")
        && names.get(1).is_some_and(|name| name == "test")
}

fn has_cfg_test_before(mod_entry: &SyntaxEntry, attributes: &[SyntaxEntry], content: &str) -> bool {
    let mut sorted: Vec<&SyntaxEntry> = attributes.iter().collect();
    sorted.sort_by_key(|entry| std::cmp::Reverse(entry.end_byte));
    let mut cursor_byte = mod_entry.start_byte;
    for attribute in sorted {
        if attribute.end_byte > cursor_byte || attribute.file != mod_entry.file {
            continue;
        }
        let Some(gap) = content.get(attribute.end_byte..cursor_byte) else {
            break;
        };
        if !is_attribute_gap(gap) {
            break;
        }
        if is_cfg_test_attribute(&attribute.text) {
            return true;
        }
        cursor_byte = attribute.start_byte;
    }
    false
}

fn parse_item_declaration(text: &str) -> Result<Option<ItemDeclaration>, CoreError> {
    let mut rest = text.trim_start();
    let mut exported = false;
    let visibility_paren = compiled_regex(&VISIBILITY_PAREN_RE)?;
    if let Some(captures) = visibility_paren.captures(rest) {
        let end = captures.get(0).map_or(0, |matched| matched.end());
        exported = captures
            .get(1)
            .is_some_and(|value| value.as_str().trim() == "crate");
        rest = &rest[end..];
    } else {
        let visibility = compiled_regex(&VISIBILITY_RE)?;
        if let Some(matched) = visibility.find(rest) {
            exported = true;
            rest = &rest[matched.end()..];
        }
    }
    let rest_chars: Vec<char> = rest.chars().collect();
    let tokens: Vec<String> = lex_chars(&rest_chars)
        .into_iter()
        .map(|token| normalize_identifier(&token.text).to_owned())
        .collect();
    let modifiers = ["default", "async", "unsafe", "extern"];
    let keywords = [
        "fn", "struct", "enum", "union", "trait", "type", "const", "static",
    ];
    let mut index = 0usize;
    while index < tokens.len() {
        let word = tokens[index].as_str();
        if modifiers.contains(&word) {
            index += 1;
            continue;
        }
        if word == "const" {
            let mut lookahead = index + 1;
            while lookahead < tokens.len() && modifiers.contains(&tokens[lookahead].as_str()) {
                lookahead += 1;
            }
            if tokens.get(lookahead).is_some_and(|token| token == "fn") {
                index += 1;
                continue;
            }
            if let Some(name) = tokens.get(index + 1)
                && name.chars().next().is_some_and(is_identifier_start)
            {
                return Ok(Some(ItemDeclaration {
                    name: name.clone(),
                    kind: "const".to_owned(),
                    exported,
                }));
            }
            return Ok(None);
        }
        if keywords.contains(&word) {
            let mut name_index = index + 1;
            if word == "static" && tokens.get(name_index).is_some_and(|token| token == "mut") {
                name_index += 1;
            }
            if let Some(name) = tokens.get(name_index)
                && name.chars().next().is_some_and(is_identifier_start)
            {
                return Ok(Some(ItemDeclaration {
                    name: name.clone(),
                    kind: word.to_owned(),
                    exported,
                }));
            }
            return Ok(None);
        }
        index += 1;
    }
    Ok(None)
}

fn resolve_own_feature_path(
    segments: &[String],
    current_module: &[String],
    feature_name: &str,
    submodules: &BTreeSet<String>,
    exports: &BTreeMap<String, String>,
    crate_prefixes: &BTreeSet<String>,
) -> Option<Vec<String>> {
    if segments.is_empty() {
        return None;
    }
    let normalized: Vec<String> = segments
        .iter()
        .map(|segment| normalize_identifier(segment).to_owned())
        .collect();
    let first = normalized.first()?.clone();
    let first = first.as_str();
    if first == "self" {
        let mut output = current_module.to_vec();
        output.extend(normalized[1..].iter().cloned());
        return Some(output);
    }
    if first == "super" {
        let mut base = current_module.to_vec();
        let mut index = 0usize;
        while normalized
            .get(index)
            .is_some_and(|segment| segment == "super")
        {
            base.pop();
            index += 1;
        }
        base.extend(normalized[index..].iter().cloned());
        return Some(base);
    }
    if first == "crate" || crate_prefixes.contains(first) {
        return Some(normalized[1..].to_vec());
    }
    if first == "features" {
        return Some(normalized);
    }
    if submodules.contains(first) || exports.contains_key(first) || first == feature_name {
        let mut output = current_module.to_vec();
        output.extend(normalized);
        return Some(output);
    }
    None
}

fn analyze_resolved_path(
    resolved: &[String],
    is_use: bool,
    current_feature: Option<&str>,
    features: &BTreeMap<String, FeatureInfo>,
    shared: bool,
) -> Option<&'static str> {
    if resolved.is_empty() || resolved.first().map(String::as_str) != Some("features") {
        return None;
    }
    if shared {
        return Some(SHARED_MESSAGE);
    }
    if resolved.iter().any(|segment| segment == "*") {
        return Some(GLOB_MESSAGE);
    }
    if resolved.len() == 1 {
        return None;
    }
    let name = resolved.get(1)?.as_str();
    let Some(feature) = features.get(name) else {
        return Some(FEATURE_ROOT_MESSAGE);
    };
    if current_feature == Some(name) {
        return None;
    }
    let rest = resolved.get(2..)?;
    if rest.is_empty() {
        return None;
    }
    let first = rest.first()?.as_str();
    if feature.submodules.contains(first) {
        return Some(FEATURE_ROOT_MESSAGE);
    }
    if is_use {
        if rest.len() >= 2 {
            return Some(FEATURE_ROOT_MESSAGE);
        }
        if !feature.exports.contains_key(first) {
            return Some(FEATURE_ROOT_MESSAGE);
        }
        return None;
    }
    if rest.len() == 1 {
        return if feature.exports.contains_key(first) {
            None
        } else {
            Some(FEATURE_ROOT_MESSAGE)
        };
    }
    let Some(kind) = feature.exports.get(first) else {
        return Some(FEATURE_ROOT_MESSAGE);
    };
    let allow_associated = rest.len() == 2
        && matches!(
            kind.as_str(),
            "struct" | "enum" | "union" | "trait" | "type" | "reexport"
        );
    if allow_associated {
        None
    } else {
        Some(FEATURE_ROOT_MESSAGE)
    }
}

fn is_contained_in(inner: &SyntaxEntry, outer: &SyntaxEntry) -> bool {
    outer.start_byte <= inner.start_byte && inner.end_byte <= outer.end_byte
}

fn scan_include_macros(content: &str, file: &str) -> Vec<FeatureViolation> {
    let chars: Vec<char> = content.chars().collect();
    let mut matches = Vec::new();
    for token in lex_chars(&chars) {
        if normalize_identifier(&token.text) != "include" {
            continue;
        }
        let bang = next_non_whitespace(&chars, token.end);
        if chars.get(bang) != Some(&'!') || chars.get(bang + 1) == Some(&'=') {
            continue;
        }
        let start_byte = byte_offset(content, token.start);
        let end_byte = start_byte + token.text.len();
        matches.push(FeatureViolation {
            file: file.to_owned(),
            rule_id: BOUNDARY_RULE_ID,
            start_byte,
            end_byte,
            line: line_of(content, token.start),
            message: INCLUDE_MESSAGE,
        });
    }
    matches
}

fn attribute_path_matches(entry: &SyntaxEntry) -> Vec<FeatureViolation> {
    let chars: Vec<char> = entry.text.chars().collect();
    let mut matches = Vec::new();
    for token in lex_chars(&chars) {
        if normalize_identifier(&token.text) != "path" {
            continue;
        }
        let next = next_non_whitespace(&chars, token.end);
        if chars.get(next) != Some(&'=') {
            continue;
        }
        let start_byte = entry.start_byte + byte_offset(&entry.text, token.start);
        let end_byte = start_byte + token.text.len();
        matches.push(FeatureViolation {
            file: entry.file.clone(),
            rule_id: BOUNDARY_RULE_ID,
            start_byte,
            end_byte,
            line: entry.line + line_of(&entry.text, token.start),
            message: PATH_ATTRIBUTE_MESSAGE,
        });
    }
    matches
}

fn byte_to_index(content: &str, byte_length: usize) -> usize {
    let limit = byte_length.min(content.len());
    content
        .char_indices()
        .take_while(|(index, _)| *index < limit)
        .count()
}

fn brace_depth_at(content: &str, limit: usize) -> usize {
    let chars: Vec<char> = content.chars().collect();
    let mut depth = 0usize;
    let mut cursor = 0usize;
    while cursor < limit && cursor < chars.len() {
        let character = chars[cursor];
        if starts_with_chars(&chars, cursor, "//") {
            let mut newline = cursor + 2;
            while newline < chars.len() && chars[newline] != '\n' {
                newline += 1;
            }
            cursor = if newline == chars.len() {
                chars.len()
            } else {
                newline + 1
            };
            continue;
        }
        if starts_with_chars(&chars, cursor, "/*") {
            cursor = skip_block_comment(&chars, cursor);
            continue;
        }
        if let Some(hashes) = raw_string_hash_count(&chars, cursor) {
            cursor = skip_raw_string(&chars, cursor, hashes);
            continue;
        }
        if matches!(character, 'b' | 'c') && chars.get(cursor + 1) == Some(&'"') {
            cursor = skip_quoted(&chars, cursor + 1, '"');
            continue;
        }
        if matches!(character, 'b' | 'c') && chars.get(cursor + 1) == Some(&'\'') {
            cursor = skip_char_literal(&chars, cursor + 1).unwrap_or(cursor + 2);
            continue;
        }
        if character == '"' {
            cursor = skip_quoted(&chars, cursor, '"');
            continue;
        }
        if character == '\'' {
            cursor = skip_char_literal(&chars, cursor).unwrap_or(cursor + 1);
            continue;
        }
        if character == '{' {
            depth += 1;
        } else if character == '}' {
            depth = depth.saturating_sub(1);
        }
        cursor += 1;
    }
    depth
}

fn read_lossy(path: &std::path::Path) -> Result<String, CoreError> {
    let bytes = std::fs::read(path).map_err(|error| CoreError::new(error.to_string()))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

struct FileBoundaryContext<'a> {
    file: &'a str,
    current_feature: Option<&'a str>,
    current_module: &'a [String],
    features: &'a BTreeMap<String, FeatureInfo>,
    crate_prefixes: &'a BTreeSet<String>,
    shared: bool,
}

fn collect_features(
    source_root: &str,
    source_files: &[String],
    syntax_by_file: &BTreeMap<String, FileSyntax>,
) -> Result<BTreeMap<String, FeatureInfo>, CoreError> {
    let source_prefix = format!("{source_root}/");
    let mut features: BTreeMap<String, FeatureInfo> = BTreeMap::new();
    for file in source_files {
        let Some(membership) = feature_membership(source_root, file) else {
            continue;
        };
        let feature_name = membership.name.clone();
        let feature = features
            .entry(feature_name.clone())
            .or_insert_with(|| FeatureInfo::new(feature_name));
        feature.member_files.insert(file.clone());
        if membership.root {
            feature.root_files.insert(file.clone());
        }
    }
    for feature in features.values_mut() {
        let feature_dir = format!("{source_prefix}features/{}/", feature.name);
        let member_files: Vec<String> = feature.member_files.iter().cloned().collect();
        for file in &member_files {
            let Some(relative) = file.strip_prefix(&feature_dir) else {
                continue;
            };
            if relative == "mod.rs" || !has_rs_suffix(relative) {
                continue;
            }
            let first = relative.split('/').next().unwrap_or("");
            if let Some(stem) = first.strip_suffix(".rs") {
                feature.submodules.insert(stem.to_owned());
            } else if !first.is_empty() {
                feature.submodules.insert(first.to_owned());
            }
        }
        for file in &member_files {
            let Some(syntax) = syntax_by_file.get(file) else {
                continue;
            };
            for mod_entry in &syntax.mods {
                if let Some(name) = parse_mod_name(&mod_entry.text)? {
                    feature.submodules.insert(name);
                }
            }
        }
    }
    Ok(features)
}

fn collect_item_exports(
    feature: &mut FeatureInfo,
    content: &str,
    items: &[SyntaxEntry],
) -> Result<(), CoreError> {
    for item_entry in items {
        let start_index = byte_to_index(content, item_entry.start_byte);
        if brace_depth_at(content, start_index) != 0 {
            continue;
        }
        if let Some(declaration) = parse_item_declaration(&item_entry.text)?
            && declaration.exported
        {
            feature.exports.insert(declaration.name, declaration.kind);
        }
    }
    Ok(())
}

fn collect_reexports(
    feature: &mut FeatureInfo,
    content: &str,
    uses: &[SyntaxEntry],
    current_module: &[String],
    crate_prefixes: &BTreeSet<String>,
) {
    for use_entry in uses {
        if brace_depth_at(content, byte_to_index(content, use_entry.start_byte)) != 0 {
            continue;
        }
        let parsed = parse_use_text(&use_entry.text);
        if !parsed.exported {
            continue;
        }
        for leaf in &parsed.leaves {
            if leaf.glob {
                continue;
            }
            let resolved = resolve_own_feature_path(
                &leaf.segments,
                current_module,
                &feature.name,
                &feature.submodules,
                &feature.exports,
                crate_prefixes,
            );
            let Some(resolved) = resolved else {
                continue;
            };
            if resolved.len() < 3
                || resolved.first().map(String::as_str) != Some("features")
                || resolved.get(1).map(String::as_str) != Some(feature.name.as_str())
            {
                continue;
            }
            let imported_name = if let Some(alias) = &leaf.alias {
                Some(alias.clone())
            } else if let Some(last) = leaf.segments.last() {
                if last == "self" {
                    resolved.last().cloned()
                } else {
                    Some(normalize_identifier(last).to_owned())
                }
            } else {
                resolved.last().cloned()
            };
            if let Some(name) = imported_name
                && name != "self"
            {
                feature.exports.insert(name, "reexport".to_owned());
            }
        }
    }
}

fn collect_exports(
    source_root: &str,
    features: &mut BTreeMap<String, FeatureInfo>,
    contents: &BTreeMap<String, String>,
    syntax_by_file: &BTreeMap<String, FileSyntax>,
    crate_prefixes: &BTreeSet<String>,
) -> Result<(), CoreError> {
    for feature in features.values_mut() {
        let root_files: Vec<String> = feature.root_files.iter().cloned().collect();
        for root_file in root_files {
            let content = contents.get(&root_file).map_or("", String::as_str);
            let Some(syntax) = syntax_by_file.get(&root_file) else {
                continue;
            };
            let current_module = module_segments(source_root, &root_file);
            collect_item_exports(feature, content, &syntax.items)?;
            collect_reexports(
                feature,
                content,
                &syntax.uses,
                &current_module,
                crate_prefixes,
            );
        }
    }
    Ok(())
}

fn scan_mod_entries(
    file_ctx: &FileBoundaryContext<'_>,
    syntax: &FileSyntax,
    content: &str,
) -> Result<Vec<FeatureViolation>, CoreError> {
    if file_ctx.current_feature.is_none() {
        return Ok(Vec::new());
    }
    let attributes = syntax.attributes.as_slice();
    let mut matches = Vec::new();
    for mod_entry in &syntax.mods {
        let visible = mod_has_visibility(&mod_entry.text)?;
        let inline = mod_is_inline(&mod_entry.text)?;
        let cfg_test = has_cfg_test_before(mod_entry, attributes, content);
        if visible || (inline && !cfg_test) {
            matches.push(FeatureViolation {
                file: file_ctx.file.to_owned(),
                rule_id: BOUNDARY_RULE_ID,
                start_byte: mod_entry.start_byte,
                end_byte: mod_entry.end_byte,
                line: mod_entry.line,
                message: FEATURE_MOD_MESSAGE,
            });
        }
    }
    Ok(matches)
}

fn scan_use_entries(
    context: &FileBoundaryContext<'_>,
    syntax: &FileSyntax,
    aliases: &mut BTreeMap<String, Vec<String>>,
) -> Vec<FeatureViolation> {
    let mut matches = Vec::new();
    for use_entry in &syntax.uses {
        let parsed = parse_use_text(&use_entry.text);
        let mut violation: Option<&'static str> = None;
        for leaf in &parsed.leaves {
            let resolved = resolve_path(
                &leaf.segments,
                &ResolveContext {
                    module_segments: context.current_module,
                    aliases,
                    crate_prefixes: context.crate_prefixes,
                },
            );
            let reason = analyze_resolved_path(
                resolved.as_deref().unwrap_or(&[]),
                true,
                context.current_feature,
                context.features,
                context.shared,
            );
            if reason.is_some() && violation.is_none() {
                violation = reason;
            }
            if let Some(resolved) = &resolved
                && !leaf.glob
                && let Some(local) = local_name_for_leaf(leaf, Some(resolved))
            {
                aliases.insert(local, resolved.clone());
            }
        }
        if let Some(message) = violation {
            matches.push(FeatureViolation {
                file: context.file.to_owned(),
                rule_id: BOUNDARY_RULE_ID,
                start_byte: use_entry.start_byte,
                end_byte: use_entry.end_byte,
                line: use_entry.line,
                message,
            });
        }
    }
    matches
}

fn scan_scoped_entries(
    context: &FileBoundaryContext<'_>,
    syntax: &FileSyntax,
    aliases: &BTreeMap<String, Vec<String>>,
) -> Vec<FeatureViolation> {
    let use_ranges = syntax.uses.as_slice();
    let scoped_entries = syntax.scoped.as_slice();
    let mut maximal_scoped: Vec<&SyntaxEntry> = Vec::new();
    for (index, entry) in scoped_entries.iter().enumerate() {
        if use_ranges
            .iter()
            .any(|use_entry| is_contained_in(entry, use_entry))
        {
            continue;
        }
        let contained = scoped_entries
            .iter()
            .enumerate()
            .any(|(other_index, other)| {
                other_index != index
                    && other.start_byte <= entry.start_byte
                    && entry.end_byte <= other.end_byte
                    && (other.start_byte < entry.start_byte || other.end_byte > entry.end_byte)
            });
        if !contained {
            maximal_scoped.push(entry);
        }
    }
    let mut matches = Vec::new();
    for scoped_entry in maximal_scoped {
        let segments = parse_path_segments(&scoped_entry.text);
        if segments.len() < 2 {
            continue;
        }
        let resolved = resolve_path(
            &segments,
            &ResolveContext {
                module_segments: context.current_module,
                aliases,
                crate_prefixes: context.crate_prefixes,
            },
        );
        let Some(resolved) = resolved else {
            continue;
        };
        let reason = analyze_resolved_path(
            &resolved,
            false,
            context.current_feature,
            context.features,
            context.shared,
        );
        if let Some(message) = reason {
            matches.push(FeatureViolation {
                file: context.file.to_owned(),
                rule_id: BOUNDARY_RULE_ID,
                start_byte: scoped_entry.start_byte,
                end_byte: scoped_entry.end_byte,
                line: scoped_entry.line,
                message,
            });
        }
    }
    matches
}

fn scan_file_matches(
    file_ctx: &FileBoundaryContext<'_>,
    content: &str,
    syntax: Option<&FileSyntax>,
) -> Result<Vec<FeatureViolation>, CoreError> {
    let mut matches = Vec::new();
    if let Some(syntax) = syntax {
        for attribute in &syntax.attributes {
            matches.extend(attribute_path_matches(attribute));
        }
    }
    matches.extend(scan_include_macros(content, file_ctx.file));
    let Some(syntax) = syntax else {
        return Ok(matches);
    };
    matches.extend(scan_mod_entries(file_ctx, syntax, content)?);
    let mut aliases: BTreeMap<String, Vec<String>> = BTreeMap::new();
    matches.extend(scan_use_entries(file_ctx, syntax, &mut aliases));
    matches.extend(scan_scoped_entries(file_ctx, syntax, &aliases));
    Ok(matches)
}

pub fn scan_boundary(
    ctx: &PackContext,
    files: &[String],
    entries: &[SyntaxEntry],
    crate_prefixes: &BTreeSet<String>,
) -> Result<Vec<FeatureViolation>, CoreError> {
    let source_prefix = format!("{}/", ctx.source_root);
    let source_files: Vec<String> = files
        .iter()
        .filter(|file| file.starts_with(&source_prefix))
        .cloned()
        .collect();
    if source_files.is_empty() {
        return Ok(Vec::new());
    }
    let source_set: HashSet<&str> = source_files.iter().map(String::as_str).collect();
    let source_entries: Vec<SyntaxEntry> = entries
        .iter()
        .filter(|entry| source_set.contains(entry.file.as_str()))
        .cloned()
        .collect();
    let syntax_by_file = classify_entries(&source_entries)?;
    let mut contents: BTreeMap<String, String> = BTreeMap::new();
    for file in &source_files {
        contents.insert(file.clone(), read_lossy(&ctx.root.join(file))?);
    }
    let mut features = collect_features(&ctx.source_root, &source_files, &syntax_by_file)?;
    collect_exports(
        &ctx.source_root,
        &mut features,
        &contents,
        &syntax_by_file,
        crate_prefixes,
    )?;
    let mut matches: Vec<FeatureViolation> = Vec::new();
    for file in &source_files {
        let content = contents.get(file).map_or("", String::as_str);
        let syntax = syntax_by_file.get(file);
        let shared = is_shared_file(&ctx.source_root, file);
        let membership = feature_membership(&ctx.source_root, file);
        let current_feature = membership.as_ref().map(|entry| entry.name.clone());
        let current_module = module_segments(&ctx.source_root, file);
        let boundary_ctx = FileBoundaryContext {
            file: file.as_str(),
            current_feature: current_feature.as_deref(),
            current_module: current_module.as_slice(),
            features: &features,
            crate_prefixes,
            shared,
        };
        matches.extend(scan_file_matches(&boundary_ctx, content, syntax)?);
    }
    Ok(matches)
}

#[cfg(test)]
mod tests {
    use std::sync::LazyLock;

    use regex::Regex;

    use crate::core::error::CoreError;

    use super::{
        ITEM_TEXT_RE, MOD_INLINE_RE, MOD_NAME_RE, MOD_TEXT_RE, MOD_VISIBILITY_RE, USE_TEXT_RE,
        VISIBILITY_PAREN_RE, VISIBILITY_RE, compiled_regex,
    };

    #[test]
    fn static_regexes_compile_and_keep_error_details() -> Result<(), CoreError> {
        for expression in [
            &MOD_TEXT_RE,
            &USE_TEXT_RE,
            &ITEM_TEXT_RE,
            &MOD_NAME_RE,
            &MOD_VISIBILITY_RE,
            &MOD_INLINE_RE,
            &VISIBILITY_PAREN_RE,
            &VISIBILITY_RE,
        ] {
            compiled_regex(expression)?;
        }
        let invalid_pattern = String::from("(");
        let invalid: LazyLock<Result<Regex, regex::Error>> =
            LazyLock::new(|| Regex::new(&invalid_pattern));
        let message = match compiled_regex(&invalid) {
            Ok(_) => return Err(CoreError::new("expected invalid static regex")),
            Err(error) => error.message().to_owned(),
        };
        let detail = match Regex::new(&invalid_pattern) {
            Ok(_) => String::new(),
            Err(error) => error.to_string(),
        };
        assert_eq!(message, format!("invalid static regex: {detail}"));
        assert_ne!(detail, "");
        Ok(())
    }
}
