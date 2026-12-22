use std::collections::BTreeSet;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use ast_grep_core::AstGrep;
use ast_grep_core::tree_sitter::StrDoc;
use ast_grep_language::SupportLang;

use crate::core::baseline::{Counts, add, compare_text};
use crate::core::error::{CoreError, Outcome};
use crate::core::output::AstDiagnostic;
use crate::engine::{RuleOutcome, RuleSet, ScanMatch};
use crate::packs::{Pack as PackTrait, PackContext, ScanMode, ScanResult};

const EXTENSIONS: &[&str] = &[".py", ".pyi"];

const RULE_IDS: &[&str] = &[
    "py-feature-boundaries",
    "py-import-literal",
    "py-no-comments",
    "py-no-docstrings",
    "py-no-shadow-builtin-exception",
    "py-no-swallowed-except",
    "py-shared-boundaries",
    "py-string-escape",
    "py-symlink-in-src",
];

const SUPPRESSION_MARKERS: [&str; 5] =
    ["ast-grep-ignore", "noqa", "type: ignore", "pyright:", "ty:"];

pub struct Pack;

impl PackTrait for Pack {
    fn id(&self) -> &'static str {
        "python"
    }

    fn extensions(&self) -> &'static [&'static str] {
        EXTENSIONS
    }

    fn rule_ids(&self) -> &'static [&'static str] {
        RULE_IDS
    }

    fn scan(&self, ctx: &PackContext) -> Outcome<ScanResult> {
        outcome(scan_inner(ctx))
    }

    fn check_suppressions(&self, ctx: &PackContext) -> Outcome<Vec<String>> {
        outcome(suppressions_inner(ctx))
    }

    fn describe_violations(
        &self,
        ctx: &PackContext,
        files: Option<&[String]>,
    ) -> Outcome<Vec<AstDiagnostic>> {
        outcome(describe_inner(ctx, files))
    }
}

fn outcome<T>(result: Result<T, CoreError>) -> Outcome<T> {
    match result {
        Ok(value) => Outcome::Value(value),
        Err(error) => Outcome::Failure(error),
    }
}

fn normalize_path(path: &str) -> &str {
    path.strip_prefix("./").unwrap_or(path)
}

fn is_python_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.ends_with(b".py") || bytes.ends_with(b".pyi")
}

fn is_root_venv(path: &str) -> bool {
    path == ".venv" || path.starts_with(".venv/")
}

fn compile_rules(source_root: &str) -> Result<RuleSet, CoreError> {
    match RuleSet::compile(source_root) {
        RuleOutcome::Value(rules) => Ok(rules),
        RuleOutcome::Failure(error) => Err(CoreError::new(error.message())),
    }
}

fn scan_source(rules: &RuleSet, file: &str, source: &str) -> Result<Vec<ScanMatch>, CoreError> {
    match rules.scan_file(file, source) {
        RuleOutcome::Value(matches) => Ok(matches),
        RuleOutcome::Failure(error) => Err(CoreError::new(error.message())),
    }
}

fn read_source(root: &Path, file: &str) -> Result<String, CoreError> {
    fs::read_to_string(root.join(file)).map_err(|error| CoreError::new(error.to_string()))
}

fn walk_python(root: &Path, dir: &str, files: &mut Vec<String>) -> Result<(), CoreError> {
    let path = if dir.is_empty() {
        root.to_path_buf()
    } else {
        root.join(dir)
    };
    let mut entries = Vec::new();
    for entry in fs::read_dir(&path).map_err(|error| CoreError::new(error.to_string()))? {
        entries.push(entry.map_err(|error| CoreError::new(error.to_string()))?);
    }
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        let name_os = entry.file_name();
        let Some(name) = name_os.to_str() else {
            continue;
        };
        let relative = if dir.is_empty() {
            name.to_owned()
        } else {
            format!("{dir}/{name}")
        };
        let file_type = entry
            .file_type()
            .map_err(|error| CoreError::new(error.to_string()))?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if name == ".git" || name == "node_modules" {
                continue;
            }
            if dir.is_empty() && name == ".venv" {
                continue;
            }
            walk_python(root, &relative, files)?;
        } else if file_type.is_file() && is_python_path(&relative) {
            files.push(relative);
        }
    }
    Ok(())
}

