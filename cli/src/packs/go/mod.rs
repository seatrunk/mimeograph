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

const EXTENSIONS: &[&str] = &[".go"];

const RULE_IDS: &[&str] = &[
    "go-feature-boundaries",
    "go-import-allow",
    "go-no-comments",
    "go-no-shadow-predeclared",
    "go-no-swallowed-err",
    "go-string-escape",
    "go-symlink-in-src",
];

const SUPPRESSION_MARKERS: [&str; 3] = ["ast-grep-ignore", "nolint", "lint:ignore"];

const MISSING_MODULE_FILE: &str = "go.mod: missing at the repository root; add go.mod with a \"module\" line before enabling the \"go\" pack";

const MISSING_MODULE_LINE: &str =
    "go.mod: missing the \"module\" line; add \"module <path>\" to go.mod";

pub struct Pack;

impl PackTrait for Pack {
    fn id(&self) -> &'static str {
        "go"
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

fn is_go_path(path: &str) -> bool {
    path.ends_with(".go")
}

fn unquote(value: &str) -> String {
    for quote in ['"', '`'] {
        if let Some(inner) = value
            .strip_prefix(quote)
            .and_then(|rest| rest.strip_suffix(quote))
        {
            return inner.to_owned();
        }
    }
    value.to_owned()
}

fn read_module(root: &Path) -> Result<String, CoreError> {
    let path = root.join("go.mod");
    if !path.exists() {
        return Err(CoreError::new(MISSING_MODULE_FILE));
    }
    let text =
        fs::read_to_string(&path).map_err(|_error| CoreError::new("go.mod: could not be read"))?;
    for line in text.lines() {
        let trimmed = line.trim_start();
        let Some(rest) = trimmed.strip_prefix("module") else {
            continue;
        };
        let Some(first) = rest.chars().next() else {
            continue;
        };
        if !first.is_whitespace() {
            continue;
        }
        let raw = rest.trim_start().trim_end();
        let without_comment = match raw.find("//") {
            Some(index) => &raw[..index],
            None => raw,
        };
        let cleaned = without_comment.trim();
        let value = unquote(cleaned);
        if !value.is_empty() {
            return Ok(value);
        }
    }
    Err(CoreError::new(MISSING_MODULE_LINE))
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

fn walk_go(root: &Path, dir: &str, files: &mut Vec<String>) -> Result<(), CoreError> {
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
            walk_go(root, &relative, files)?;
        } else if file_type.is_file() && is_go_path(&relative) {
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
            if is_go_path(normalized) {
                result.push(normalized.to_owned());
            }
        }
        return Ok(result);
    }
    let mut files = Vec::new();
    walk_go(&ctx.root, "", &mut files)?;
    files.sort_by(|left, right| compare_text(left, right));
    Ok(files)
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

struct Entries {
    go_files: Vec<String>,
    links: Vec<String>,
}

fn visit_src(root: &Path, dir: &str, entries: &mut Entries) -> Result<(), CoreError> {
    let mut items = Vec::new();
    for entry in fs::read_dir(root.join(dir)).map_err(|error| CoreError::new(error.to_string()))? {
        items.push(entry.map_err(|error| CoreError::new(error.to_string()))?);
    }
    items.sort_by_key(fs::DirEntry::file_name);
    for entry in items {
        let name_os = entry.file_name();
        let Some(name) = name_os.to_str() else {
            continue;
        };
        let relative = format!("{dir}/{name}");
        let file_type = entry
            .file_type()
            .map_err(|error| CoreError::new(error.to_string()))?;
        if file_type.is_symlink() {
            entries.links.push(relative);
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
            visit_src(root, &relative, entries)?;
        } else if info.is_file() && is_go_path(&relative) {
            entries.go_files.push(relative);
        }
    }
    Ok(())
}

fn walk_src(root: &Path, source_root: &str) -> Result<Entries, CoreError> {
    let mut entries = Entries {
        go_files: Vec::new(),
        links: Vec::new(),
    };
    let info = match fs::symlink_metadata(root.join(source_root)) {
        Ok(info) => info,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(entries),
        Err(error) => return Err(CoreError::new(error.to_string())),
    };
    if info.file_type().is_symlink() {
        entries.links.push(source_root.to_owned());
        return Ok(entries);
    }
    if !info.is_dir() {
        return Ok(entries);
    }
    visit_src(root, source_root, &mut entries)?;
    entries
        .go_files
        .sort_by(|left, right| compare_text(left, right));
    entries
        .links
        .sort_by(|left, right| compare_text(left, right));
    Ok(entries)
}

fn adoption_entries(
    root: &Path,
    source_root: &str,
    paths: &[String],
) -> Result<Entries, CoreError> {
    let mut entries = Entries {
        go_files: Vec::new(),
        links: Vec::new(),
    };
    let prefix = format!("{source_root}/");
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
            entries.links.push(path.clone());
            continue;
        }
        if info.is_file() && is_go_path(path) {
            entries.go_files.push(path.clone());
        }
    }
    entries
        .go_files
        .sort_by(|left, right| compare_text(left, right));
    entries
        .links
        .sort_by(|left, right| compare_text(left, right));
    Ok(entries)
}

