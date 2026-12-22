use std::cmp::Ordering;
use std::collections::BTreeMap;

use serde_json::Value;

use super::error::{CoreError, Outcome};

pub const FILE_PATH: &str = "adoption/baseline.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RawJson {
    Number(String),
    Other,
    Object(BTreeMap<String, RawJson>),
}

impl RawJson {
    pub(crate) fn number_at(&self, path: &[&str]) -> Option<&str> {
        let mut current = self;
        for key in path {
            current = match current {
                Self::Object(entries) => entries.get(*key)?,
                _ => return None,
            };
        }
        match current {
            Self::Number(raw) => Some(raw.as_str()),
            _ => None,
        }
    }
}

struct RawParser<'a> {
    text: &'a str,
    bytes: &'a [u8],
    index: usize,
}

impl<'a> RawParser<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            text,
            bytes: text.as_bytes(),
            index: 0,
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.index).copied()
    }

    fn skip_whitespace(&mut self) {
        while let Some(byte) = self.peek() {
            if matches!(byte, b' ' | b'\n' | b'\r' | b'\t') {
                self.index += 1;
            } else {
                break;
            }
        }
    }

    fn parse_string_raw(&mut self) -> Option<&'a str> {
        if self.peek() != Some(b'"') {
            return None;
        }
        let start = self.index;
        self.index += 1;
        while let Some(byte) = self.peek() {
            match byte {
                b'\\' => {
                    self.index += 1;
                    self.peek()?;
                    self.index += 1;
                }
                b'"' => {
                    self.index += 1;
                    return self.text.get(start..self.index);
                }
                _ => self.index += 1,
            }
        }
        None
    }

    fn parse_string(&mut self) -> Option<String> {
        let raw = self.parse_string_raw()?;
        serde_json::from_str::<String>(raw).ok()
    }

    fn parse_number_raw(&mut self) -> Option<&'a str> {
        let start = self.index;
        while let Some(byte) = self.peek() {
            if matches!(byte, b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9') {
                self.index += 1;
            } else {
                break;
            }
        }
        if self.index == start {
            return None;
        }
        self.text.get(start..self.index)
    }

    fn skip_literal(&mut self, literal: &str) -> Option<()> {
        if self.text.get(self.index..)?.starts_with(literal) {
            self.index += literal.len();
            Some(())
        } else {
            None
        }
    }

    fn skip_value(&mut self) -> Option<()> {
        self.skip_whitespace();
        match self.peek()? {
            b'{' => {
                self.index += 1;
                self.skip_whitespace();
                if self.peek() == Some(b'}') {
                    self.index += 1;
                    return Some(());
                }
                loop {
                    self.skip_whitespace();
                    self.parse_string_raw()?;
                    self.skip_whitespace();
                    if self.peek() != Some(b':') {
                        return None;
                    }
                    self.index += 1;
                    self.skip_value()?;
                    self.skip_whitespace();
                    match self.peek()? {
                        b',' => self.index += 1,
                        b'}' => {
                            self.index += 1;
                            return Some(());
                        }
                        _ => return None,
                    }
                }
            }
            b'[' => {
                self.index += 1;
                self.skip_whitespace();
                if self.peek() == Some(b']') {
                    self.index += 1;
                    return Some(());
                }
                loop {
                    self.skip_value()?;
                    self.skip_whitespace();
                    match self.peek()? {
                        b',' => self.index += 1,
                        b']' => {
                            self.index += 1;
                            return Some(());
                        }
                        _ => return None,
                    }
                }
            }
            b'"' => {
                self.parse_string_raw()?;
                Some(())
            }
            b't' => self.skip_literal("true"),
            b'f' => self.skip_literal("false"),
            b'n' => self.skip_literal("null"),
            b'-' | b'0'..=b'9' => {
                self.parse_number_raw()?;
                Some(())
            }
            _ => None,
        }
    }

    fn parse_value(&mut self) -> Option<RawJson> {
        self.skip_whitespace();
        match self.peek()? {
            b'{' => self.parse_object(),
            b'-' | b'0'..=b'9' => self
                .parse_number_raw()
                .map(|raw| RawJson::Number(raw.to_owned())),
            _ => {
                self.skip_value()?;
                Some(RawJson::Other)
            }
        }
    }

    fn parse_object(&mut self) -> Option<RawJson> {
        if self.peek() != Some(b'{') {
            return None;
        }
        self.index += 1;
        self.skip_whitespace();
        let mut entries: BTreeMap<String, RawJson> = BTreeMap::new();
        if self.peek() == Some(b'}') {
            self.index += 1;
            return Some(RawJson::Object(entries));
        }
        loop {
            self.skip_whitespace();
            let key = self.parse_string()?;
            self.skip_whitespace();
            if self.peek() != Some(b':') {
                return None;
            }
            self.index += 1;
            let value = self.parse_value()?;
            entries.insert(key, value);
            self.skip_whitespace();
            match self.peek()? {
                b',' => self.index += 1,
                b'}' => {
                    self.index += 1;
                    return Some(RawJson::Object(entries));
                }
                _ => return None,
            }
        }
    }
}

