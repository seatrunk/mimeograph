use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use ast_grep_config::{GlobalRules, RuleConfig, SerializableRuleConfig};
use ast_grep_core::AstGrep;
use ast_grep_core::tree_sitter::StrDoc;
use ast_grep_language::SupportLang;

use crate::core::baseline::{Counts, add};
use crate::core::error::CoreError;
use crate::packs::{PackContext, ScanMode};

use super::support::{is_script_path, sort_texts, unquote};

const SPECIFIER_RULE: &str = r#"id: collect-specifiers
language: Tsx
severity: error
rule:
  all:
    - any:
        - kind: string
        - kind: template_string
    - any:
        - inside:
            kind: import_statement
            field: source
        - inside:
            kind: export_statement
            field: source
        - inside:
            kind: import_require_clause
            field: source
        - all:
            - nthChild: 1
            - inside:
                kind: arguments
                inside:
                  kind: call_expression
                  has:
                    field: function
                    any:
                      - kind: import
                      - kind: identifier
                        regex: "^require$"
"#;

struct Data {
    counts: Counts,
    diagnostics: Vec<String>,
    links: Vec<String>,
}

struct Entries {
    script_files: Vec<String>,
    links: Vec<String>,
}

struct SpecifierMatch {
    file: String,
    text: String,
    line: usize,
}

pub(super) fn scan(ctx: &PackContext) -> Result<Data, CoreError> {
    let entries = entries_for(ctx)?;
    let mut counts = Counts::new();
    let mut diagnostics = Vec::new();
    let source_path = format!("{}/", ctx.source_root);
    for file in &entries.links {
        add(&mut counts, file, "symlink-in-src");
        diagnostics.push(format!(
            "{file}: symlink-in-src: symbolic links are not allowed inside {source_path}. Move the real file into {source_path} and import it with a normal path."
        ));
    }
    if !entries.script_files.is_empty() {
        let rule = compile_specifier_rule()?;
        for file in &entries.script_files {
            let source = fs::read_to_string(ctx.root.join(file))
                .map_err(|error| CoreError::new(error.to_string()))?;
            let document = StrDoc::<SupportLang>::try_new(source.as_str(), SupportLang::Tsx)
                .map_err(|message| {
                    CoreError::new(format!("failed to parse document: {message}"))
                })?;
            let root = AstGrep::doc(document);
            let root_node = root.root();
            for matched in root_node.find_all(&rule.matcher) {
                let item = SpecifierMatch {
                    file: file.clone(),
                    text: matched.text().into_owned(),
                    line: matched.start_pos().line(),
                };
                apply_specifier(&mut counts, &mut diagnostics, &source_path, ctx, &item);
            }
        }
    }
    sort_texts(&mut diagnostics);
    Ok(Data {
        counts,
        diagnostics,
        links: entries.links,
    })
}

fn entries_for(ctx: &PackContext) -> Result<Entries, CoreError> {
    if ctx.mode == ScanMode::Strict {
        return walk_source_root(&ctx.root, &ctx.source_root);
    }
    match &ctx.paths {
        None => walk_source_root(&ctx.root, &ctx.source_root),
        Some(paths) => adoption_entries(&ctx.root, &ctx.source_root, paths),
    }
}

fn walk_source_root(root: &Path, source_root: &str) -> Result<Entries, CoreError> {
    let mut entries = Entries {
        script_files: Vec::new(),
        links: Vec::new(),
    };
    let source_path = root.join(source_root);
    let metadata = match fs::symlink_metadata(&source_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(entries),
        Err(error) => return Err(CoreError::new(error.to_string())),
    };
    if metadata.file_type().is_symlink() {
        entries.links.push(source_root.to_owned());
        sort_texts(&mut entries.links);
        return Ok(entries);
    }
    if !metadata.is_dir() {
        return Ok(entries);
    }
    visit_source(root, source_root, false, &mut entries)?;
    sort_texts(&mut entries.script_files);
    sort_texts(&mut entries.links);
    Ok(entries)
}