fn candidate_files(ctx: &PackContext) -> Result<Vec<String>, CoreError> {
    if let Some(files) = &ctx.files {
        let mut result = Vec::new();
        for file in files {
            let normalized = normalize_path(file);
            if is_python_path(normalized) && !is_root_venv(normalized) {
                result.push(normalized.to_owned());
            }
        }
        return Ok(result);
    }
    let mut files = Vec::new();
    walk_python(&ctx.root, "", &mut files)?;
    files.sort_by(|left, right| compare_text(left, right));
    Ok(files)
}

struct Boundary {
    counts: Counts,
    diagnostics: Vec<String>,
    links: Vec<String>,
}

fn visit_links(root: &Path, dir: &str, links: &mut Vec<String>) -> Result<(), CoreError> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(root.join(dir)).map_err(|error| CoreError::new(error.to_string()))? {
        entries.push(entry.map_err(|error| CoreError::new(error.to_string()))?);
    }
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        let name_os = entry.file_name();
        let Some(name) = name_os.to_str() else {
            continue;
        };
        let relative = format!("{dir}/{name}");
        let file_type = entry
            .file_type()
            .map_err(|error| CoreError::new(error.to_string()))?;
        if file_type.is_symlink() {
            links.push(relative);
            continue;
        }
        let info = match fs::symlink_metadata(root.join(&relative)) {
            Ok(info) => info,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if info.is_dir() {
            if name == ".git" {
                continue;
            }
            visit_links(root, &relative, links)?;
        }
    }
    Ok(())
}

fn walk_links(root: &Path, source_root: &str) -> Result<Vec<String>, CoreError> {
    let info = match fs::symlink_metadata(root.join(source_root)) {
        Ok(info) => info,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(CoreError::new(error.to_string())),
    };
    if info.file_type().is_symlink() {
        return Ok(vec![source_root.to_owned()]);
    }
    if !info.is_dir() {
        return Ok(Vec::new());
    }
    let mut links = Vec::new();
    visit_links(root, source_root, &mut links)?;
    links.sort_by(|left, right| compare_text(left, right));
    Ok(links)
}