pub(crate) fn parse_raw_json(text: &str) -> Option<RawJson> {
    let mut parser = RawParser::new(text);
    let value = parser.parse_value()?;
    parser.skip_whitespace();
    if parser.index == parser.text.len() {
        Some(value)
    } else {
        None
    }
}

fn parse_exponent(text: Option<&str>, all_zero: bool) -> Option<i64> {
    let Some(text) = text else {
        return Some(0);
    };
    if text.is_empty() {
        return None;
    }
    let (negative, body) = if let Some(rest) = text.strip_prefix('+') {
        (false, rest)
    } else if let Some(rest) = text.strip_prefix('-') {
        (true, rest)
    } else {
        (false, text)
    };
    if body.is_empty() || !body.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let mut magnitude = 0i64;
    let mut overflow = false;
    for byte in body.bytes() {
        if overflow {
            continue;
        }
        let digit = i64::from(byte - b'0');
        match magnitude
            .checked_mul(10)
            .and_then(|value| value.checked_add(digit))
        {
            Some(value) => magnitude = value,
            None => overflow = true,
        }
    }
    if overflow {
        return if all_zero { Some(0) } else { None };
    }
    if negative {
        magnitude.checked_neg()
    } else {
        Some(magnitude)
    }
}

fn parse_mantissa(mantissa: &str) -> Option<(Vec<u8>, i64)> {
    let (int_part, frac_part) = match mantissa.split_once('.') {
        Some((int_part, frac_part)) => (int_part, frac_part),
        None => (mantissa, ""),
    };
    if int_part.is_empty() || !int_part.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    if mantissa.contains('.')
        && (frac_part.is_empty() || !frac_part.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return None;
    }
    let mut digits: Vec<u8> = Vec::with_capacity(int_part.len().saturating_add(frac_part.len()));
    digits.extend(int_part.bytes());
    digits.extend(frac_part.bytes());
    let int_len = i64::try_from(int_part.len()).ok()?;
    Some((digits, int_len))
}

pub(crate) fn parse_u64_literal(raw: &str) -> Option<u64> {
    if raw.is_empty() || raw.starts_with('-') {
        return None;
    }
    let (mantissa, exponent_text) = match raw.find(['e', 'E']) {
        Some(index) => (&raw[..index], Some(&raw[index + 1..])),
        None => (raw, None),
    };
    let (digits, int_len) = parse_mantissa(mantissa)?;
    let all_zero = digits.iter().all(|byte| *byte == b'0');
    let exponent = parse_exponent(exponent_text, all_zero)?;
    if all_zero {
        return Some(0);
    }
    let decimal_point = i128::from(int_len).checked_add(i128::from(exponent))?;
    if decimal_point <= 0 {
        return None;
    }
    let total = i128::try_from(digits.len()).ok()?;
    let integer_len = decimal_point.min(total);
    let integer_len_usize = usize::try_from(integer_len).ok()?;
    if integer_len < total {
        let fractional = digits.get(integer_len_usize..)?;
        if fractional.iter().any(|byte| *byte != b'0') {
            return None;
        }
    }
    let integer_digits = digits.get(..integer_len_usize)?;
    let first_nonzero = integer_digits.iter().position(|byte| *byte != b'0')?;
    let trailing_zeros_i128 = decimal_point.saturating_sub(total).max(0);
    let significant_digits = i128::try_from(integer_digits.len().saturating_sub(first_nonzero))
        .ok()?
        .checked_add(trailing_zeros_i128)?;
    if significant_digits > 20 {
        return None;
    }
    let trailing_zeros = usize::try_from(trailing_zeros_i128).ok()?;
    let mut value = 0u64;
    for byte in integer_digits.get(first_nonzero..)? {
        let digit = u64::from(byte - b'0');
        value = value.checked_mul(10)?.checked_add(digit)?;
    }
    for _ in 0..trailing_zeros {
        value = value.checked_mul(10)?;
    }
    Some(value)
}