fn visit_source(
    root: &Path,
    directory: &str,
    links_only: bool,
    entries: &mut Entries,
) -> Result<(), CoreError> {
    let path = root.join(directory);
    let listing = fs::read_dir(&path).map_err(|error| CoreError::new(error.to_string()))?;
    for entry in listing {
        let entry = entry.map_err(|error| CoreError::new(error.to_string()))?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            let display = path.join(&file_name);
            return Err(CoreError::new(format!(
                "non-UTF-8 path: {}",
                display.display()
            )));
        };
        let relative = format!("{directory}/{name}");
        let metadata = match fs::symlink_metadata(root.join(&relative)) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if metadata.file_type().is_symlink() {
            entries.links.push(relative);
            continue;
        }
        if metadata.is_dir() {
            if name == ".git" {
                continue;
            }
            let next_links_only = links_only || name == "node_modules";
            visit_source(root, &relative, next_links_only, entries)?;
        } else if !links_only && metadata.is_file() && is_script_path(&relative) {
            entries.script_files.push(relative);
        }
    }
    Ok(())
}

fn adoption_entries(
    root: &Path,
    source_root: &str,
    paths: &[String],
) -> Result<Entries, CoreError> {
    let mut entries = Entries {
        script_files: Vec::new(),
        links: Vec::new(),
    };
    let prefix = format!("{source_root}/");
    for path in paths {
        if path.as_str() != source_root && !path.starts_with(&prefix) {
            continue;
        }
        let metadata = match fs::symlink_metadata(root.join(path)) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if metadata.file_type().is_symlink() {
            entries.links.push(path.clone());
            continue;
        }
        if metadata.is_file() && is_script_path(path) {
            entries.script_files.push(path.clone());
        }
    }
    sort_texts(&mut entries.script_files);
    sort_texts(&mut entries.links);
    Ok(entries)
}

fn compile_specifier_rule() -> Result<RuleConfig<SupportLang>, CoreError> {
    let config = ast_grep_config::from_str::<SerializableRuleConfig<SupportLang>>(SPECIFIER_RULE)
        .map_err(|error| CoreError::new(format!("invalid specifier rule: {error}")))?;
    RuleConfig::try_from(config, &GlobalRules::default())
        .map_err(|error| CoreError::new(format!("invalid specifier rule: {error}")))
}

fn apply_specifier(
    counts: &mut Counts,
    diagnostics: &mut Vec<String>,
    source_path: &str,
    ctx: &PackContext,
    item: &SpecifierMatch,
) {
    let specifier = unquote(&item.text);
    let line = item.line + 1;
    let file = &item.file;
    if specifier.contains('\\') {
        add(counts, file, "backslash-in-specifier");
        diagnostics.push(format!(
            "{file}:{line}: backslash-in-specifier: backslashes are not allowed in specifiers. Write the specifier without escapes or use #features/<name> or #shared/<file> for aliases."
        ));
        return;
    }
    if specifier.starts_with('/') {
        add(counts, file, "absolute-specifier");
        diagnostics.push(format!(
            "{file}:{line}: absolute-specifier: absolute specifier \"{specifier}\" is not allowed. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside {source_path}."
        ));
        return;
    }
    if is_url_specifier(specifier) {
        add(counts, file, "url-specifier");
        diagnostics.push(format!(
            "{file}:{line}: url-specifier: URL specifier \"{specifier}\" is not allowed; only node: built-ins may use a scheme. Use a bare package name, #features/<name> or #shared/<file>."
        ));
        return;
    }
    if !is_relative_specifier(specifier) {
        return;
    }
    if !resolves_outside_src(&ctx.root, &ctx.source_root, file, specifier) {
        return;
    }
    add(counts, file, "relative-outside-src");
    diagnostics.push(format!(
        "{file}:{line}: relative-outside-src: relative specifier \"{specifier}\" resolves outside {source_path}. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside {source_path}."
    ));
}

fn is_relative_specifier(specifier: &str) -> bool {
    specifier == "."
        || specifier == ".."
        || specifier.starts_with("./")
        || specifier.starts_with("../")
}

fn is_url_specifier(specifier: &str) -> bool {
    let Some(colon) = specifier.find(':') else {
        return false;
    };
    let prefix = &specifier[..colon];
    !prefix.is_empty() && !prefix.contains('/') && prefix != "node"
}

