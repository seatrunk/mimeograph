mod analysis;
mod boundary;
mod lexer;
mod manifest;

use std::sync::Mutex;

use crate::core::error::{CoreError, Outcome};
use crate::core::output::AstDiagnostic;
use crate::packs::{Pack as PackTrait, PackContext, ScanResult};

#[derive(Default)]
pub struct Pack {
    cache: analysis::Cache,
}

impl Pack {
    #[must_use]
    pub const fn new() -> Self {
        Self {
            cache: Mutex::new(None),
        }
    }
}

fn outcome<T>(result: Result<T, CoreError>) -> Outcome<T> {
    match result {
        Ok(value) => Outcome::Value(value),
        Err(error) => Outcome::Failure(error),
    }
}

impl PackTrait for Pack {
    fn id(&self) -> &'static str {
        "rust"
    }

    fn extensions(&self) -> &'static [&'static str] {
        &[".rs"]
    }

    fn rule_ids(&self) -> &'static [&'static str] {
        &[
            "rs-no-comments",
            "rs-no-suppression-attr",
            "rs-no-unsafe",
            "rs-string-escape",
            "rs-no-panic-or-swallowed-err",
            "rs-no-shadow-prelude",
            "rs-feature-boundaries",
            "rs-symlink-in-src",
            "rs-parse-error",
        ]
    }

    fn prepare(&self, ctx: &PackContext) -> Outcome<()> {
        outcome(analysis::prepare(ctx, &self.cache))
    }

    fn scan(&self, ctx: &PackContext) -> Outcome<ScanResult> {
        outcome(analysis::scan(ctx, &self.cache))
    }

    fn check_suppressions(&self, ctx: &PackContext) -> Outcome<Vec<String>> {
        outcome(analysis::check_suppressions(ctx, &self.cache))
    }

    fn describe_violations(
        &self,
        ctx: &PackContext,
        files: Option<&[String]>,
    ) -> Outcome<Vec<AstDiagnostic>> {
        outcome(analysis::describe(ctx, files, &self.cache))
    }
}
