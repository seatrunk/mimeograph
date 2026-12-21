use crate::core::error::Outcome;
use crate::packs::{Pack as PackTrait, PackContext, ScanResult};

pub struct Pack;

impl PackTrait for Pack {
    fn id(&self) -> &'static str {
        "python"
    }

    fn extensions(&self) -> &'static [&'static str] {
        &[".py", ".pyi"]
    }

    fn rule_ids(&self) -> &'static [&'static str] {
        &[
            "py-feature-boundaries",
            "py-import-literal",
            "py-no-comments",
            "py-no-docstrings",
            "py-no-shadow-builtin-exception",
            "py-no-swallowed-except",
            "py-shared-boundaries",
            "py-string-escape",
            "py-symlink-in-src",
        ]
    }

    fn scan(&self, _ctx: &PackContext) -> Outcome<ScanResult> {
        Outcome::Value(ScanResult::default())
    }

    fn check_suppressions(&self, _ctx: &PackContext) -> Outcome<Vec<String>> {
        Outcome::Value(Vec::new())
    }
}