pub type Counts = BTreeMap<String, BTreeMap<String, u64>>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Growth {
    pub file: String,
    pub rule: String,
    pub head: u64,
    pub base: u64,
}

pub(crate) fn compare_text(left: &str, right: &str) -> Ordering {
    left.encode_utf16().cmp(right.encode_utf16())
}

#[must_use]
pub fn count_of(counts: &Counts, file: &str, rule: &str) -> u64 {
    counts
        .get(file)
        .and_then(|rules| rules.get(rule))
        .copied()
        .unwrap_or(0)
}

pub fn add(counts: &mut Counts, file: &str, rule: &str) {
    let rules = counts.entry(file.to_owned()).or_default();
    let count = rules.entry(rule.to_owned()).or_insert(0);
    *count = count.saturating_add(1);
}

#[must_use]
pub fn total(counts: &Counts) -> u64 {
    let mut sum = 0u64;
    for rules in counts.values() {
        for count in rules.values() {
            sum = sum.saturating_add(*count);
        }
    }
    sum
}

fn parse_baseline_inner(text: &str) -> Result<Counts, CoreError> {
    let value: Value = match serde_json::from_str(text) {
        Ok(value) => value,
        Err(_) => return Err(CoreError::new(format!("{FILE_PATH} is not valid JSON"))),
    };
    let Some(raw) = parse_raw_json(text) else {
        return Err(CoreError::new(format!("{FILE_PATH} is not valid JSON")));
    };
    let Value::Object(data) = value else {
        return Err(CoreError::new(format!(
            "{FILE_PATH} must be an object with exactly \"version\" and \"violations\""
        )));
    };
    if data.len() != 2 {
        return Err(CoreError::new(format!(
            "{FILE_PATH} must be an object with exactly \"version\" and \"violations\""
        )));
    }
    if raw.number_at(&["version"]).and_then(parse_u64_literal) != Some(1) {
        return Err(CoreError::new(format!(
            "{FILE_PATH}: unsupported version, expected 1"
        )));
    }
    let Some(Value::Object(violations)) = data.get("violations") else {
        return Err(CoreError::new(format!(
            "{FILE_PATH}: \"violations\" must be an object"
        )));
    };
    let mut counts = Counts::new();
    for (file, rules_value) in violations {
        let Value::Object(rules) = rules_value else {
            return Err(CoreError::new(format!(
                "{FILE_PATH}: \"{file}\" must map at least one rule id to a count"
            )));
        };
        if rules.is_empty() {
            return Err(CoreError::new(format!(
                "{FILE_PATH}: \"{file}\" must map at least one rule id to a count"
            )));
        }
        let mut parsed: BTreeMap<String, u64> = BTreeMap::new();
        for rule in rules.keys() {
            let Some(count) = raw
                .number_at(&["violations", file.as_str(), rule.as_str()])
                .and_then(parse_u64_literal)
                .filter(|value| *value >= 1)
            else {
                return Err(CoreError::new(format!(
                    "{FILE_PATH}: \"{file}\" / \"{rule}\" must be a positive integer"
                )));
            };
            parsed.insert(rule.clone(), count);
        }
        counts.insert(file.clone(), parsed);
    }
    Ok(counts)
}

pub fn parse_baseline(text: &str) -> Outcome<Counts> {
    match parse_baseline_inner(text) {
        Ok(counts) => Outcome::Value(counts),
        Err(error) => Outcome::Failure(error),
    }
}