struct ImportMatch {
    file: String,
    text: String,
    line: usize,
}

fn parse_go(source: &str) -> Result<AstGrep<StrDoc<SupportLang>>, CoreError> {
    match StrDoc::<SupportLang>::try_new(source, SupportLang::Go) {
        Ok(doc) => Ok(AstGrep::doc(doc)),
        Err(message) => Err(CoreError::new(format!(
            "failed to parse document: {message}"
        ))),
    }
}

fn import_matches(file: &str, source: &str) -> Result<Vec<ImportMatch>, CoreError> {
    let root = parse_go(source)?;
    let mut matches = Vec::new();
    for node in root.root().dfs() {
        let kind: &str = node.kind().as_ref();
        if kind != "import_spec" {
            continue;
        }
        let Some(path) = node.field("path") else {
            continue;
        };
        let path_kind = path.kind();
        let path_kind_str: &str = path_kind.as_ref();
        if path_kind_str != "interpreted_string_literal" && path_kind_str != "raw_string_literal" {
            continue;
        }
        matches.push(ImportMatch {
            file: file.to_owned(),
            text: path.text().into_owned(),
            line: path.start_pos().line(),
        });
    }
    Ok(matches)
}

fn is_relative_import(path: &str) -> bool {
    path == "." || path == ".." || path.starts_with("./") || path.starts_with("../")
}

struct Boundary {
    counts: Counts,
    diagnostics: Vec<String>,
    links: Vec<String>,
}

fn scan_boundary(ctx: &PackContext) -> Result<Boundary, CoreError> {
    let module_path = read_module(&ctx.root)?;
    let entries = if ctx.mode == ScanMode::Strict || ctx.paths.is_none() {
        walk_src(&ctx.root, &ctx.source_root)?
    } else {
        let paths = ctx.paths.as_deref().unwrap_or(&[]);
        adoption_entries(&ctx.root, &ctx.source_root, paths)?
    };
    let mut counts = Counts::new();
    let mut diagnostics = Vec::new();
    let source_root = ctx.source_root.as_str();
    let source_path = format!("{source_root}/");
    for file in &entries.links {
        add(&mut counts, file, "go-symlink-in-src");
        diagnostics.push(format!(
            "{file}: go-symlink-in-src: symbolic links are not allowed inside {source_path}. Move the real file into {source_path} and import it with a normal path."
        ));
    }
    let feature_base = format!("{module_path}/{source_root}/features");
    let feature_prefix = format!("{feature_base}/");
    let shared_prefix = format!("{source_root}/shared/");
    for file in &entries.go_files {
        let source = read_source(&ctx.root, file)?;
        for matched in import_matches(file, &source)? {
            let specifier = unquote(&matched.text);
            let context = ImportContext {
                file,
                line: matched.line,
                specifier: &specifier,
                source_path: &source_path,
                feature_base: &feature_base,
                feature_prefix: &feature_prefix,
                shared_prefix: &shared_prefix,
            };
            check_import(&mut counts, &mut diagnostics, &context);
        }
    }
    diagnostics.sort_by(|left, right| compare_text(left, right));
    Ok(Boundary {
        counts,
        diagnostics,
        links: entries.links,
    })
}

