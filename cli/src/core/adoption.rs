use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use super::baseline::{
    Counts, FILE_PATH, Growth, growth, parse_baseline, serialize_baseline, shrink, total,
};
use super::error::{CoreError, Outcome, resolve};
use super::evaluate::{Problem, evaluate};
use super::git;
use super::output::{AstDiagnostic, Severity, format_ast_diagnostic};
use crate::packs::{
    Pack, PackContext, ScanMode, collect_scan, collect_suppressions, validate_packs,
};

pub const SUPPRESSION_ADVICE: &str =
    "remove the ast-grep-ignore comment and fix the rule violation.";

const FALLBACK_ADVICE: &str = "remove the suppression comment and fix the rule violation.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreConfig {
    pub source_root: String,
    pub suppression_advice: Option<String>,
}

pub struct CommandOptions<'a> {
    pub cwd: &'a Path,
    pub env: &'a BTreeMap<String, String>,
    pub config: &'a CoreConfig,
    pub packs: &'a [Box<dyn Pack>],
    pub stdout: &'a mut dyn Write,
    pub stderr: &'a mut dyn Write,
}

fn write_line(writer: &mut dyn Write, line: &str) -> Result<(), CoreError> {
    writeln!(writer, "{line}").map_err(|error| CoreError::new(error.to_string()))
}

fn require_root(cwd: &Path) -> Result<PathBuf, CoreError> {
    let root = fs::canonicalize(cwd).map_err(|error| CoreError::new(error.to_string()))?;
    let top = resolve(git::top_level(&root))?;
    let top_real = fs::canonicalize(&top).map_err(|error| CoreError::new(error.to_string()))?;
    if top_real != root {
        return Err(CoreError::new(
            "run this from the root of the git repository",
        ));
    }
    Ok(root)
}

fn make_context(
    root: &Path,
    config: &CoreConfig,
    mode: ScanMode,
) -> Result<PackContext, CoreError> {
    let paths = resolve(git::list_paths(root, &config.source_root))?;
    let files = resolve(git::list_files(root, &config.source_root, paths.as_deref()))?;
    Ok(PackContext {
        root: root.to_path_buf(),
        source_root: config.source_root.clone(),
        files,
        paths,
        mode,
    })
}

fn prepare_packs(ctx: &PackContext, packs: &[Box<dyn Pack>]) -> Result<(), CoreError> {
    for pack in packs {
        resolve(pack.prepare(ctx))?;
    }
    Ok(())
}

fn report_suppressions(
    files: &[String],
    config: &CoreConfig,
    stderr: &mut dyn Write,
) -> Result<(), CoreError> {
    let advice = config
        .suppression_advice
        .as_deref()
        .unwrap_or(FALLBACK_ADVICE);
    for file in files {
        write_line(
            stderr,
            &format!("{file}: suppression is prohibited: {advice}"),
        )?;
    }
    Ok(())
}

fn reject_suppressions(
    ctx: &PackContext,
    packs: &[Box<dyn Pack>],
    config: &CoreConfig,
    stderr: &mut dyn Write,
) -> Result<bool, CoreError> {
    let suppressed = resolve(collect_suppressions(ctx, packs))?;
    if suppressed.is_empty() {
        return Ok(false);
    }
    report_suppressions(&suppressed, config, stderr)?;
    Ok(true)
}

fn describe(problem: &Problem) -> String {
    match problem {
        Problem::Strict { file, rule, count } => format!(
            "STRICT {file}: {rule} x{count}: the file is new or changed, so no baseline allowance applies. Fix it."
        ),
        Problem::New {
            file,
            rule,
            count,
            allowed,
        } => format!(
            "NEW    {file}: {rule} x{count}, baseline allows {allowed}. Fix it; the baseline never grows."
        ),
        Problem::Stale {
            file,
            rule,
            count,
            allowed,
        } => format!(
            "STALE  {file}: {rule} x{count}, baseline still lists {allowed}. Run \"pnpm adoption:update\" and commit {FILE_PATH}."
        ),
    }
}

fn load_baseline(root: &Path) -> Result<Counts, CoreError> {
    let text = fs::read_to_string(root.join(FILE_PATH))
        .map_err(|error| CoreError::new(error.to_string()))?;
    resolve(parse_baseline(&text))
}

