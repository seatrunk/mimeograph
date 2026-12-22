mod boundary;
mod support;
mod suppression;

use std::path::Path;

use crate::core::baseline::{Counts, add};
use crate::core::error::{CoreError, Outcome};
use crate::core::output::AstDiagnostic;
use crate::engine::RuleSet;
use crate::packs::{Pack as PackTrait, PackContext, ScanResult};

use self::support::{ast_files, compile_rules, scan_file_matches, without_symlinks};

pub struct Pack;

impl PackTrait for Pack {
    fn id(&self) -> &'static str {
        "typescript"
    }

    fn extensions(&self) -> &'static [&'static str] {
        &[".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]
    }

    fn rule_ids(&self) -> &'static [&'static str] {
        &[
            "shared-no-features",
            "feature-no-parent-import",
            "no-comments",
            "no-shadow-native-error",
            "no-use-effect",
            "import-hash-specifier",
            "feature-public-api-only",
            "no-swallowed-catch",
            "catch-direct-propagation",
            "import-literal-specifier",
            "string-no-hex-unicode-escape",
            "symlink-in-src",
            "backslash-in-specifier",
            "absolute-specifier",
            "url-specifier",
            "relative-outside-src",
        ]
    }

    fn scan(&self, ctx: &PackContext) -> Outcome<ScanResult> {
        match scan_pack(ctx) {
            Ok(result) => Outcome::Value(result),
            Err(error) => Outcome::Failure(error),
        }
    }

    fn check_suppressions(&self, ctx: &PackContext) -> Outcome<Vec<String>> {
        match suppression::find(ctx) {
            Ok(files) => Outcome::Value(files),
            Err(error) => Outcome::Failure(error),
        }
    }

    fn describe_violations(
        &self,
        ctx: &PackContext,
        files: Option<&[String]>,
    ) -> Outcome<Vec<AstDiagnostic>> {
        match describe_pack(ctx, files) {
            Ok(diagnostics) => Outcome::Value(diagnostics),
            Err(error) => Outcome::Failure(error),
        }
    }
}

fn scan_pack(ctx: &PackContext) -> Result<ScanResult, CoreError> {
    let rules = compile_rules(&ctx.source_root)?;
    let files = ast_files(ctx)?;
    let mut counts = Counts::new();
    scan_ast(&rules, &ctx.root, &files, &mut counts)?;
    let boundary_result = boundary::scan(ctx)?;
    merge_counts(&mut counts, boundary_result.counts);
    Ok(ScanResult {
        counts,
        diagnostics: boundary_result.diagnostics,
        status: None,
        unchecked_files: boundary_result.links,
    })
}

fn scan_ast(
    rules: &RuleSet,
    root: &Path,
    files: &[String],
    counts: &mut Counts,
) -> Result<(), CoreError> {
    for file in files {
        let matches = scan_file_matches(rules, root, file)?;
        for matched in matches {
            add(counts, file, &matched.rule_id);
        }
    }
    Ok(())
}

fn merge_counts(target: &mut Counts, source: Counts) {
    for (file, rules) in source {
        let entry = target.entry(file).or_default();
        for (rule, count) in rules {
            let slot = entry.entry(rule).or_insert(0);
            *slot = slot.saturating_add(count);
        }
    }
}

fn describe_pack(
    ctx: &PackContext,
    files: Option<&[String]>,
) -> Result<Vec<AstDiagnostic>, CoreError> {
    let targets = match files {
        Some(selected) => {
            if selected.is_empty() {
                return Ok(Vec::new());
            }
            without_symlinks(&ctx.root, &ctx.source_root, selected)?
        }
        None => ast_files(ctx)?,
    };
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    let rules = compile_rules(&ctx.source_root)?;
    let mut diagnostics = Vec::new();
    for file in &targets {
        let matches = scan_file_matches(&rules, &ctx.root, file)?;
        for matched in matches {
            diagnostics.push(AstDiagnostic::from_scan_match(file, &matched));
        }
    }
    Ok(diagnostics)
}
