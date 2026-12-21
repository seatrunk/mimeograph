pub mod go;
pub mod python;
pub mod rust;
pub mod typescript;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use crate::core::baseline::Counts;
use crate::core::error::{CoreError, Outcome, resolve};
use crate::core::output::AstDiagnostic;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanMode {
    Strict,
    Adoption,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackContext {
    pub root: PathBuf,
    pub source_root: String,
    pub files: Option<Vec<String>>,
    pub paths: Option<Vec<String>>,
    pub mode: ScanMode,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScanResult {
    pub counts: Counts,
    pub diagnostics: Vec<String>,
    pub status: Option<i32>,
    pub unchecked_files: Vec<String>,
}

pub trait Pack {
    #[must_use]
    fn id(&self) -> &'static str;

    #[must_use]
    fn extensions(&self) -> &'static [&'static str];

    #[must_use]
    fn rule_ids(&self) -> &'static [&'static str];

    #[must_use]
    fn prepare(&self, _ctx: &PackContext) -> Outcome<()> {
        Outcome::Value(())
    }

    #[must_use]
    fn scan(&self, ctx: &PackContext) -> Outcome<ScanResult>;

    #[must_use]
    fn check_suppressions(&self, ctx: &PackContext) -> Outcome<Vec<String>>;

    #[must_use]
    fn describe_violations(
        &self,
        _ctx: &PackContext,
        _files: Option<&[String]>,
    ) -> Outcome<Vec<AstDiagnostic>> {
        Outcome::Value(Vec::new())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CollectedScan {
    pub counts: Counts,
    pub diagnostics: Vec<String>,
    pub status: i32,
}

#[must_use]
pub fn available_pack_ids() -> &'static [&'static str] {
    &["typescript", "python", "go", "rust"]
}

#[must_use]
pub fn load_packs(ids: &[String]) -> Outcome<Vec<Box<dyn Pack>>> {
    let mut packs: Vec<Box<dyn Pack>> = Vec::new();
    for id in ids {
        let pack: Box<dyn Pack> = match id.as_str() {
            "typescript" => Box::new(typescript::Pack),
            "python" => Box::new(python::Pack),
            "go" => Box::new(go::Pack),
            "rust" => Box::new(rust::Pack),
            _ => {
                return Outcome::Failure(CoreError::new(format!("unknown pack \"{id}\"")));
            }
        };
        packs.push(pack);
    }
    Outcome::Value(packs)
}

fn validate_packs_inner(packs: &[Box<dyn Pack>]) -> Result<(), CoreError> {
    let mut owners: HashMap<String, &'static str> = HashMap::new();
    for pack in packs {
        let pack_id = pack.id();
        for rule in pack.rule_ids() {
            if let Some(owner) = owners.get(*rule)
                && *owner != pack_id
            {
                return Err(CoreError::new(format!(
                    "pack \"{pack_id}\" declares rule id \"{rule}\" already declared by pack \"{owner}\""
                )));
            }
            owners.insert((*rule).to_owned(), pack_id);
        }
    }
    Ok(())
}

#[must_use]
pub fn validate_packs(packs: &[Box<dyn Pack>]) -> Outcome<()> {
    match validate_packs_inner(packs) {
        Ok(()) => Outcome::Value(()),
        Err(error) => Outcome::Failure(error),
    }
}

fn normalize_extension(extension: &str) -> String {
    extension.strip_prefix('.').unwrap_or(extension).to_owned()
}

fn extension_of(file: &str) -> String {
    let base = file.rsplit('/').next().unwrap_or(file);
    if base == "." || base == ".." {
        return String::new();
    }
    let Some(index) = base.rfind('.') else {
        return String::new();
    };
    if index == 0 {
        return String::new();
    }
    base[index + 1..].to_owned()
}

fn declared_extensions(pack: &dyn Pack) -> HashSet<String> {
    pack.extensions()
        .iter()
        .map(|extension| normalize_extension(extension))
        .collect()
}

fn validate_file(
    pack: &dyn Pack,
    extensions: &HashSet<String>,
    file: &str,
    kind: &str,
) -> Result<(), CoreError> {
    let extension = extension_of(file);
    if extensions.contains(&extension) {
        return Ok(());
    }
    let shown = if extension.is_empty() {
        "(none)".to_owned()
    } else {
        format!(".{extension}")
    };
    let id = pack.id();
    Err(CoreError::new(format!(
        "pack \"{id}\" returned {kind} \"{file}\" with extension {shown} not in extensions"
    )))
}

fn validate_scan_result(pack: &dyn Pack, result: &ScanResult) -> Result<(), CoreError> {
    let extensions = declared_extensions(pack);
    let rules: HashSet<&str> = pack.rule_ids().iter().copied().collect();
    let unchecked: HashSet<&str> = result.unchecked_files.iter().map(String::as_str).collect();
    for (file, rules_for_file) in &result.counts {
        if !unchecked.contains(file.as_str()) {
            validate_file(pack, &extensions, file, "file")?;
        }
        for rule in rules_for_file.keys() {
            if !rules.contains(rule.as_str()) {
                let id = pack.id();
                return Err(CoreError::new(format!(
                    "pack \"{id}\" returned rule id \"{rule}\" not in ruleIds()"
                )));
            }
        }
    }
    Ok(())
}

fn validate_suppression_files(pack: &dyn Pack, files: &[String]) -> Result<(), CoreError> {
    let extensions = declared_extensions(pack);
    for file in files {
        validate_file(pack, &extensions, file, "suppression file")?;
    }
    Ok(())
}

fn merge_counts(target: &mut Counts, source: &Counts) {
    for (file, rules) in source {
        let target_rules = target.entry(file.clone()).or_default();
        for (rule, count) in rules {
            let slot = target_rules.entry(rule.clone()).or_insert(0);
            *slot = slot.saturating_add(*count);
        }
    }
}

fn collect_scan_inner(
    ctx: &PackContext,
    packs: &[Box<dyn Pack>],
) -> Result<CollectedScan, CoreError> {
    validate_packs_inner(packs)?;
    let mut counts = Counts::new();
    let mut diagnostics = Vec::new();
    let mut status = 0;
    for pack in packs {
        let result = resolve(pack.scan(ctx))?;
        validate_scan_result(pack.as_ref(), &result)?;
        merge_counts(&mut counts, &result.counts);
        diagnostics.extend(result.diagnostics);
        if let Some(pack_status) = result.status
            && pack_status != 0
            && status == 0
        {
            status = pack_status;
        }
    }
    Ok(CollectedScan {
        counts,
        diagnostics,
        status,
    })
}

#[must_use]
pub fn collect_scan(ctx: &PackContext, packs: &[Box<dyn Pack>]) -> Outcome<CollectedScan> {
    match collect_scan_inner(ctx, packs) {
        Ok(collected) => Outcome::Value(collected),
        Err(error) => Outcome::Failure(error),
    }
}

fn collect_suppressions_inner(
    ctx: &PackContext,
    packs: &[Box<dyn Pack>],
) -> Result<Vec<String>, CoreError> {
    let mut found = Vec::new();
    for pack in packs {
        let files = resolve(pack.check_suppressions(ctx))?;
        validate_suppression_files(pack.as_ref(), &files)?;
        found.extend(files);
    }
    Ok(found)
}

#[must_use]
pub fn collect_suppressions(ctx: &PackContext, packs: &[Box<dyn Pack>]) -> Outcome<Vec<String>> {
    match collect_suppressions_inner(ctx, packs) {
        Ok(found) => Outcome::Value(found),
        Err(error) => Outcome::Failure(error),
    }
}
