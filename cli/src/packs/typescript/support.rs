use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use crate::core::baseline::compare_text;
use crate::core::error::CoreError;
use crate::engine::{RuleOutcome, RuleSet, ScanMatch};
use crate::packs::PackContext;

pub(super) fn is_script_path(path: &str) -> bool {
    const EXTENSIONS: [&str; 8] = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
    EXTENSIONS
        .iter()
        .any(|extension| path.ends_with(*extension))
}

pub(super) fn sort_texts(items: &mut [String]) {
    items.sort_by(|left, right| compare_text(left, right));
}

pub(super) fn source_files(ctx: &PackContext) -> Option<Vec<String>> {
    ctx.files.as_ref().map(|files| {
        files
            .iter()
            .filter(|file| is_script_path(file.as_str()))
            .cloned()
            .collect()
    })
}

pub(super) fn ast_files(ctx: &PackContext) -> Result<Vec<String>, CoreError> {
    match source_files(ctx) {
        Some(files) => without_symlinks(&ctx.root, &ctx.source_root, &files),
        None => walk_script_files(&ctx.root, ""),
    }
}

pub(super) fn walk_script_files(
    root: &Path,
    start_relative: &str,
) -> Result<Vec<String>, CoreError> {
    let start_path = if start_relative.is_empty() {
        root.to_path_buf()
    } else {
        root.join(start_relative)
    };
    let metadata = match fs::symlink_metadata(&start_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(CoreError::new(error.to_string())),
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Ok(Vec::new());
    }
    let mut files = Vec::new();
    visit_script_files(root, start_relative, &mut files)?;
    sort_texts(&mut files);
    Ok(files)
}

fn visit_script_files(
    root: &Path,
    directory: &str,
    files: &mut Vec<String>,
) -> Result<(), CoreError> {
    let path = if directory.is_empty() {
        root.to_path_buf()
    } else {
        root.join(directory)
    };
    let entries = fs::read_dir(&path).map_err(|error| CoreError::new(error.to_string()))?;
    for entry in entries {
        let entry = entry.map_err(|error| CoreError::new(error.to_string()))?;
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            let display = path.join(&file_name);
            return Err(CoreError::new(format!(
                "non-UTF-8 path: {}",
                display.display()
            )));
        };
        if name == "node_modules" || name == ".git" {
            continue;
        }
        let relative = if directory.is_empty() {
            name.to_owned()
        } else {
            format!("{directory}/{name}")
        };
        let metadata = match fs::symlink_metadata(root.join(&relative)) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            visit_script_files(root, &relative, files)?;
        } else if metadata.is_file() && is_script_path(&relative) {
            files.push(relative);
        }
    }
    Ok(())
}

pub(super) fn without_symlinks(
    root: &Path,
    source_root: &str,
    files: &[String],
) -> Result<Vec<String>, CoreError> {
    let prefix = format!("{source_root}/");
    let mut targets = Vec::new();
    for file in files {
        let metadata = match fs::symlink_metadata(root.join(file)) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if metadata.file_type().is_symlink() {
            if file == source_root || file.starts_with(&prefix) {
                continue;
            }
            let followed = match fs::metadata(root.join(file)) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(error) => return Err(CoreError::new(error.to_string())),
            };
            if followed.is_file() && is_script_path(file) {
                targets.push(file.clone());
            }
            continue;
        }
        if metadata.is_dir() {
            let mut nested = walk_script_files(root, file)?;
            targets.append(&mut nested);
            continue;
        }
        if metadata.is_file() && is_script_path(file) {
            targets.push(file.clone());
        }
    }
    Ok(targets)
}

pub(super) fn compile_rules(source_root: &str) -> Result<RuleSet, CoreError> {
    match RuleSet::compile(source_root) {
        RuleOutcome::Value(rules) => Ok(rules),
        RuleOutcome::Failure(error) => Err(CoreError::new(error.message())),
    }
}

pub(super) fn scan_file_matches(
    rules: &RuleSet,
    root: &Path,
    file: &str,
) -> Result<Vec<ScanMatch>, CoreError> {
    let source =
        fs::read_to_string(root.join(file)).map_err(|error| CoreError::new(error.to_string()))?;
    match rules.scan_file(file, &source) {
        RuleOutcome::Value(matches) => Ok(matches),
        RuleOutcome::Failure(error) => Err(CoreError::new(error.message())),
    }
}

pub(super) fn unquote(text: &str) -> &str {
    if text.chars().count() < 2 {
        return "";
    }
    let first = text.chars().next();
    let last = text.chars().last();
    match (first, last) {
        (Some(start), Some(end)) if start == end && matches!(start, '"' | '\'' | '`') => {
            &text[start.len_utf8()..text.len() - end.len_utf8()]
        }
        _ => text,
    }
}