struct ImportContext<'a> {
    file: &'a str,
    line: usize,
    specifier: &'a str,
    source_path: &'a str,
    feature_base: &'a str,
    feature_prefix: &'a str,
    shared_prefix: &'a str,
}

fn check_import(counts: &mut Counts, diagnostics: &mut Vec<String>, ctx: &ImportContext<'_>) {
    if is_relative_import(ctx.specifier) {
        return;
    }
    let file = ctx.file;
    let line = ctx.line + 1;
    if file.starts_with(ctx.shared_prefix) {
        if ctx.specifier == ctx.feature_base || ctx.specifier.starts_with(ctx.feature_prefix) {
            add(counts, file, "go-feature-boundaries");
            diagnostics.push(format!(
                "{file}:{line}: go-feature-boundaries: files in shared/ cannot import features or anything below them. Keep shared/ independent of features and move the import to the composition root or to a feature module."
            ));
        }
        return;
    }
    if !ctx.specifier.starts_with(ctx.feature_prefix) {
        return;
    }
    let remainder = &ctx.specifier[ctx.feature_prefix.len()..];
    let mut segments = remainder.split('/');
    let Some(name) = segments.next() else {
        return;
    };
    let segment_count = 1 + segments.count();
    if name.is_empty() || segment_count < 2 {
        return;
    }
    let source_path = ctx.source_path;
    let own_prefix = format!("{source_path}features/{name}/");
    if file.starts_with(&own_prefix) {
        return;
    }
    let feature_base = ctx.feature_base;
    add(counts, file, "go-feature-boundaries");
    diagnostics.push(format!(
        "{file}:{line}: go-feature-boundaries: feature \"{name}\" has subpackages that must stay inside it. Import another feature only through its root package {feature_base}/<name> and keep subpackage imports inside the feature itself."
    ));
}

fn scan_inner(ctx: &PackContext) -> Result<ScanResult, CoreError> {
    read_module(&ctx.root)?;
    let rules = compile_rules(&ctx.source_root)?;
    let files = candidate_files(ctx)?;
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

fn has_suppression(source: &str) -> Result<bool, CoreError> {
    let root = parse_go(source)?;
    for node in root.root().dfs() {
        let kind: &str = node.kind().as_ref();
        if kind != "comment" {
            continue;
        }
        let text = node.text();
        if SUPPRESSION_MARKERS
            .iter()
            .any(|marker| text.contains(*marker))
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn suppressions_inner(ctx: &PackContext) -> Result<Vec<String>, CoreError> {
    read_module(&ctx.root)?;
    if ctx.files.as_ref().is_some_and(Vec::is_empty) {
        return Ok(Vec::new());
    }
    let files = candidate_files(ctx)?;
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
        match fs::symlink_metadata(root.join(file)) {
            Ok(info) => {
                if !info.file_type().is_symlink() {
                    result.push(file.clone());
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(CoreError::new(error.to_string())),
        }
    }
    Ok(result)
}

fn describe_inner(
    ctx: &PackContext,
    files: Option<&[String]>,
) -> Result<Vec<AstDiagnostic>, CoreError> {
    read_module(&ctx.root)?;
    if files.is_some_and(<[String]>::is_empty) {
        return Ok(Vec::new());
    }
    let rules = compile_rules(&ctx.source_root)?;
    let candidates = match files {
        Some(list) => list
            .iter()
            .map(|file| normalize_path(file))
            .filter(|file| is_go_path(file))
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
