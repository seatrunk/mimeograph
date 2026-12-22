use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use serde_json::Value;

use super::baseline::{RawJson, parse_raw_json, parse_u64_literal};
use super::error::{CoreError, Outcome};

pub const FILE_NAME: &str = "mimeograph.json";
pub const DEFAULT_SOURCE_ROOT: &str = "src";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryConfig {
    pub source_root: String,
    pub packs: Vec<String>,
}

fn config_error(message: impl Into<String>) -> CoreError {
    let detail = message.into();
    CoreError::new(format!("{FILE_NAME}: {detail}"))
}

fn validate_version(data: &serde_json::Map<String, Value>, raw: &RawJson) -> Result<(), CoreError> {
    if !data.contains_key("version") {
        return Err(config_error("\"version\" is required"));
    }
    if raw.number_at(&["version"]).and_then(parse_u64_literal) != Some(1) {
        return Err(config_error("unsupported \"version\", expected 1"));
    }
    Ok(())
}

fn validate_source_root(
    root: &Path,
    data: &serde_json::Map<String, Value>,
) -> Result<String, CoreError> {
    let Some(value) = data.get("sourceRoot") else {
        return Err(config_error("\"sourceRoot\" is required"));
    };
    let Some(text) = value.as_str() else {
        return Err(config_error(
            "\"sourceRoot\" must be a single relative POSIX directory",
        ));
    };
    if text.is_empty() {
        return Err(config_error(
            "\"sourceRoot\" must be a single relative POSIX directory",
        ));
    }
    if text.starts_with('/')
        || text.ends_with('/')
        || text.contains('\\')
        || text.contains(char::from(0u8))
    {
        return Err(config_error(format!(
            "\"sourceRoot\" \"{text}\" must be relative POSIX without leading or trailing slash"
        )));
    }
    let parts: Vec<&str> = text.split('/').collect();
    if parts
        .iter()
        .any(|part| part.is_empty() || *part == "." || *part == "..")
    {
        return Err(config_error(format!(
            "\"sourceRoot\" \"{text}\" must not contain empty, \".\" or \"..\" segments"
        )));
    }
    let mut current = root.to_path_buf();
    for part in parts {
        current.push(part);
        let info = match fs::symlink_metadata(&current) {
            Ok(info) => info,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return Err(config_error(format!(
                    "\"sourceRoot\" directory \"{text}\" does not exist"
                )));
            }
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if info.file_type().is_symlink() {
            return Err(config_error(format!(
                "\"sourceRoot\" \"{text}\" must not be a symbolic link"
            )));
        }
        if !info.is_dir() {
            return Err(config_error(format!(
                "\"sourceRoot\" \"{text}\" must be a directory"
            )));
        }
    }
    Ok(text.to_owned())
}

fn validate_packs(
    data: &serde_json::Map<String, Value>,
    available_packs: &[&str],
) -> Result<Vec<String>, CoreError> {
    let Some(value) = data.get("packs") else {
        return Err(config_error("\"packs\" is required"));
    };
    let Some(entries) = value.as_array() else {
        return Err(config_error(
            "\"packs\" must be a non-empty list of pack ids",
        ));
    };
    if entries.is_empty() {
        return Err(config_error(
            "\"packs\" must be a non-empty list of pack ids",
        ));
    }
    let mut seen: HashSet<String> = HashSet::new();
    let mut packs = Vec::new();
    for entry in entries {
        let Some(id) = entry.as_str() else {
            return Err(config_error(
                "\"packs\" must contain only non-empty pack ids",
            ));
        };
        if id.is_empty() {
            return Err(config_error(
                "\"packs\" must contain only non-empty pack ids",
            ));
        }
        if !available_packs.contains(&id) {
            return Err(config_error(format!(
                "\"packs\" contains unknown pack id \"{id}\""
            )));
        }
        if !seen.insert(id.to_owned()) {
            return Err(config_error(format!("\"packs\" repeats pack id \"{id}\"")));
        }
        packs.push(id.to_owned());
    }
    Ok(packs)
}

fn read_config_inner(root: &Path, available_packs: &[&str]) -> Result<RepositoryConfig, CoreError> {
    let path = root.join(FILE_NAME);
    if !path.exists() {
        return Ok(RepositoryConfig {
            source_root: DEFAULT_SOURCE_ROOT.to_owned(),
            packs: vec!["typescript".to_owned()],
        });
    }
    let Ok(text) = fs::read_to_string(&path) else {
        return Err(config_error("could not be read"));
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return Err(config_error("is not valid JSON"));
    };
    let Some(raw) = parse_raw_json(&text) else {
        return Err(config_error("is not valid JSON"));
    };
    let Value::Object(data) = value else {
        return Err(config_error("must be a JSON object"));
    };
    for key in data.keys() {
        if !matches!(key.as_str(), "version" | "sourceRoot" | "packs") {
            return Err(config_error(format!("unknown key \"{key}\"")));
        }
    }
    validate_version(&data, &raw)?;
    let source_root = validate_source_root(root, &data)?;
    let packs = validate_packs(&data, available_packs)?;
    Ok(RepositoryConfig { source_root, packs })
}

pub fn read_config(root: &Path, available_packs: &[&str]) -> Outcome<RepositoryConfig> {
    match read_config_inner(root, available_packs) {
        Ok(config) => Outcome::Value(config),
        Err(error) => Outcome::Failure(error),
    }
}
