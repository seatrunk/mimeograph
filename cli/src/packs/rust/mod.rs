use crate::core::error::Outcome;
use crate::packs::{Pack as PackTrait, PackContext, ScanResult};

pub struct Pack;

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

    fn scan(&self, _ctx: &PackContext) -> Outcome<ScanResult> {
        Outcome::Value(ScanResult::default())
    }

    fn check_suppressions(&self, _ctx: &PackContext) -> Outcome<Vec<String>> {
        Outcome::Value(Vec::new())
    }
}
