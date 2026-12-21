use std::collections::BTreeSet;

use crate::core::error::CoreError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RustManifest {
    pub package_name: String,
    pub lib_name: Option<String>,
    pub crate_prefixes: BTreeSet<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ValueKind {
    String,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ValueToken {
    kind: ValueKind,
    value: String,
    entries: Option<Vec<InlineEntry>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct InlineEntry {
    path: Vec<String>,
    value: ValueToken,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct ManifestValues {
    package_name: Option<String>,
    lib_name: Option<String>,
}

struct Parser {
    chars: Vec<char>,
    index: usize,
}

fn manifest_error(message: impl Into<String>) -> CoreError {
    let detail: String = message.into();
    CoreError::new(format!("Cargo.toml: {detail}"))
}

fn text_of(chars: &[char], start: usize, end: usize) -> String {
    chars[start..end].iter().collect()
}

fn starts_with_at(chars: &[char], index: usize, pattern: &str) -> bool {
    pattern
        .chars()
        .enumerate()
        .all(|(offset, expected)| chars.get(index + offset) == Some(&expected))
}

fn line_number(chars: &[char], index: usize) -> usize {
    let mut line = 1usize;
    let limit = index.min(chars.len());
    for character in &chars[..limit] {
        if *character == '\n' {
            line += 1;
        }
    }
    line
}

fn invalid_syntax(parser: &Parser, detail: impl Into<String>) -> CoreError {
    let message: String = detail.into();
    manifest_error(format!(
        "invalid TOML at line {}: {message}",
        line_number(&parser.chars, parser.index)
    ))
}

fn is_space(character: char) -> bool {
    character == ' ' || character == '\t' || character == '\r'
}

fn skip_inline_space(parser: &mut Parser) {
    while let Some(character) = parser.chars.get(parser.index).copied() {
        if !is_space(character) {
            break;
        }
        parser.index += 1;
    }
}

fn skip_comment(parser: &mut Parser) {
    if parser.chars.get(parser.index) != Some(&'#') {
        return;
    }
    while let Some(character) = parser.chars.get(parser.index).copied() {
        if character == '\n' {
            break;
        }
        parser.index += 1;
    }
}

fn skip_all_space(parser: &mut Parser) {
    while let Some(character) = parser.chars.get(parser.index).copied() {
        if is_space(character) || character == '\n' {
            parser.index += 1;
            continue;
        }
        if character == '#' {
            skip_comment(parser);
            continue;
        }
        break;
    }
}

fn consume_newline(parser: &mut Parser) -> Result<(), CoreError> {
    skip_inline_space(parser);
    skip_comment(parser);
    if parser.index >= parser.chars.len() {
        return Ok(());
    }
    if parser.chars.get(parser.index) != Some(&'\n') {
        return Err(invalid_syntax(parser, "expected a newline"));
    }
    parser.index += 1;
    Ok(())
}

fn decode_unicode_escape(parser: &mut Parser, length: usize) -> Result<String, CoreError> {
    let end = (parser.index + length).min(parser.chars.len());
    let hex = text_of(&parser.chars, parser.index, end);
    if hex.len() != length || !hex.chars().all(|character| character.is_ascii_hexdigit()) {
        return Err(invalid_syntax(parser, "invalid unicode escape sequence"));
    }
    parser.index += length;
    let value = u32::from_str_radix(&hex, 16).map_err(|error| {
        invalid_syntax(parser, format!("invalid unicode escape sequence: {error}"))
    })?;
    let Some(decoded) = char::from_u32(value) else {
        return Err(invalid_syntax(parser, "invalid unicode escape sequence"));
    };
    Ok(decoded.to_string())
}

fn decode_basic_escape(parser: &mut Parser, multiline: bool) -> Result<String, CoreError> {
    if multiline {
        let mut line_end = parser.index;
        while matches!(parser.chars.get(line_end).copied(), Some(' ' | '\t')) {
            line_end += 1;
        }
        let line_break = if parser.chars.get(line_end) == Some(&'\n') {
            1usize
        } else if parser.chars.get(line_end) == Some(&'\r')
            && parser.chars.get(line_end + 1) == Some(&'\n')
        {
            2usize
        } else {
            0usize
        };
        if line_break > 0 {
            parser.index = line_end + line_break;
            while let Some(character) = parser.chars.get(parser.index).copied() {
                if matches!(character, ' ' | '\t' | '\n') {
                    parser.index += 1;
                    continue;
                }
                if character == '\r' {
                    if parser.chars.get(parser.index + 1) == Some(&'\n') {
                        parser.index += 2;
                        continue;
                    }
                    return Err(invalid_syntax(
                        parser,
                        "invalid carriage return after line continuation",
                    ));
                }
                break;
            }
            return Ok(String::new());
        }
    }
    let escape = parser.chars.get(parser.index).copied();
    parser.index += 1;
    let Some(escape) = escape else {
        return Err(invalid_syntax(parser, "unterminated escape sequence"));
    };
    match escape {
        'b' => Ok(char::from(8u8).to_string()),
        't' => Ok("\t".to_owned()),
        'n' => Ok("\n".to_owned()),
        'f' => Ok(char::from(12u8).to_string()),
        'r' => Ok("\r".to_owned()),
        '"' | '\\' => Ok(escape.to_string()),
        'u' => decode_unicode_escape(parser, 4),
        'U' => decode_unicode_escape(parser, 8),
        _ => Err(invalid_syntax(
            parser,
            format!("invalid escape sequence \\{escape}"),
        )),
    }
}

fn parse_basic_string(parser: &mut Parser, multiline: bool) -> Result<String, CoreError> {
    if multiline {
        parser.index += 3;
        if starts_with_at(&parser.chars, parser.index, "\r\n") {
            parser.index += 2;
        } else if parser.chars.get(parser.index) == Some(&'\n') {
            parser.index += 1;
        }
    } else {
        parser.index += 1;
    }
    let mut output = String::new();
    while let Some(character) = parser.chars.get(parser.index).copied() {
        if multiline && starts_with_at(&parser.chars, parser.index, "\"\"\"") {
            parser.index += 3;
            return Ok(output);
        }
        if !multiline && character == '"' {
            parser.index += 1;
            return Ok(output);
        }
        if !multiline && (character == '\n' || character == '\r') {
            return Err(invalid_syntax(
                parser,
                "newline inside a single-line string",
            ));
        }
        if character == '\\' {
            parser.index += 1;
            output.push_str(&decode_basic_escape(parser, multiline)?);
            continue;
        }
        output.push(character);
        parser.index += 1;
    }
    Err(invalid_syntax(parser, "unterminated string"))
}

fn parse_literal_string(parser: &mut Parser, multiline: bool) -> Result<String, CoreError> {
    let quote = parser.chars.get(parser.index).copied().unwrap_or('\'');
    if multiline {
        parser.index += 3;
        if starts_with_at(&parser.chars, parser.index, "\r\n") {
            parser.index += 2;
        } else if parser.chars.get(parser.index) == Some(&'\n') {
            parser.index += 1;
        }
    } else {
        parser.index += 1;
    }
    let start = parser.index;
    while let Some(character) = parser.chars.get(parser.index).copied() {
        if multiline && starts_with_at(&parser.chars, parser.index, "'''") {
            let content = text_of(&parser.chars, start, parser.index);
            parser.index += 3;
            return Ok(content);
        }
        if !multiline && character == quote {
            let content = text_of(&parser.chars, start, parser.index);
            parser.index += 1;
            return Ok(content);
        }
        if !multiline && (character == '\n' || character == '\r') {
            return Err(invalid_syntax(
                parser,
                "newline inside a single-line string",
            ));
        }
        parser.index += 1;
    }
    Err(invalid_syntax(parser, "unterminated literal string"))
}

fn parse_string(parser: &mut Parser) -> Result<String, CoreError> {
    match parser.chars.get(parser.index).copied() {
        Some('"') => {
            let multiline = starts_with_at(&parser.chars, parser.index, "\"\"\"");
            parse_basic_string(parser, multiline)
        }
        Some('\'') => {
            let multiline = starts_with_at(&parser.chars, parser.index, "'''");
            parse_literal_string(parser, multiline)
        }
        _ => Err(invalid_syntax(parser, "expected a string")),
    }
}

fn is_bare_key_char(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '-' || character == '_'
}

fn parse_key_segment(parser: &mut Parser) -> Result<String, CoreError> {
    skip_inline_space(parser);
    if matches!(parser.chars.get(parser.index).copied(), Some('"' | '\'')) {
        return parse_string(parser);
    }
    let start = parser.index;
    while let Some(character) = parser.chars.get(parser.index).copied() {
        if !is_bare_key_char(character) {
            break;
        }
        parser.index += 1;
    }
    if parser.index == start {
        return Err(invalid_syntax(parser, "expected a key"));
    }
    Ok(text_of(&parser.chars, start, parser.index))
}

fn parse_key_path(parser: &mut Parser) -> Result<Vec<String>, CoreError> {
    let mut segments = vec![parse_key_segment(parser)?];
    loop {
        skip_inline_space(parser);
        if parser.chars.get(parser.index) != Some(&'.') {
            break;
        }
        parser.index += 1;
        segments.push(parse_key_segment(parser)?);
    }
    Ok(segments)
}

fn parse_array(parser: &mut Parser) -> Result<ValueToken, CoreError> {
    loop {
        skip_all_space(parser);
        if parser.index >= parser.chars.len() {
            return Err(invalid_syntax(parser, "unterminated array"));
        }
        if parser.chars.get(parser.index) == Some(&']') {
            parser.index += 1;
            return Ok(ValueToken {
                kind: ValueKind::Other,
                value: String::new(),
                entries: None,
            });
        }
        parse_value(parser)?;
        skip_all_space(parser);
        match parser.chars.get(parser.index).copied() {
            Some(',') => {
                parser.index += 1;
            }
            Some(']') => {
                parser.index += 1;
                return Ok(ValueToken {
                    kind: ValueKind::Other,
                    value: String::new(),
                    entries: None,
                });
            }
            _ => return Err(invalid_syntax(parser, "expected , or ] in array")),
        }
    }
}

fn parse_inline_table(parser: &mut Parser) -> Result<ValueToken, CoreError> {
    let mut entries: Vec<InlineEntry> = Vec::new();
    loop {
        skip_inline_space(parser);
        if parser.index >= parser.chars.len() {
            return Err(invalid_syntax(parser, "unterminated inline table"));
        }
        if parser.chars.get(parser.index) == Some(&'}') {
            parser.index += 1;
            return Ok(ValueToken {
                kind: ValueKind::Other,
                value: String::new(),
                entries: Some(entries),
            });
        }
        let path = parse_key_path(parser)?;
        skip_inline_space(parser);
        if parser.chars.get(parser.index) != Some(&'=') {
            return Err(invalid_syntax(parser, "expected = in inline table"));
        }
        parser.index += 1;
        let value = parse_value(parser)?;
        entries.push(InlineEntry { path, value });
        skip_inline_space(parser);
        match parser.chars.get(parser.index).copied() {
            Some(',') => {
                parser.index += 1;
            }
            Some('}') => {
                parser.index += 1;
                return Ok(ValueToken {
                    kind: ValueKind::Other,
                    value: String::new(),
                    entries: Some(entries),
                });
            }
            _ => return Err(invalid_syntax(parser, "expected , or } in inline table")),
        }
    }
}

fn parse_bare_value(parser: &mut Parser) -> Result<ValueToken, CoreError> {
    let start = parser.index;
    while let Some(current) = parser.chars.get(parser.index).copied() {
        if current == '\n'
            || current == '\r'
            || current == '#'
            || current == ','
            || current == ']'
            || current == '}'
        {
            break;
        }
        parser.index += 1;
    }
    let raw = text_of(&parser.chars, start, parser.index)
        .trim()
        .to_owned();
    if raw.is_empty() {
        return Err(invalid_syntax(parser, "expected a value"));
    }
    Ok(ValueToken {
        kind: ValueKind::Other,
        value: raw,
        entries: None,
    })
}

fn parse_value(parser: &mut Parser) -> Result<ValueToken, CoreError> {
    skip_inline_space(parser);
    let character = parser.chars.get(parser.index).copied();
    if matches!(character, Some('"' | '\'')) {
        return Ok(ValueToken {
            kind: ValueKind::String,
            value: parse_string(parser)?,
            entries: None,
        });
    }
    if character == Some('[') {
        parser.index += 1;
        return parse_array(parser);
    }
    if character == Some('{') {
        parser.index += 1;
        return parse_inline_table(parser);
    }
    parse_bare_value(parser)
}

fn is_workspace_path(path: &[String]) -> bool {
    path.first().is_some_and(|first| first == "workspace")
        || (path.len() >= 2
            && path.first().is_some_and(|first| first == "package")
            && path.get(1).is_some_and(|second| second == "workspace"))
}

fn reject_workspace(parser: &Parser) -> CoreError {
    manifest_error(format!(
        "Cargo workspaces are not supported (line {}); keep a single package with [package] and remove every workspace section or key",
        line_number(&parser.chars, parser.index)
    ))
}

fn parse_table_header(parser: &mut Parser) -> Result<Vec<String>, CoreError> {
    if parser.chars.get(parser.index) != Some(&'[') {
        return Err(invalid_syntax(parser, "expected a table header"));
    }
    parser.index += 1;
    let array_table = parser.chars.get(parser.index) == Some(&'[');
    if array_table {
        parser.index += 1;
    }
    let path = parse_key_path(parser)?;
    skip_inline_space(parser);
    if parser.chars.get(parser.index) != Some(&']') {
        return Err(invalid_syntax(
            parser,
            "expected ] to close the table header",
        ));
    }
    parser.index += 1;
    if array_table {
        if parser.chars.get(parser.index) != Some(&']') {
            return Err(invalid_syntax(
                parser,
                "expected ]] to close the table header",
            ));
        }
        parser.index += 1;
    }
    if is_workspace_path(&path) {
        return Err(reject_workspace(parser));
    }
    consume_newline(parser)?;
    Ok(path)
}

#[derive(Clone, Copy)]
enum RelevantName {
    PackageName,
    LibName,
}

fn set_relevant_value(
    values: &mut ManifestValues,
    seen: &mut std::collections::HashSet<String>,
    name: RelevantName,
    path: &str,
    token: &ValueToken,
    parser: &Parser,
) -> Result<(), CoreError> {
    if seen.contains(path) {
        return Err(manifest_error(format!(
            "duplicate or ambiguous \"{path}\" at line {}",
            line_number(&parser.chars, parser.index)
        )));
    }
    seen.insert(path.to_owned());
    if token.kind != ValueKind::String || token.value.is_empty() {
        return Err(manifest_error(format!(
            "\"{path}\" must be a non-empty string"
        )));
    }
    match name {
        RelevantName::PackageName => values.package_name = Some(token.value.clone()),
        RelevantName::LibName => values.lib_name = Some(token.value.clone()),
    }
    Ok(())
}

fn record_relevant_values(
    values: &mut ManifestValues,
    seen: &mut std::collections::HashSet<String>,
    full_path: &[String],
    value: &ValueToken,
    parser: &Parser,
) -> Result<(), CoreError> {
    if is_workspace_path(full_path) {
        return Err(reject_workspace(parser));
    }
    if full_path.len() == 2
        && full_path.first().is_some_and(|first| first == "package")
        && full_path.get(1).is_some_and(|second| second == "name")
    {
        return set_relevant_value(
            values,
            seen,
            RelevantName::PackageName,
            "package.name",
            value,
            parser,
        );
    }
    if full_path.len() == 2
        && full_path.first().is_some_and(|first| first == "lib")
        && full_path.get(1).is_some_and(|second| second == "name")
    {
        return set_relevant_value(
            values,
            seen,
            RelevantName::LibName,
            "lib.name",
            value,
            parser,
        );
    }
    if let Some(entries) = &value.entries {
        for entry in entries {
            let mut path = full_path.to_vec();
            path.extend(entry.path.iter().cloned());
            record_relevant_values(values, seen, &path, &entry.value, parser)?;
        }
    }
    Ok(())
}

fn parse_document(text: &str) -> Result<ManifestValues, CoreError> {
    let mut parser = Parser {
        chars: text.chars().collect(),
        index: 0,
    };
    if parser
        .chars
        .first()
        .is_some_and(|character| u32::from(*character) == 0xFEFF)
    {
        parser.index = 1;
    }
    let mut values = ManifestValues::default();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut current_table: Vec<String> = Vec::new();
    loop {
        skip_all_space(&mut parser);
        if parser.index >= parser.chars.len() {
            break;
        }
        if parser.chars.get(parser.index) == Some(&'[') {
            current_table = parse_table_header(&mut parser)?;
            continue;
        }
        let key_path = parse_key_path(&mut parser)?;
        skip_inline_space(&mut parser);
        if parser.chars.get(parser.index) != Some(&'=') {
            return Err(invalid_syntax(&parser, "expected = after a key"));
        }
        parser.index += 1;
        let value = parse_value(&mut parser)?;
        consume_newline(&mut parser)?;
        let mut full_path = current_table.clone();
        full_path.extend(key_path);
        record_relevant_values(&mut values, &mut seen, &full_path, &value, &parser)?;
    }
    Ok(values)
}

fn normalize_crate_name(name: &str) -> String {
    name.replace('-', "_")
}

pub fn read_manifest(root: &std::path::Path) -> Result<RustManifest, CoreError> {
    let path = root.join("Cargo.toml");
    let Ok(bytes) = std::fs::read(&path) else {
        return Err(manifest_error(
            "missing at the repository root; add a single-package Cargo.toml with [package] name before enabling the \"rust\" pack",
        ));
    };
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let values = parse_document(&text)?;
    let Some(package_name) = values.package_name else {
        return Err(manifest_error(
            "missing \"package.name\"; add [package] with a non-empty name before enabling the \"rust\" pack",
        ));
    };
    let package_name = normalize_crate_name(&package_name);
    let lib_name = values.lib_name.map(|name| normalize_crate_name(&name));
    let mut crate_prefixes = BTreeSet::new();
    crate_prefixes.insert(package_name.clone());
    if let Some(lib) = &lib_name {
        crate_prefixes.insert(lib.clone());
    }
    Ok(RustManifest {
        package_name,
        lib_name,
        crate_prefixes,
    })
}
