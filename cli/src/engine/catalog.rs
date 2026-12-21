use super::RuleSpec;

const LOAD_SPECIFIER_YAML: &str = include_str!("../../../rules/utils/load-specifier.yml");

static RULES: [RuleSpec; 31] = [
    RuleSpec {
        id: "feature-no-parent-import",
        yaml: include_str!("../../../rules/core/feature-no-parent-import.yml"),
    },
    RuleSpec {
        id: "feature-public-api-only",
        yaml: include_str!("../../../rules/core/feature-public-api-only.yml"),
    },
    RuleSpec {
        id: "import-hash-specifier",
        yaml: include_str!("../../../rules/core/import-hash-specifier.yml"),
    },
    RuleSpec {
        id: "no-comments",
        yaml: include_str!("../../../rules/core/no-comments.yml"),
    },
    RuleSpec {
        id: "no-shadow-native-error",
        yaml: include_str!("../../../rules/core/no-shadow-native-error.yml"),
    },
    RuleSpec {
        id: "no-swallowed-catch",
        yaml: include_str!("../../../rules/core/no-swallowed-catch.yml"),
    },
    RuleSpec {
        id: "no-use-effect",
        yaml: include_str!("../../../rules/core/no-use-effect.yml"),
    },
    RuleSpec {
        id: "shared-no-features",
        yaml: include_str!("../../../rules/core/shared-no-features.yml"),
    },
    RuleSpec {
        id: "catch-direct-propagation",
        yaml: include_str!("../../../rules/second-error/catch-direct-propagation.yml"),
    },
    RuleSpec {
        id: "import-literal-specifier",
        yaml: include_str!("../../../rules/second-error/import-literal-specifier.yml"),
    },
    RuleSpec {
        id: "string-no-hex-unicode-escape",
        yaml: include_str!("../../../rules/second-error/string-no-hex-unicode-escape.yml"),
    },
    RuleSpec {
        id: "py-feature-boundaries",
        yaml: include_str!("../../../rules/python/py-feature-boundaries.yml"),
    },
    RuleSpec {
        id: "py-import-literal",
        yaml: include_str!("../../../rules/python/py-import-literal.yml"),
    },
    RuleSpec {
        id: "py-no-comments",
        yaml: include_str!("../../../rules/python/py-no-comments.yml"),
    },
    RuleSpec {
        id: "py-no-docstrings",
        yaml: include_str!("../../../rules/python/py-no-docstrings.yml"),
    },
    RuleSpec {
        id: "py-no-shadow-builtin-exception",
        yaml: include_str!("../../../rules/python/py-no-shadow-builtin-exception.yml"),
    },
    RuleSpec {
        id: "py-no-swallowed-except",
        yaml: include_str!("../../../rules/python/py-no-swallowed-except.yml"),
    },
    RuleSpec {
        id: "py-shared-boundaries",
        yaml: include_str!("../../../rules/python/py-shared-boundaries.yml"),
    },
    RuleSpec {
        id: "py-string-escape",
        yaml: include_str!("../../../rules/python/py-string-escape.yml"),
    },
    RuleSpec {
        id: "go-feature-boundaries",
        yaml: include_str!("../../../rules/go/go-feature-boundaries.yml"),
    },
    RuleSpec {
        id: "go-import-allow",
        yaml: include_str!("../../../rules/go/go-import-allow.yml"),
    },
    RuleSpec {
        id: "go-no-comments",
        yaml: include_str!("../../../rules/go/go-no-comments.yml"),
    },
    RuleSpec {
        id: "go-no-shadow-predeclared",
        yaml: include_str!("../../../rules/go/go-no-shadow-predeclared.yml"),
    },
    RuleSpec {
        id: "go-no-swallowed-err",
        yaml: include_str!("../../../rules/go/go-no-swallowed-err.yml"),
    },
    RuleSpec {
        id: "go-string-escape",
        yaml: include_str!("../../../rules/go/go-string-escape.yml"),
    },
    RuleSpec {
        id: "rs-no-comments",
        yaml: include_str!("../../../rules/rust/rs-no-comments.yml"),
    },
    RuleSpec {
        id: "rs-no-panic-or-swallowed-err",
        yaml: include_str!("../../../rules/rust/rs-no-panic-or-swallowed-err.yml"),
    },
    RuleSpec {
        id: "rs-no-shadow-prelude",
        yaml: include_str!("../../../rules/rust/rs-no-shadow-prelude.yml"),
    },
    RuleSpec {
        id: "rs-no-suppression-attr",
        yaml: include_str!("../../../rules/rust/rs-no-suppression-attr.yml"),
    },
    RuleSpec {
        id: "rs-no-unsafe",
        yaml: include_str!("../../../rules/rust/rs-no-unsafe.yml"),
    },
    RuleSpec {
        id: "rs-string-escape",
        yaml: include_str!("../../../rules/rust/rs-string-escape.yml"),
    },
];

#[must_use]
pub(super) fn load_specifier_yaml() -> &'static str {
    LOAD_SPECIFIER_YAML
}

#[must_use]
pub(super) fn embedded_rules() -> &'static [RuleSpec] {
    &RULES
}
