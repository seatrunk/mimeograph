#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LexedIdentifier {
    pub text: String,
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClosureEvent {
    pub character: char,
    pub position: usize,
}

pub fn is_identifier_start(character: char) -> bool {
    character.is_ascii_alphabetic() || character == '_'
}

pub fn is_identifier_continue(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '_'
}

pub fn normalize_identifier(text: &str) -> &str {
    text.strip_prefix("r#").unwrap_or(text)
}

#[must_use]
pub fn has_rs_suffix(value: &str) -> bool {
    value.strip_suffix(".rs").is_some()
}

pub fn is_whitespace(character: char) -> bool {
    character.is_whitespace() || u32::from(character) == 0xFEFF
}

pub fn starts_with_chars(chars: &[char], index: usize, pattern: &str) -> bool {
    pattern
        .chars()
        .enumerate()
        .all(|(offset, expected)| chars.get(index + offset) == Some(&expected))
}

pub fn byte_offset(content: &str, char_index: usize) -> usize {
    content
        .char_indices()
        .nth(char_index)
        .map_or(content.len(), |(index, _)| index)
}

pub fn line_of(content: &str, char_index: usize) -> usize {
    content
        .chars()
        .take(char_index)
        .filter(|character| *character == '\n')
        .count()
}

pub fn next_non_whitespace(chars: &[char], index: usize) -> usize {
    let mut cursor = index;
    while cursor < chars.len() && is_whitespace(chars[cursor]) {
        cursor += 1;
    }
    cursor
}

pub fn previous_non_whitespace(chars: &[char], index: usize) -> Option<usize> {
    if index == 0 {
        return None;
    }
    let mut cursor = index - 1;
    loop {
        if !is_whitespace(chars[cursor]) {
            return Some(cursor);
        }
        if cursor == 0 {
            return None;
        }
        cursor -= 1;
    }
}

pub fn skip_quoted(chars: &[char], index: usize, quote: char) -> usize {
    let mut cursor = index + 1;
    while cursor < chars.len() {
        let character = chars[cursor];
        if character == '\\' {
            cursor += 2;
            continue;
        }
        if character == quote {
            return cursor + 1;
        }
        cursor += 1;
    }
    chars.len()
}

pub fn skip_block_comment(chars: &[char], index: usize) -> usize {
    let mut depth = 1usize;
    let mut cursor = index + 2;
    while cursor < chars.len() && depth > 0 {
        if starts_with_chars(chars, cursor, "/*") {
            depth += 1;
            cursor += 2;
            continue;
        }
        if starts_with_chars(chars, cursor, "*/") {
            depth -= 1;
            cursor += 2;
            continue;
        }
        cursor += 1;
    }
    cursor
}

pub fn raw_string_hash_count(chars: &[char], index: usize) -> Option<usize> {
    let mut cursor = index;
    match chars.get(cursor).copied() {
        Some('r') => cursor += 1,
        Some('b' | 'c') if chars.get(cursor + 1) == Some(&'r') => cursor += 2,
        _ => return None,
    }
    let mut hashes = 0usize;
    while chars.get(cursor) == Some(&'#') {
        hashes += 1;
        cursor += 1;
    }
    if chars.get(cursor) == Some(&'"') {
        Some(hashes)
    } else {
        None
    }
}

pub fn skip_raw_string(chars: &[char], index: usize, hashes: usize) -> usize {
    let mut cursor = index;
    if chars.get(cursor) == Some(&'r') {
        cursor += 1;
    } else {
        cursor += 2;
    }
    cursor += hashes + 1;
    while cursor < chars.len() {
        if chars[cursor] == '"' {
            let mut end = cursor + 1;
            let mut matched = 0usize;
            while matched < hashes && chars.get(end) == Some(&'#') {
                matched += 1;
                end += 1;
            }
            if matched == hashes {
                return end;
            }
        }
        cursor += 1;
    }
    chars.len()
}

pub fn skip_char_literal(chars: &[char], index: usize) -> Option<usize> {
    let cursor = index + 1;
    if cursor >= chars.len() {
        return None;
    }
    if chars[cursor] == '\\' {
        let mut current = cursor + 1;
        while current < chars.len() {
            if chars[current] == '\\' {
                current += 2;
                continue;
            }
            if chars[current] == '\'' {
                return Some(current + 1);
            }
            if chars[current] == '\n' {
                return None;
            }
            current += 1;
        }
        return None;
    }
    if chars.get(cursor + 1) == Some(&'\'') {
        Some(cursor + 2)
    } else {
        None
    }
}

