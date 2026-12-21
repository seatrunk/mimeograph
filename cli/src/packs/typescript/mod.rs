use crate::core::error::Outcome;
use crate::packs::{Pack as PackTrait, PackContext, ScanResult};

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

    fn scan(&self, _ctx: &PackContext) -> Outcome<ScanResult> {
        Outcome::Value(ScanResult::default())
    }

    fn check_suppressions(&self, _ctx: &PackContext) -> Outcome<Vec<String>> {
        Outcome::Value(Vec::new())
    }
}