fn json_quote(text: &str) -> String {
    let mut output = String::from("\"");
    for character in text.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            _ => {
                let code = u32::from(character);
                if code == 0x08 {
                    output.push_str("\\b");
                } else if code == 0x0c {
                    output.push_str("\\f");
                } else if code < 0x20 {
                    output.push_str("\\u00");
                    if let Some(high) = char::from_digit((code >> 4) & 0x0f, 16) {
                        output.push(high);
                    }
                    if let Some(low) = char::from_digit(code & 0x0f, 16) {
                        output.push(low);
                    }
                } else {
                    output.push(character);
                }
            }
        }
    }
    output.push('"');
    output
}

#[must_use]
pub fn serialize_baseline(counts: &Counts) -> String {
    let mut files: Vec<&String> = counts.keys().collect();
    files.sort_by(|left, right| compare_text(left, right));
    let mut output = String::from("{\n  \"version\": 1,\n  \"violations\": {");
    if files.is_empty() {
        output.push_str("}\n}\n");
        return output;
    }
    output.push('\n');
    for (file_index, file) in files.iter().enumerate() {
        let Some(rules) = counts.get(*file) else {
            continue;
        };
        let mut rule_keys: Vec<&String> = rules.keys().collect();
        rule_keys.sort_by(|left, right| compare_text(left, right));
        output.push_str("    ");
        output.push_str(&json_quote(file));
        if rule_keys.is_empty() {
            output.push_str(": {}");
        } else {
            output.push_str(": {\n");
            for (rule_index, rule) in rule_keys.iter().enumerate() {
                let count = rules.get(*rule).copied().unwrap_or(0);
                output.push_str("      ");
                output.push_str(&json_quote(rule));
                output.push_str(": ");
                output.push_str(&count.to_string());
                if rule_index + 1 < rule_keys.len() {
                    output.push(',');
                }
                output.push('\n');
            }
            output.push_str("    }");
        }
        if file_index + 1 < files.len() {
            output.push(',');
        }
        output.push('\n');
    }
    output.push_str("  }\n}\n");
    output
}

#[must_use]
pub fn shrink(previous: &Counts, current: &Counts) -> Counts {
    let mut next = Counts::new();
    for (file, rules) in previous {
        for (rule, allowed) in rules {
            let kept = (*allowed).min(count_of(current, file, rule));
            if kept > 0 {
                next.entry(file.clone())
                    .or_default()
                    .insert(rule.clone(), kept);
            }
        }
    }
    next
}

#[must_use]
pub fn growth(head: &Counts, base: &Counts) -> Vec<Growth> {
    let mut found = Vec::new();
    for (file, rules) in head {
        for (rule, count) in rules {
            let before = count_of(base, file, rule);
            if *count > before {
                found.push(Growth {
                    file: file.clone(),
                    rule: rule.clone(),
                    head: *count,
                    base: before,
                });
            }
        }
    }
    found.sort_by(|left, right| {
        compare_text(&left.file, &right.file).then_with(|| compare_text(&left.rule, &right.rule))
    });
    found
}

#[cfg(test)]
mod tests {
    use super::parse_u64_literal;

    #[test]
    fn parses_exact_json_integer_literals() {
        let cases: [(&str, Option<u64>); 26] = [
            ("1", Some(1)),
            ("1.0", Some(1)),
            ("1e0", Some(1)),
            ("1e+0", Some(1)),
            ("1E1", Some(10)),
            ("10e-1", Some(1)),
            ("100e-2", Some(1)),
            ("0.0", Some(0)),
            ("0e30", Some(0)),
            ("-0.0", None),
            ("-0", None),
            ("-1", None),
            ("+1", None),
            ("1.5", None),
            ("1.00000000000000001", None),
            ("100e-3", None),
            ("1e-1", None),
            ("9007199254740993e0", Some(9_007_199_254_740_993)),
            ("9007199254740993", Some(9_007_199_254_740_993)),
            ("18446744073709551615", Some(u64::MAX)),
            ("18446744073709551615.0", Some(u64::MAX)),
            ("18446744073709551616", None),
            ("1e30", None),
            ("\"1\"", None),
            ("true", None),
            ("null", None),
        ];
        for (raw, expected) in cases {
            assert_eq!(parse_u64_literal(raw), expected, "{raw}");
        }
        assert_eq!(parse_u64_literal(""), None);
    }
}