fn resolves_outside_src(
    cwd: &Path,
    source_root: &str,
    file: &str,
    specifier: &str,
) -> bool {
    let joined = posix_join(posix_dirname(file), specifier);
    let resolved = posix_normalize(&joined);
    let source_prefix = format!("{source_root}/");
    if resolved.as_str() != source_root && !resolved.starts_with(&source_prefix) {
        return true;
    }
    !url_resolves_inside(cwd, source_root, file, specifier)
}

fn posix_dirname(path: &str) -> &str {
    match path.rfind('/') {
        None => ".",
        Some(0) => "/",
        Some(index) => &path[..index],
    }
}

fn posix_join(left: &str, right: &str) -> String {
    if left.is_empty() {
        return right.to_owned();
    }
    if right.is_empty() {
        return left.to_owned();
    }
    format!("{left}/{right}")
}

fn posix_normalize(path: &str) -> String {
    let absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|last| *last == "..") {
                    if !absolute {
                        parts.push("..");
                    }
                } else if parts.pop().is_none() && !absolute {
                    parts.push("..");
                }
            }
            _ => parts.push(part),
        }
    }
    let joined = parts.join("/");
    if absolute {
        format!("/{joined}")
    } else if joined.is_empty() {
        ".".to_owned()
    } else {
        joined
    }
}

fn url_resolves_inside(
    cwd: &Path,
    source_root: &str,
    file: &str,
    specifier: &str,
) -> bool {
    let Some(segments) = url_segments(cwd, file, specifier) else {
        return false;
    };
    let Some(cwd_text) = cwd.to_str() else {
        return false;
    };
    let cwd_segments: Vec<&str> = cwd_text
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    if segments.len() < cwd_segments.len() {
        return false;
    }
    let matches_prefix = cwd_segments
        .iter()
        .enumerate()
        .all(|(index, segment)| {
            segments.get(index).map(String::as_str) == Some(*segment)
        });
    if !matches_prefix {
        return false;
    }
    let relative = segments[cwd_segments.len()..].join("/");
    let source_prefix = format!("{source_root}/");
    relative == source_root || relative.starts_with(&source_prefix)
}

fn url_segments(cwd: &Path, file: &str, specifier: &str) -> Option<Vec<String>> {
    let cwd_text = cwd.to_str()?;
    let mut segments: Vec<String> = Vec::new();
    for part in cwd_text.split('/') {
        if !part.is_empty() {
            segments.push(part.to_owned());
        }
    }
    for part in file.split('/') {
        if !part.is_empty() {
            segments.push(part.to_owned());
        }
    }
    if segments.pop().is_none() {
        return None;
    }
    let path_part = specifier_without_query_or_fragment(specifier);
    for part in path_part.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        let lower = part.to_ascii_lowercase();
        if is_double_dot_segment(&lower) {
            segments.pop();
            continue;
        }
        if is_single_dot_segment(&lower) {
            continue;
        }
        let decoded = percent_decode(part)?;
        if decoded.contains('/')
            || decoded.contains('\\')
            || decoded.bytes().any(|byte| byte == 0)
        {
            return None;
        }
        segments.push(decoded);
    }
    Some(segments)
}

fn specifier_without_query_or_fragment(specifier: &str) -> &str {
    let without_query = match specifier.split_once('?') {
        Some((before, _)) => before,
        None => specifier,
    };
    match without_query.split_once('#') {
        Some((before, _)) => before,
        None => without_query,
    }
}

fn is_single_dot_segment(lower: &str) -> bool {
    matches!(lower, "." | "%2e")
}

fn is_double_dot_segment(lower: &str) -> bool {
    matches!(lower, ".." | ".%2e" | "%2e." | "%2e%2e")
}

fn percent_decode(segment: &str) -> Option<String> {
    let bytes = segment.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let high = hex_value(bytes[index + 1])?;
            let low = hex_value(bytes[index + 2])?;
            output.push(high * 16 + low);
            index += 3;
        } else {
            output.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(output).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
