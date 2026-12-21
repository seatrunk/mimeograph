use crate::core::error::Outcome;
use crate::packs::{Pack as PackTrait, PackContext, ScanResult};

pub struct Pack;

impl PackTrait for Pack {
    fn id(&self) -> &'static str {
        "go"
    }

    fn extensions(&self) -> &'static [&'static str] {
        &[".go"]
    }

    fn rule_ids(&self) -> &'static [&'static str] {
        &[
            "go-feature-boundaries",
            "go-import-allow",
            "go-no-comments",
            "go-no-shadow-predeclared",
            "go-no-swallowed-err",
            "go-string-escape",
            "go-symlink-in-src",
        ]
    }

    fn scan(&self, _ctx: &PackContext) -> Outcome<ScanResult> {
        Outcome::Value(ScanResult::default())
    }

    fn check_suppressions(&self, _ctx: &PackContext) -> Outcome<Vec<String>> {
        Outcome::Value(Vec::new())
    }
}