fn adoption_links(
    root: &Path,
    source_root: &str,
    paths: &[String],
) -> Result<Vec<String>, CoreError> {
    let prefix = format!("{source_root}/");
    let mut links = Vec::new();
    for path in paths {
        if path != source_root && !path.starts_with(&prefix) {
            continue;
        }
        let info = match fs::symlink_metadata(root.join(path)) {
            Ok(info) => info,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if info.file_type().is_symlink() {
            links.push(path.clone());
        }
    }
    links.sort_by(|left, right| compare_text(left, right));
    Ok(links)
}

fn scan_boundary(ctx: &PackContext) -> Result<Boundary, CoreError> {
    let links = if ctx.mode == ScanMode::Strict || ctx.paths.is_none() {
        walk_links(&ctx.root, &ctx.source_root)?
    } else {
        let paths = ctx.paths.as_deref().unwrap_or(&[]);
        adoption_links(&ctx.root, &ctx.source_root, paths)?
    };
    let mut counts = Counts::new();
    let mut diagnostics = Vec::new();
    let source_root = ctx.source_root.as_str();
    let source_path = format!("{source_root}/");
    for file in &links {
        add(&mut counts, file, "py-symlink-in-src");
        diagnostics.push(format!(
            "{file}: py-symlink-in-src: symbolic links are not allowed inside {source_path}. Move the real file into {source_path} and import it with a normal path."
        ));
    }
    diagnostics.sort_by(|left, right| compare_text(left, right));
    Ok(Boundary {
        counts,
        diagnostics,
        links,
    })
}

fn merge_counts(target: &mut Counts, source: Counts) {
    for (file, rules) in source {
        let target_rules = target.entry(file).or_default();
        for (rule, count) in rules {
            let slot = target_rules.entry(rule).or_insert(0);
            *slot = slot.saturating_add(count);
        }
    }
}

fn scan_inner(ctx: &PackContext) -> Result<ScanResult, CoreError> {
    let rules = compile_rules(&ctx.source_root)?;
    let files = candidate_files(ctx)?;
    let files = without_symlinks(&ctx.root, &files)?;
    let mut counts = Counts::new();
    for file in &files {
        let source = read_source(&ctx.root, file)?;
        for matched in scan_source(&rules, file, &source)? {
            add(&mut counts, file, &matched.rule_id);
        }
    }
    let boundary = scan_boundary(ctx)?;
    merge_counts(&mut counts, boundary.counts);
    Ok(ScanResult {
        counts,
        diagnostics: boundary.diagnostics,
        status: None,
        unchecked_files: boundary.links,
    })
}

fn parse_python(source: &str) -> Result<AstGrep<StrDoc<SupportLang>>, CoreError> {
    match StrDoc::<SupportLang>::try_new(source, SupportLang::Python) {
        Ok(doc) => Ok(AstGrep::doc(doc)),
        Err(message) => Err(CoreError::new(format!(
            "failed to parse document: {message}"
        ))),
    }
}

fn has_suppression_marker(text: &str, marker: &str) -> bool {
    if marker != "ty:" {
        return text.contains(marker);
    }
    text.match_indices(marker).any(|(index, _)| {
        text.get(..index)
            .and_then(|prefix| prefix.chars().next_back())
            .is_none_or(|character| !(character.is_ascii_alphanumeric() || character == '_'))
    })
}

fn has_suppression(source: &str) -> Result<bool, CoreError> {
    let root = parse_python(source)?;
    for node in root.root().dfs() {
        if node.kind().as_ref() != "comment" {
            continue;
        }
        let text = node.text();
        if SUPPRESSION_MARKERS
            .iter()
            .any(|marker| has_suppression_marker(&text, *marker))
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn suppressions_inner(ctx: &PackContext) -> Result<Vec<String>, CoreError> {
    if ctx.files.as_ref().is_some_and(Vec::is_empty) {
        return Ok(Vec::new());
    }
    let files = candidate_files(ctx)?;
    let files = without_symlinks(&ctx.root, &files)?;
    let mut found: BTreeSet<String> = BTreeSet::new();
    for file in files {
        let source = read_source(&ctx.root, &file)?;
        if has_suppression(&source)? {
            found.insert(file);
        }
    }
    let mut result: Vec<String> = found.into_iter().collect();
    result.sort_by(|left, right| compare_text(left, right));
    Ok(result)
}

fn without_symlinks(root: &Path, files: &[String]) -> Result<Vec<String>, CoreError> {
    let mut result = Vec::new();
    for file in files {
        let info = match fs::symlink_metadata(root.join(file)) {
            Ok(info) => info,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(CoreError::new(error.to_string())),
        };
        if !info.file_type().is_symlink() {
            result.push(file.clone());
        }
    }
    Ok(result)
}

fn describe_inner(
    ctx: &PackContext,
    files: Option<&[String]>,
) -> Result<Vec<AstDiagnostic>, CoreError> {
    if files.is_some_and(<[String]>::is_empty) {
        return Ok(Vec::new());
    }
    let rules = compile_rules(&ctx.source_root)?;
    let candidates = match files {
        Some(list) => list
            .iter()
            .map(|file| normalize_path(file))
            .filter(|file| is_python_path(file) && !is_root_venv(file))
            .map(str::to_owned)
            .collect(),
        None => candidate_files(ctx)?,
    };
    let targets = without_symlinks(&ctx.root, &candidates)?;
    let mut diagnostics = Vec::new();
    for file in targets {
        let source = read_source(&ctx.root, &file)?;
        for matched in scan_source(&rules, &file, &source)? {
            diagnostics.push(AstDiagnostic::from_scan_match(&file, &matched));
        }
    }
    Ok(diagnostics)
}