fn write_baseline(root: &Path, counts: &Counts) -> Result<(), CoreError> {
    let target = root.join(FILE_PATH);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| CoreError::new(error.to_string()))?;
    }
    fs::write(&target, serialize_baseline(counts))
        .map_err(|error| CoreError::new(error.to_string()))?;
    Ok(())
}

fn diagnostic_mentions_file(diagnostic: &str, file: &str) -> bool {
    diagnostic.starts_with(&format!("{file}:"))
}

fn print_problem_diagnostics(
    diagnostics: &[String],
    files: &[String],
    stderr: &mut dyn Write,
) -> Result<(), CoreError> {
    if files.is_empty() {
        return Ok(());
    }
    for diagnostic in diagnostics {
        if files
            .iter()
            .any(|file| diagnostic_mentions_file(diagnostic, file))
        {
            write_line(stderr, diagnostic)?;
        }
    }
    Ok(())
}

fn print_ast_diagnostics(
    diagnostics: &[AstDiagnostic],
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> Result<(), CoreError> {
    let errors = diagnostics
        .iter()
        .filter(|diagnostic| diagnostic.severity == Severity::Error)
        .count();
    for diagnostic in diagnostics {
        let text = format_ast_diagnostic(diagnostic);
        write!(stdout, "{text}").map_err(|error| CoreError::new(error.to_string()))?;
    }
    if errors > 0 {
        write_line(stderr, &format!("{errors} error(s) found in code."))?;
    }
    Ok(())
}

fn scan_strict(cwd: &Path, options: &mut CommandOptions<'_>) -> Result<i32, CoreError> {
    let ctx = make_context(cwd, options.config, ScanMode::Strict)?;
    prepare_packs(&ctx, options.packs)?;
    if reject_suppressions(&ctx, options.packs, options.config, options.stderr)? {
        return Ok(1);
    }
    let collected = resolve(collect_scan(&ctx, options.packs))?;
    for diagnostic in &collected.diagnostics {
        write_line(options.stderr, diagnostic)?;
    }
    for pack in options.packs {
        if pack.id() == "rust" {
            continue;
        }
        let described = resolve(pack.describe_violations(&ctx, None))?;
        print_ast_diagnostics(&described, options.stdout, options.stderr)?;
    }
    if collected.status != 0 {
        return Ok(collected.status);
    }
    if collected.counts.is_empty() {
        Ok(0)
    } else {
        Ok(1)
    }
}

fn scan_inner(options: &mut CommandOptions<'_>) -> Result<i32, CoreError> {
    let cwd = fs::canonicalize(options.cwd).map_err(|error| CoreError::new(error.to_string()))?;
    resolve(validate_packs(options.packs))?;
    if !cwd.join(FILE_PATH).exists() {
        if let Some(top) = resolve(git::try_top_level(&cwd))? {
            let top_real =
                fs::canonicalize(&top).map_err(|error| CoreError::new(error.to_string()))?;
            if top_real != cwd && top_real.join(FILE_PATH).exists() {
                return Err(CoreError::new(
                    "run this from the root of the git repository",
                ));
            }
        }
        return scan_strict(&cwd, options);
    }
    let root = require_root(&cwd)?;
    let ctx = make_context(&root, options.config, ScanMode::Adoption)?;
    prepare_packs(&ctx, options.packs)?;
    let scanned = resolve(collect_scan(&ctx, options.packs))?;
    if reject_suppressions(&ctx, options.packs, options.config, options.stderr)? {
        return Ok(1);
    }
    let baseline = load_baseline(&root)?;
    let base = resolve(git::resolve_base(&root, options.env))?;
    let at_base = resolve(git::read_at(&root, &base, FILE_PATH))?;
    let grown: Vec<Growth> = match at_base {
        None => Vec::new(),
        Some(text) => {
            let base_counts = resolve(parse_baseline(&text))?;
            growth(&baseline, &base_counts)
        }
    };
    let changed = resolve(git::changed_files(&root, &base))?;
    let problems = evaluate(&scanned.counts, &baseline, &changed);
    let base_short: String = base.chars().take(12).collect();
    let changed_count = changed.len();
    let baseline_total = total(&baseline);
    let baseline_files = baseline.len();
    write_line(
        options.stdout,
        &format!(
            "adoption: base {base_short}, {changed_count} changed file(s), baseline {baseline_total} violation(s) in {baseline_files} file(s)"
        ),
    )?;
    for item in &grown {
        let file = &item.file;
        let rule = &item.rule;
        let head = item.head;
        let base_count = item.base;
        write_line(
            options.stdout,
            &format!(
                "GROWTH {file}: {rule} x{head} in {FILE_PATH}, {base_count} at the base. The baseline can only shrink."
            ),
        )?;
    }
    for problem in &problems {
        write_line(options.stdout, &describe(problem))?;
    }
    let mut problem_files: Vec<String> = Vec::new();
    for problem in &problems {
        if problem.is_stale() {
            continue;
        }
        let file = problem.file();
        if !problem_files.iter().any(|existing| existing == file) {
            problem_files.push(file.to_owned());
            if problem_files.len() >= 50 {
                break;
            }
        }
    }
    if !problem_files.is_empty() {
        for pack in options.packs {
            if pack.id() == "rust" {
                continue;
            }
            let described = resolve(pack.describe_violations(&ctx, Some(&problem_files)))?;
            print_ast_diagnostics(&described, options.stdout, options.stderr)?;
        }
    }
    print_problem_diagnostics(&scanned.diagnostics, &problem_files, options.stderr)?;
    if grown.is_empty() && problems.is_empty() {
        write_line(options.stdout, "adoption: ok")?;
        return Ok(0);
    }
    Ok(1)
}

fn init_inner(options: &mut CommandOptions<'_>) -> Result<i32, CoreError> {
    resolve(validate_packs(options.packs))?;
    let root = require_root(options.cwd)?;
    let ctx = make_context(&root, options.config, ScanMode::Adoption)?;
    prepare_packs(&ctx, options.packs)?;
    if reject_suppressions(&ctx, options.packs, options.config, options.stderr)? {
        return Ok(1);
    }
    if root.join(FILE_PATH).exists() {
        write_line(
            options.stdout,
            &format!(
                "{FILE_PATH} already exists. It can only shrink: use \"pnpm adoption:update\"."
            ),
        )?;
        return Ok(1);
    }
    let result = resolve(collect_scan(&ctx, options.packs))?;
    write_baseline(&root, &result.counts)?;
    let violation_total = total(&result.counts);
    let file_total = result.counts.len();
    write_line(
        options.stdout,
        &format!("wrote {FILE_PATH}: {violation_total} violation(s) in {file_total} file(s)"),
    )?;
    Ok(0)
}

fn update_inner(options: &mut CommandOptions<'_>) -> Result<i32, CoreError> {
    resolve(validate_packs(options.packs))?;
    let root = require_root(options.cwd)?;
    let ctx = make_context(&root, options.config, ScanMode::Adoption)?;
    prepare_packs(&ctx, options.packs)?;
    if reject_suppressions(&ctx, options.packs, options.config, options.stderr)? {
        return Ok(1);
    }
    if !root.join(FILE_PATH).exists() {
        write_line(
            options.stdout,
            &format!("{FILE_PATH} does not exist. Run \"pnpm adoption:init\" first."),
        )?;
        return Ok(1);
    }
    let previous = load_baseline(&root)?;
    let result = resolve(collect_scan(&ctx, options.packs))?;
    let next = shrink(&previous, &result.counts);
    write_baseline(&root, &next)?;
    let previous_total = total(&previous);
    let next_total = total(&next);
    let previous_files = previous.len();
    let next_files = next.len();
    write_line(
        options.stdout,
        &format!(
            "{FILE_PATH}: {previous_total} -> {next_total} violation(s), {previous_files} -> {next_files} file(s)"
        ),
    )?;
    Ok(0)
}

pub fn scan(options: &mut CommandOptions<'_>) -> Outcome<i32> {
    match scan_inner(options) {
        Ok(status) => Outcome::Value(status),
        Err(error) => Outcome::Failure(error),
    }
}

pub fn init(options: &mut CommandOptions<'_>) -> Outcome<i32> {
    match init_inner(options) {
        Ok(status) => Outcome::Value(status),
        Err(error) => Outcome::Failure(error),
    }
}

pub fn update(options: &mut CommandOptions<'_>) -> Outcome<i32> {
    match update_inner(options) {
        Ok(status) => Outcome::Value(status),
        Err(error) => Outcome::Failure(error),
    }
}
