use std::cmp::Ordering;
use std::collections::BTreeMap;

use serde_json::Value;

use super::error::{CoreError, Outcome};

pub const FILE_PATH: &str = "adoption/baseline.json";

pub(crate) fn json_u64(value: &Value) -> Option<u64> {
    if let Some(number) = value.as_u64() {
        return Some(number);
    }
    let number = value.as_f64()?;
    if !number.is_finite() || number < 0.0 {
        return None;
    }
    let text = number.to_string();
    let digits = text.strip_suffix(".0").unwrap_or(&text);
    digits.parse::<u64>().ok()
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
    if data.get("version").and_then(json_u64) != Some(1) {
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
        for (rule, count_value) in rules {
            let Some(count) = json_u64(count_value).filter(|value| *value >= 1) else {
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