pub fn lex_chars(chars: &[char]) -> Vec<LexedIdentifier> {
    let mut tokens = Vec::new();
    let mut cursor = 0usize;
    while cursor < chars.len() {
        let character = chars[cursor];
        if starts_with_chars(chars, cursor, "//") {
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
        if starts_with_chars(chars, cursor, "/*") {
            cursor = skip_block_comment(chars, cursor);
            continue;
        }
        if let Some(hashes) = raw_string_hash_count(chars, cursor) {
            cursor = skip_raw_string(chars, cursor, hashes);
            continue;
        }
        if matches!(character, 'b' | 'c') && chars.get(cursor + 1) == Some(&'"') {
            cursor = skip_quoted(chars, cursor + 1, '"');
            continue;
        }
        if matches!(character, 'b' | 'c') && chars.get(cursor + 1) == Some(&'\'') {
            cursor = skip_char_literal(chars, cursor + 1).unwrap_or(cursor + 2);
            continue;
        }
        if character == '"' {
            cursor = skip_quoted(chars, cursor, '"');
            continue;
        }
        if character == '\'' {
            cursor = skip_char_literal(chars, cursor).unwrap_or(cursor + 1);
            continue;
        }
        if is_identifier_start(character) {
            let mut end = cursor + 1;
            while end < chars.len() && is_identifier_continue(chars[end]) {
                end += 1;
            }
            let word: String = chars[cursor..end].iter().collect();
            if word == "r"
                && chars.get(end) == Some(&'#')
                && chars
                    .get(end + 1)
                    .is_some_and(|character| is_identifier_start(*character))
            {
                let mut raw_end = end + 2;
                while raw_end < chars.len() && is_identifier_continue(chars[raw_end]) {
                    raw_end += 1;
                }
                tokens.push(LexedIdentifier {
                    text: chars[cursor..raw_end].iter().collect(),
                    start: cursor,
                    end: raw_end,
                });
                cursor = raw_end;
                continue;
            }
            tokens.push(LexedIdentifier {
                text: word,
                start: cursor,
                end,
            });
            cursor = end;
            continue;
        }
        cursor += 1;
    }
    tokens
}

pub fn lex_identifiers(content: &str) -> Vec<LexedIdentifier> {
    let chars: Vec<char> = content.chars().collect();
    lex_chars(&chars)
}

pub fn closure_events(chars: &[char]) -> Vec<ClosureEvent> {
    let mut events = Vec::new();
    let mut cursor = 0usize;
    while cursor < chars.len() {
        let character = chars[cursor];
        if starts_with_chars(chars, cursor, "//") {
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
        if starts_with_chars(chars, cursor, "/*") {
            cursor = skip_block_comment(chars, cursor);
            continue;
        }
        if let Some(hashes) = raw_string_hash_count(chars, cursor) {
            cursor = skip_raw_string(chars, cursor, hashes);
            continue;
        }
        if matches!(character, 'b' | 'c') && chars.get(cursor + 1) == Some(&'"') {
            cursor = skip_quoted(chars, cursor + 1, '"');
            continue;
        }
        if matches!(character, 'b' | 'c') && chars.get(cursor + 1) == Some(&'\'') {
            cursor = skip_char_literal(chars, cursor + 1).unwrap_or(cursor + 2);
            continue;
        }
        if character == '"' {
            cursor = skip_quoted(chars, cursor, '"');
            continue;
        }
        if character == '\'' {
            cursor = skip_char_literal(chars, cursor).unwrap_or(cursor + 1);
            continue;
        }
        if starts_with_chars(chars, cursor, "||") {
            cursor += 2;
            continue;
        }
        if "|()[]{}<>".contains(character) {
            events.push(ClosureEvent {
                character,
                position: cursor,
            });
        }
        cursor += 1;
    }
    events
}

pub fn opens_closure_parameters(chars: &[char], position: usize) -> bool {
    let Some(previous) = previous_non_whitespace(chars, position) else {
        return false;
    };
    let character = chars[previous];
    if "=([{,;:>".contains(character) {
        return true;
    }
    if !is_identifier_start(character) {
        return false;
    }
    let mut start = previous;
    while start > 0 && is_identifier_continue(chars[start]) {
        start -= 1;
    }
    if !is_identifier_continue(chars[start]) {
        start += 1;
    }
    let word: String = chars[start..=previous].iter().collect();
    matches!(
        word.as_str(),
        "move" | "async" | "static" | "return" | "yield" | "break"
    )
}

pub fn is_member_access(chars: &[char], index: usize) -> bool {
    let Some(previous) = previous_non_whitespace(chars, index) else {
        return false;
    };
    let character = chars[previous];
    if character == '.' {
        return true;
    }
    if character == ':' {
        return previous_non_whitespace(chars, previous).is_some_and(|before| chars[before] == ':');
    }
    false
}

pub fn followed_by_double_colon(chars: &[char], index: usize) -> bool {
    let next = next_non_whitespace(chars, index);
    chars.get(next) == Some(&':') && chars.get(next + 1) == Some(&':')
}

pub fn has_suppression_attribute(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    for token in lex_chars(&chars) {
        let name = normalize_identifier(&token.text);
        if name != "allow" && name != "expect" {
            continue;
        }
        let next = next_non_whitespace(&chars, token.end);
        if chars.get(next) == Some(&'(') {
            return true;
        }
    }
    false
}
