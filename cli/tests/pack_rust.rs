use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use mimeograph::core::baseline::Counts;
use mimeograph::core::error::Outcome;
use mimeograph::core::output::AstDiagnostic;
use mimeograph::packs::rust::Pack as RustPack;
use mimeograph::packs::{Pack as PackTrait, PackContext, ScanMode, ScanResult};
use tempfile::TempDir;

const CARGO_TOML: &str = "[package]\nname = \"app\"\nversion = \"0.1.0\"\nedition = \"2024\"\n";

const BOUNDARY_RULE: &str = "rs-feature-boundaries";
const SYMLINK_RULE: &str = "rs-symlink-in-src";
const PARSE_RULE: &str = "rs-parse-error";
const SHADOW_RULE: &str = "rs-no-shadow-prelude";
const PANIC_RULE: &str = "rs-no-panic-or-swallowed-err";

#[cfg(unix)]
fn create_symlink(target: &Path, link: &Path) -> Result<bool, Box<dyn Error>> {
    std::os::unix::fs::symlink(target, link)?;
    Ok(true)
}

#[cfg(windows)]
fn create_symlink(target: &Path, link: &Path) -> Result<bool, Box<dyn Error>> {
    let base = link.parent().unwrap_or(Path::new(""));
    let resolved = if target.is_absolute() {
        target.to_path_buf()
    } else {
        base.join(target)
    };
    let result = if resolved.is_dir() {
        std::os::windows::fs::symlink_dir(target, link)
    } else {
        std::os::windows::fs::symlink_file(target, link)
    };
    match result {
        Ok(()) => Ok(true),
        Err(error) if error.raw_os_error() == Some(1314) => Ok(false),
        Err(error) => Err(error.into()),
    }
}

fn write_files(root: &Path, files: &[(&str, &str)]) -> Result<(), Box<dyn Error>> {
    for &(path, content) in files {
        let full = root.join(path);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(full, content)?;
    }
    Ok(())
}

fn context(root: &Path, mode: ScanMode) -> PackContext {
    PackContext {
        root: root.to_path_buf(),
        source_root: "src".to_owned(),
        files: None,
        paths: None,
        mode,
    }
}

fn value<T>(outcome: Outcome<T>) -> Result<T, Box<dyn Error>> {
    match outcome {
        Outcome::Value(value) => Ok(value),
        Outcome::Failure(error) => Err(Box::new(error)),
    }
}

fn error_text<T>(outcome: Outcome<T>) -> Result<String, Box<dyn Error>> {
    match outcome {
        Outcome::Failure(error) => Ok(error.to_string()),
        Outcome::Value(_) => Err("expected failure".to_owned().into()),
    }
}

fn count(counts: &Counts, file: &str, rule: &str) -> u64 {
    counts
        .get(file)
        .and_then(|rules| rules.get(rule))
        .copied()
        .unwrap_or(0)
}

fn scan(ctx: &PackContext) -> Result<ScanResult, Box<dyn Error>> {
    value(RustPack::new().scan(ctx))
}

fn suppressions(ctx: &PackContext) -> Result<Vec<String>, Box<dyn Error>> {
    value(RustPack::new().check_suppressions(ctx))
}

fn prepare(ctx: &PackContext) -> Result<(), Box<dyn Error>> {
    value(RustPack::new().prepare(ctx))
}

#[test]
fn rejects_invalid_cargo_manifests() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    for mode in [ScanMode::Strict, ScanMode::Adoption] {
        let ctx = context(root, mode);
        let missing = error_text(RustPack::new().scan(&ctx))?;
        assert!(missing.contains("Cargo.toml"));
        let missing = error_text(RustPack::new().check_suppressions(&ctx))?;
        assert!(missing.contains("Cargo.toml"));
        let missing = error_text(RustPack::new().prepare(&ctx))?;
        assert!(missing.contains("Cargo.toml"));
    }
    let invalid = [
        "[workspace]\nmembers = []\n",
        "[workspace]\n[package]\nname = \"app\"\n",
        "workspace.members = []\n",
        "[package]\nversion = \"0.1.0\"\n",
        "[package]\nname = \"\"\n",
        "[package]\nname = 123\n",
        "[package.metadata]\nname = \"x\"\n",
        "[package]\nname = \"app\"\n[lib]\nname = \"\"\n",
        "package = { name = \"app\" }\nlib = { name = \"\" }\n",
        "[package]\nname = \"app\"\nname = \"other\"\n",
        "[package]\nname = \"app\"\n[package.workspace]\n",
    ];
    for content in invalid {
        write_files(root, &[("Cargo.toml", content)])?;
        for mode in [ScanMode::Strict, ScanMode::Adoption] {
            let ctx = context(root, mode);
            assert!(error_text(RustPack::new().scan(&ctx))?.contains("Cargo.toml"));
            assert!(error_text(RustPack::new().check_suppressions(&ctx))?.contains("Cargo.toml"));
            assert!(error_text(RustPack::new().prepare(&ctx))?.contains("Cargo.toml"));
        }
    }
    Ok(())
}

#[test]
fn accepts_valid_cargo_manifest_forms() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let cr_mixed = r#"[package]
name = "app"
[lib]
name = """alias\
    lib"""
"#;
    let valid = [
        "[package]\nname = \"my-app\"\nversion = \"0.1.0\"\n".to_owned(),
        r#"# comment
[package]
name = "app" # inline
[lib]
name = "aliaslib"
"#
        .to_owned(),
        "[package]\nname = 'app'\nversion = '0.1.0'\n".to_owned(),
        "package.name = \"app\"\n[package]\nversion = \"0.1.0\"\n".to_owned(),
        r#"[package]
name = "app"
description = "[workspace]\n[workspace.members]"
[package.metadata]
name = "metadata-name"
"#
        .to_owned(),
        r#"[package]
name = "app"
description = """line one\
  \t
  line two"""
"#
        .to_owned(),
        r#"[package]
name = "app"
description = """foo\""""
"#
        .to_owned(),
        r#"[package]
name = "app"
description = """line one\
line two"""
"#
        .to_owned(),
        cr_mixed.to_owned(),
        "[package]\nname = \"app\"\ndescription = \"\"\"foo\\\\\"\"\"\n".to_owned(),
        "[package]\nname = \"app\"\n[lib]\nname = \"\"\"alias\\\r\n  \r\n lib\"\"\"\n".to_owned(),
    ];
    for content in valid {
        write_files(root, &[("Cargo.toml", content.as_str())])?;
        for mode in [ScanMode::Strict, ScanMode::Adoption] {
            let ctx = context(root, mode);
            prepare(&ctx)?;
            let result = scan(&ctx)?;
            assert!(result.counts.is_empty());
            assert_eq!(suppressions(&ctx)?, Vec::<String>::new());
        }
    }
    let bad_cr = "[package]\nname = \"app\"\n[lib]\nname = \"\"\"alias\\\rlib\"\"\"\n";
    write_files(root, &[("Cargo.toml", bad_cr)])?;
    let message = error_text(RustPack::new().scan(&context(root, ScanMode::Strict)))?;
    assert!(message.contains("Cargo.toml"));
    let bad_cr_continuation =
        "[package]\nname = \"app\"\n[lib]\nname = \"\"\"alias\\\r\n\rlib\"\"\"\n";
    write_files(root, &[("Cargo.toml", bad_cr_continuation)])?;
    let message = error_text(RustPack::new().scan(&context(root, ScanMode::Strict)))?;
    assert!(message.contains("Cargo.toml"));
    Ok(())
}

#[test]
fn reports_yaml_rules_with_lexical_postprocessing() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    write_files(
        root,
        &[
            ("Cargo.toml", CARGO_TOML),
            ("src/clean.rs", "pub fn clean() {}\n"),
            (
                "src/comments.rs",
                "// nope\n/// doc\n//! inner\n/** block */\npub fn f() {}\n",
            ),
            (
                "src/doc_attr.rs",
                "#[doc = \"x\"]\n#[cfg_attr(all(), doc = \"y\")]\npub fn f() {}\n",
            ),
            (
                "src/suppression.rs",
                "#[allow(dead_code)]\n#[cfg_attr(all(), r#expect(unused))]\npub fn f() {}\n",
            ),
            ("src/unsafe.rs", "pub fn f() { unsafe { let x = 1; } }\n"),
            ("src/double.rs", "pub fn f() { unsafe {}; unsafe {}; }\n"),
            ("src/escape.rs", r#"pub fn f() -> &'static str { "\x41" }"#),
            ("src/escape_char.rs", r"pub fn f() -> char { '\x41' }"),
            (
                "src/panic.rs",
                "pub fn f(v: Option<u8>) -> u8 { v.unwrap() }\n",
            ),
            ("src/panic_macro.rs", "pub fn f() { panic!(\"boom\"); }\n"),
            (
                "src/panic_match.rs",
                "pub fn f(r: Result<u8, ()>) { match r { Err(_) => (), _ => {} } }\n",
            ),
            ("src/shadow.rs", "pub struct Result;\n"),
            ("src/prelude_use.rs", "use other::Result;\n"),
            (
                "src/attr_strings.rs",
                r##"#[my_attr("doc = \"x\"")]
#[cfg_attr(all(), my_attr(r#"doc = "x""#))]
#[cfg_attr(all(), my_attr("allow(x) ast-grep-ignore"))]
#[cfg_attr(all(), my_attr(r#"unsafe()"#))]
pub fn f() {}
"##,
            ),
        ],
    )?;
    let ctx = context(root, ScanMode::Strict);
    let result = scan(&ctx)?;
    assert_eq!(
        count(&result.counts, "src/comments.rs", "rs-no-comments"),
        4
    );
    assert_eq!(
        count(&result.counts, "src/doc_attr.rs", "rs-no-comments"),
        2
    );
    assert_eq!(
        count(
            &result.counts,
            "src/suppression.rs",
            "rs-no-suppression-attr"
        ),
        2
    );
    assert_eq!(count(&result.counts, "src/unsafe.rs", "rs-no-unsafe"), 1);
    assert_eq!(count(&result.counts, "src/double.rs", "rs-no-unsafe"), 2);
    assert_eq!(
        count(&result.counts, "src/escape.rs", "rs-string-escape"),
        1
    );
    assert_eq!(
        count(&result.counts, "src/escape_char.rs", "rs-string-escape"),
        1
    );
    assert_eq!(count(&result.counts, "src/panic.rs", PANIC_RULE), 1);
    assert_eq!(count(&result.counts, "src/panic_macro.rs", PANIC_RULE), 1);
    assert_eq!(count(&result.counts, "src/panic_match.rs", PANIC_RULE), 1);
    assert_eq!(count(&result.counts, "src/shadow.rs", SHADOW_RULE), 1);
    assert_eq!(count(&result.counts, "src/prelude_use.rs", SHADOW_RULE), 1);
    assert!(!result.counts.contains_key("src/clean.rs"));
    assert!(!result.counts.contains_key("src/attr_strings.rs"));
    assert!(
        result
            .diagnostics
            .iter()
            .any(|line| line.starts_with("src/comments.rs:1: rs-no-comments: "))
    );
    Ok(())
}

#[test]
fn target_exclusion_boundaries_and_symlinks() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    write_files(
        root,
        &[
            ("Cargo.toml", CARGO_TOML),
            ("src/features/demo/mod.rs", "pub mod core;\n"),
            ("src/features/demo/core.rs", "pub fn f() {}\n"),
            ("src/features/other/mod.rs", "pub fn f() {}\n"),
            ("target/ignored.rs", "// nope\npub fn f() {}\n"),
            ("crates/target/keep.rs", "// kept\npub fn f() {}\n"),
            ("src/target/deep.rs", "// kept\npub fn f() {}\n"),
            ("node_modules/pkg/ignored.rs", "// nope\npub fn f() {}\n"),
            ("notes.txt", "// not rust\n"),
            ("assets/dir/file.txt", "data\n"),
            ("assets/target.txt", "// hidden\nfn broken() {\n"),
        ],
    )?;
    let noext_linked = create_symlink(Path::new("../assets/dir"), &root.join("src/noext_link"))?;
    let file_linked = create_symlink(Path::new("../assets/target.txt"), &root.join("src/link.rs"))?;
    let broken_linked = create_symlink(Path::new("../missing.rs"), &root.join("src/broken.rs"))?;
    let ctx = context(root, ScanMode::Strict);
    let result = scan(&ctx)?;
    assert_eq!(
        count(&result.counts, "src/features/demo/mod.rs", BOUNDARY_RULE),
        1
    );
    assert_eq!(
        count(&result.counts, "crates/target/keep.rs", "rs-no-comments"),
        1
    );
    assert_eq!(
        count(&result.counts, "src/target/deep.rs", "rs-no-comments"),
        1
    );
    let linked_entries = [
        (broken_linked, "src/broken.rs"),
        (file_linked, "src/link.rs"),
        (noext_linked, "src/noext_link"),
    ];
    let mut expected_unchecked: Vec<String> = Vec::new();
    let mut linked_count = 0usize;
    for (linked, link) in linked_entries {
        if linked {
            assert_eq!(count(&result.counts, link, SYMLINK_RULE), 1, "{link}");
            expected_unchecked.push(link.to_owned());
            linked_count = linked_count.saturating_add(1);
        } else {
            assert_eq!(count(&result.counts, link, SYMLINK_RULE), 0, "{link}");
        }
    }
    assert_eq!(result.unchecked_files, expected_unchecked);
    assert!(!result.counts.contains_key("target/ignored.rs"));
    assert!(!result.counts.contains_key("node_modules/pkg/ignored.rs"));
    assert_eq!(count(&result.counts, "src/link.rs", "rs-no-comments"), 0);
    assert_eq!(result.counts.len(), 3usize.saturating_add(linked_count));
    Ok(())
}

fn boundary_example_b() -> &'static str {
    r#"mod core;
pub use core::format_greeting;
pub struct Greeting;
impl Greeting {
    pub fn new(_: &str) -> Self {
        Self
    }
}
fn private_fn() {}
pub fn greet() -> &'static str {
    core::format_greeting("x")
}
#[cfg(test)]
mod tests {
    #[test]
    fn works() {}
}
"#
}

#[test]
fn accepts_clean_feature_boundaries_in_directory_and_flat_layouts() -> Result<(), Box<dyn Error>> {
    for flat in [false, true] {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let mut files = vec![
            ("Cargo.toml", CARGO_TOML),
            (
                "src/main.rs",
                "fn main() {\n    app::run();\n    app::features::example_b::greet();\n}\n",
            ),
            (
                "src/lib.rs",
                "pub mod features;\npub mod shared;\npub fn run() {}\n",
            ),
            (
                "src/features/example_b/core.rs",
                "use crate::shared::text::normalize;\npub fn format_greeting(name: &str) -> &'static str {\n    normalize(name)\n}\n",
            ),
            ("src/shared/mod.rs", "pub mod text;\n"),
            (
                "src/shared/text.rs",
                "pub fn normalize(s: &str) -> &'static str {\n    s\n}\n",
            ),
        ];
        if flat {
            files.extend([
                (
                    "src/features/mod.rs",
                    "pub mod example_a;\npub mod example_b;\n",
                ),
                ("src/features/example_a.rs", "pub fn use_b() {}\n"),
                ("src/features/example_b.rs", boundary_example_b()),
            ]);
        } else {
            files.extend([
                (
                    "src/features/mod.rs",
                    "pub mod example_a;\npub mod example_b;\n",
                ),
                (
                    "src/features/example_a/mod.rs",
                    "use crate::features::example_b;\nuse crate::features::example_b::greet;\npub fn use_b() -> &'static str {\n    let greeting = example_b::Greeting::new(\"x\");\n    greet()\n}\n",
                ),
                ("src/features/example_b/mod.rs", boundary_example_b()),
            ]);
        }
        write_files(root, &files)?;
        for mode in [ScanMode::Strict, ScanMode::Adoption] {
            let ctx = context(root, mode);
            let result = scan(&ctx)?;
            assert!(result.counts.is_empty(), "flat={flat} mode={mode:?}");
            assert_eq!(result.diagnostics, Vec::<String>::new());
        }
    }
    Ok(())
}

#[test]
fn reports_feature_boundary_violations() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    write_boundary_negative_files(root)?;
    let ctx = context(root, ScanMode::Strict);
    let result = scan(&ctx)?;
    let violating = [
        "src/features/case_pub/mod.rs",
        "src/features/case_pubcrate/mod.rs",
        "src/features/case_inline/mod.rs",
        "src/features/case_path/mod.rs",
        "src/features/case_cfg_path/mod.rs",
        "src/features/case_include/mod.rs",
        "src/features/case_use/mod.rs",
        "src/features/case_call/mod.rs",
        "src/features/case_private/mod.rs",
        "src/features/case_ghost/mod.rs",
        "src/features/case_alias/mod.rs",
        "src/features/case_glob_features/mod.rs",
        "src/features/case_glob_feature/mod.rs",
        "src/features/case_app/mod.rs",
        "src/shared/neg_run.rs",
        "src/shared/neg_root.rs",
    ];
    for file in violating {
        assert_eq!(count(&result.counts, file, BOUNDARY_RULE), 1, "{file}");
    }
    assert!(!result.counts.contains_key("src/features/case_cfg/mod.rs"));
    assert_eq!(result.counts.len(), violating.len());
    Ok(())
}

fn write_boundary_negative_files(root: &Path) -> Result<(), Box<dyn Error>> {
    write_files(
        root,
        &[
            ("Cargo.toml", CARGO_TOML),
            ("src/features/example_b/mod.rs", boundary_example_b()),
            (
                "src/features/example_b/core.rs",
                "pub fn format_greeting(name: &str) -> &'static str {\n    name\n}\n",
            ),
            ("src/features/case_pub/mod.rs", "pub mod core;\n"),
            (
                "src/features/case_pubcrate/mod.rs",
                "pub(crate) mod core;\n",
            ),
            (
                "src/features/case_inline/mod.rs",
                "mod core {\n    pub fn f() {}\n}\n",
            ),
            (
                "src/features/case_cfg/mod.rs",
                "#[cfg(test)]\nmod tests {\n    fn works() {}\n}\n",
            ),
            (
                "src/features/case_path/mod.rs",
                "#[path = \"../example_b/core.rs\"]\nmod cheat;\n",
            ),
            (
                "src/features/case_cfg_path/mod.rs",
                "#[cfg_attr(all(), path = \"../example_b/core.rs\")]\nmod cheat;\n",
            ),
            (
                "src/features/case_include/mod.rs",
                "include!(\"../example_b/core.rs\");\n",
            ),
            (
                "src/features/case_use/mod.rs",
                "use crate::features::example_b::core::format_greeting;\n",
            ),
            (
                "src/features/case_call/mod.rs",
                "pub fn f() {\n    crate::features::example_b::core::format_greeting(\"x\");\n}\n",
            ),
            (
                "src/features/case_private/mod.rs",
                "pub fn f() {\n    crate::features::example_b::private_fn();\n}\n",
            ),
            (
                "src/features/case_ghost/mod.rs",
                "pub fn f() {\n    crate::features::example_b::ghost();\n}\n",
            ),
            (
                "src/features/case_alias/mod.rs",
                "use crate::features::example_b as b;\npub fn f() {\n    b::core::format_greeting(\"x\");\n}\n",
            ),
            (
                "src/features/case_glob_features/mod.rs",
                "use crate::features::*;\n",
            ),
            (
                "src/features/case_glob_feature/mod.rs",
                "use crate::features::example_b::*;\n",
            ),
            (
                "src/features/case_app/mod.rs",
                "use app::features::example_b::core::format_greeting;\n",
            ),
            (
                "src/shared/neg_run.rs",
                "use crate::features::example_b::greet;\n",
            ),
            (
                "src/shared/neg_root.rs",
                "use crate::features::example_b;\n",
            ),
        ],
    )
}

#[test]
fn reports_super_nested_and_lib_prefix_boundaries() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let inline_manifest = "package = { name = \"app\" }\nlib = { name = \"aliaslib\" }\n";
    write_files(
        root,
        &[
            ("Cargo.toml", inline_manifest),
            ("src/features/example_b/mod.rs", boundary_example_b()),
            (
                "src/features/example_b/core.rs",
                "pub fn format_greeting(name: &str) -> &'static str {\n    name\n}\n",
            ),
            (
                "src/features/case_super/mod.rs",
                "use super::example_b::core::format_greeting;\n",
            ),
            ("src/features/case_super_sub/mod.rs", "mod sub;\n"),
            (
                "src/features/case_super_sub/sub.rs",
                "use super::super::example_b::core::format_greeting;\n",
            ),
            (
                "src/features/case_nested/mod.rs",
                "use crate::{features::{example_b::{self as b, core as c}, *}, shared::text};\n",
            ),
            (
                "src/features/case_aliaslib/mod.rs",
                "use aliaslib::features::example_b::core::format_greeting;\n",
            ),
        ],
    )?;
    let ctx = context(root, ScanMode::Strict);
    let result = scan(&ctx)?;
    for file in [
        "src/features/case_super/mod.rs",
        "src/features/case_super_sub/sub.rs",
        "src/features/case_nested/mod.rs",
        "src/features/case_aliaslib/mod.rs",
    ] {
        assert_eq!(count(&result.counts, file, BOUNDARY_RULE), 1, "{file}");
    }
    assert!(
        !result
            .counts
            .contains_key("src/features/case_super_sub/mod.rs")
    );
    assert_eq!(result.counts.len(), 4);
    let multiline_manifest =
        "[package]\nname = \"app\"\n[lib]\nname = \"\"\"alias\\\r\n    lib\"\"\"\n";
    write_files(root, &[("Cargo.toml", multiline_manifest)])?;
    let result = scan(&ctx)?;
    assert_eq!(
        count(
            &result.counts,
            "src/features/case_aliaslib/mod.rs",
            BOUNDARY_RULE
        ),
        1
    );
    Ok(())
}

#[test]
fn detects_suppressions_without_string_false_positives() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    write_files(
        root,
        &[
            ("Cargo.toml", CARGO_TOML),
            (
                "src/comment.rs",
                "// ast-grep-ignore\n// outro\npub fn f() {}\n",
            ),
            (
                "src/allow.rs",
                "#[allow(dead_code)]\n#[cfg_attr(all(), r#expect(unused))]\npub fn f() {}\n",
            ),
            (
                "src/deep.rs",
                "#[cfg_attr(all(), cfg_attr(all(), r#allow(dead_code)))]\npub fn f() {}\n",
            ),
            (
                "src/strings.rs",
                r##"#[my_attr("allow(x) ast-grep-ignore")]
pub const A: &str = "ast-grep-ignore";
pub const B: &str = r"#[allow(dead_code)]";
pub const C: &str = "allow(dead_code)";
"##,
            ),
        ],
    )?;
    let ctx = context(root, ScanMode::Strict);
    assert_eq!(
        suppressions(&ctx)?,
        vec![
            "src/allow.rs".to_owned(),
            "src/comment.rs".to_owned(),
            "src/deep.rs".to_owned()
        ]
    );
    let result = scan(&ctx)?;
    assert_eq!(count(&result.counts, "src/comment.rs", "rs-no-comments"), 2);
    assert_eq!(
        count(&result.counts, "src/allow.rs", "rs-no-suppression-attr"),
        2
    );
    assert_eq!(
        count(&result.counts, "src/deep.rs", "rs-no-suppression-attr"),
        1
    );
    assert!(!result.counts.contains_key("src/strings.rs"));
    let adoption = context(root, ScanMode::Adoption);
    assert_eq!(suppressions(&adoption)?, suppressions(&ctx)?);
    Ok(())
}

#[test]
fn parse_errors_follow_strict_and_adoption_modes() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    write_files(
        root,
        &[
            ("Cargo.toml", CARGO_TOML),
            ("src/broken.rs", "fn broken() {\n"),
            ("src/allow_broken.rs", "#[allow(dead_code)] fn broken() {\n"),
            (
                "src/comment.rs",
                "// ast-grep-ignore\n// outro\npub fn f() {}\n",
            ),
        ],
    )?;
    let strict = context(root, ScanMode::Strict);
    prepare(&strict)?;
    let result = scan(&strict)?;
    assert!(count(&result.counts, "src/broken.rs", PARSE_RULE) >= 1);
    assert_eq!(count(&result.counts, "src/allow_broken.rs", PARSE_RULE), 1);
    assert_eq!(
        count(
            &result.counts,
            "src/allow_broken.rs",
            "rs-no-suppression-attr"
        ),
        1
    );
    assert_eq!(count(&result.counts, "src/comment.rs", "rs-no-comments"), 2);
    assert!(
        result
            .diagnostics
            .iter()
            .any(|line| line.starts_with("src/broken.rs:1: rs-parse-error: "))
    );
    assert_eq!(
        suppressions(&strict)?,
        vec![
            "src/allow_broken.rs".to_owned(),
            "src/comment.rs".to_owned()
        ]
    );
    let adoption = context(root, ScanMode::Adoption);
    let message = error_text(RustPack::new().prepare(&adoption))?;
    assert!(message.contains("Rust parse error (rs-parse-error) in examined files:"));
    assert!(message.contains("src/broken.rs:1: rs-parse-error: "));
    assert!(message.contains("recognized diagnostics in src/allow_broken.rs:"));
    assert!(message.contains("src/allow_broken.rs:1: rs-no-suppression-attr: "));
    let scan_message = error_text(RustPack::new().scan(&adoption))?;
    assert!(scan_message.contains("src/broken.rs:1: rs-parse-error: "));
    let suppression_message = error_text(RustPack::new().check_suppressions(&adoption))?;
    assert!(suppression_message.contains("src/broken.rs:1: rs-parse-error: "));
    let empty = value(RustPack::new().describe_violations(&strict, Some(&[])))?;
    assert_eq!(empty, Vec::<AstDiagnostic>::new());
    let all = value(RustPack::new().describe_violations(&strict, None))?;
    assert_ne!(all, Vec::<AstDiagnostic>::new());
    assert!(
        all.iter()
            .any(|diagnostic| diagnostic.rule_id == PARSE_RULE)
    );
    let target = vec!["src/comment.rs".to_owned()];
    let filtered = value(RustPack::new().describe_violations(&strict, Some(target.as_slice())))?;
    assert_ne!(filtered, Vec::<AstDiagnostic>::new());
    assert!(
        filtered
            .iter()
            .all(|diagnostic| diagnostic.file == "src/comment.rs")
    );
    let direct_adoption = context(root, ScanMode::Adoption);
    let adoption_filtered =
        value(RustPack::new().describe_violations(&direct_adoption, Some(target.as_slice())))?;
    assert_eq!(adoption_filtered.len(), filtered.len());
    Ok(())
}

#[test]
fn symlink_source_root_is_reported_with_unchecked_files() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    write_files(
        root,
        &[
            ("Cargo.toml", CARGO_TOML),
            ("app_src/main.rs", "fn main() {}\n"),
        ],
    )?;
    if !create_symlink(Path::new("app_src"), &root.join("src"))? {
        return Ok(());
    }
    let ctx = context(root, ScanMode::Strict);
    let result = scan(&ctx)?;
    assert_eq!(count(&result.counts, "src", SYMLINK_RULE), 1);
    assert_eq!(result.unchecked_files, vec!["src".to_owned()]);
    Ok(())
}

#[test]
fn describe_short_circuits_with_files_and_paths_in_adoption_mode() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    write_files(
        root,
        &[
            ("Cargo.toml", CARGO_TOML),
            ("src/comment.rs", "// nope\npub fn f() {}\n"),
        ],
    )?;
    let selected = vec!["src/comment.rs".to_owned()];
    let with_files = PackContext {
        root: root.to_path_buf(),
        source_root: "src".to_owned(),
        files: Some(selected.clone()),
        paths: None,
        mode: ScanMode::Adoption,
    };
    let pack = RustPack::new();
    let from_files = value(pack.describe_violations(&with_files, Some(&selected)))?;
    assert_eq!(from_files, Vec::<AstDiagnostic>::new());
    let all_files = value(pack.describe_violations(&with_files, None))?;
    assert_ne!(all_files, Vec::<AstDiagnostic>::new());
    let with_paths = PackContext {
        root: root.to_path_buf(),
        source_root: "src".to_owned(),
        files: None,
        paths: Some(selected.clone()),
        mode: ScanMode::Adoption,
    };
    let from_paths = value(pack.describe_violations(&with_paths, Some(&selected)))?;
    assert_eq!(from_paths, Vec::<AstDiagnostic>::new());
    let strict = PackContext {
        root: root.to_path_buf(),
        source_root: "src".to_owned(),
        files: Some(selected.clone()),
        paths: None,
        mode: ScanMode::Strict,
    };
    let strict_described = value(pack.describe_violations(&strict, Some(&selected)))?;
    assert_ne!(strict_described, Vec::<AstDiagnostic>::new());
    write_files(root, &[("Cargo.toml", "[workspace]\nmembers = []\n")])?;
    let invalid_from_files = value(pack.describe_violations(&with_files, Some(&selected)))?;
    assert_eq!(invalid_from_files, Vec::<AstDiagnostic>::new());
    let invalid_from_paths = value(pack.describe_violations(&with_paths, Some(&selected)))?;
    assert_eq!(invalid_from_paths, Vec::<AstDiagnostic>::new());
    let invalid_error = error_text(pack.describe_violations(&with_files, None))?;
    assert!(invalid_error.contains("Cargo.toml"));
    Ok(())
}

#[test]
fn cache_reuses_prepared_analysis_and_refreshes_between_runs() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    write_files(
        root,
        &[
            ("Cargo.toml", CARGO_TOML),
            ("src/a.rs", "pub fn clean() {}\n"),
        ],
    )?;
    let ctx = context(root, ScanMode::Strict);
    let pack = RustPack::new();
    value(pack.prepare(&ctx))?;
    write_files(root, &[("src/a.rs", "// forbidden\npub fn f() {}\n")])?;
    let suppressed = value(pack.check_suppressions(&ctx))?;
    assert_eq!(suppressed, Vec::<String>::new());
    let cached_scan = value(pack.scan(&ctx))?;
    assert!(cached_scan.counts.is_empty());
    let cached_described = value(pack.describe_violations(&ctx, None))?;
    assert_eq!(cached_described, Vec::<AstDiagnostic>::new());
    value(pack.prepare(&ctx))?;
    let refreshed = value(pack.scan(&ctx))?;
    assert_eq!(count(&refreshed.counts, "src/a.rs", "rs-no-comments"), 1);
    write_files(root, &[("src/a.rs", "pub fn clean() {}\n")])?;
    let direct_clean = value(pack.scan(&ctx))?;
    assert!(direct_clean.counts.is_empty());
    write_files(root, &[("src/a.rs", "// forbidden\npub fn f() {}\n")])?;
    let direct_dirty = value(pack.scan(&ctx))?;
    assert_eq!(count(&direct_dirty.counts, "src/a.rs", "rs-no-comments"), 1);
    Ok(())
}

fn find_git() -> Result<PathBuf, Box<dyn Error>> {
    let path_var =
        std::env::var_os("PATH").ok_or_else(|| std::io::Error::other("PATH is not set"))?;
    for directory in std::env::split_paths(&path_var) {
        for name in ["git", "git.exe"] {
            let candidate = directory.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    Err("git not found".to_owned().into())
}

fn git_command(dir: &Path, args: &[&str]) -> Result<Output, Box<dyn Error>> {
    let output = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_AUTHOR_EMAIL", "test@example.com")
        .env("GIT_AUTHOR_NAME", "test")
        .env("GIT_COMMITTER_EMAIL", "test@example.com")
        .env("GIT_COMMITTER_NAME", "test")
        .output()?;
    if !output.status.success() {
        return Err(format!(
            "git {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr)
        )
        .into());
    }
    Ok(output)
}

fn init_git(dir: &Path) -> Result<(), Box<dyn Error>> {
    git_command(dir, &["init", "-q", "-b", "main"])?;
    git_command(dir, &["config", "commit.gpgsign", "false"])?;
    git_command(dir, &["add", "-A"])?;
    git_command(dir, &["commit", "-q", "-m", "base"])?;
    Ok(())
}

fn run_binary(
    dir: &Path,
    command: &str,
    path_var: &std::ffi::OsStr,
) -> Result<Output, Box<dyn Error>> {
    Ok(Command::new(env!("CARGO_BIN_EXE_mimeograph"))
        .arg(command)
        .current_dir(dir)
        .env("PATH", path_var)
        .env("NO_COLOR", "1")
        .output()?)
}

fn write_git_shim(git: &Path, directory: &Path) -> Result<(), Box<dyn Error>> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let shim = directory.join("git");
        fs::write(
            &shim,
            format!("#!/bin/sh\nexec \"{}\" \"$@\"\n", git.display()),
        )?;
        fs::set_permissions(&shim, fs::Permissions::from_mode(0o755))?;
    }
    #[cfg(windows)]
    {
        let shim = directory.join("git.cmd");
        fs::write(shim, format!("@\"{}\" %*\r\n", git.display()))?;
    }
    Ok(())
}

fn limited_path(git: &Path) -> Result<(TempDir, std::ffi::OsString), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    write_git_shim(git, temp.path())?;
    let value = temp.path().as_os_str().to_owned();
    Ok((temp, value))
}

#[test]
fn cli_scan_is_self_contained_without_node_or_ast_grep() -> Result<(), Box<dyn Error>> {
    let repo = tempfile::tempdir()?;
    let root = repo.path();
    let config = "{\"version\":1,\"sourceRoot\":\"src\",\"packs\":[\"rust\",\"typescript\"]}\n";
    write_files(
        root,
        &[
            ("mimeograph.json", config),
            ("Cargo.toml", CARGO_TOML),
            (
                "src/bad.rs",
                "// nope\npub fn f() { unsafe { let x = 1; } }\npub fn g() -> &'static str { \"\\x41\" }\n",
            ),
            ("src/comment.ts", "// nope\nexport const value = 1;\n"),
        ],
    )?;
    init_git(root)?;
    for entry in ["rules", "sgconfig.yml", "tools", "node_modules"] {
        assert!(!root.join(entry).exists());
    }
    let git = find_git()?;
    let (_bin, path_var) = limited_path(&git)?;
    let output = run_binary(root, "scan", &path_var)?;
    assert_eq!(output.status.code(), Some(1));
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stdout.contains("error["));
    assert!(!stderr.contains("┌─"));
    assert!(stderr.contains("src/bad.rs:1: rs-no-comments"));
    assert!(stderr.contains("src/bad.rs:2: rs-no-unsafe"));
    assert!(stderr.contains("src/bad.rs:3: rs-string-escape"));
    let init = run_binary(root, "init", &path_var)?;
    assert_eq!(init.status.code(), Some(0));
    assert!(root.join("adoption/baseline.json").exists());
    Ok(())
}

#[test]
fn cli_adoption_precedence_reports_parse_error_before_baseline_writes() -> Result<(), Box<dyn Error>>
{
    let repo = tempfile::tempdir()?;
    let root = repo.path();
    let config = "{\"version\":1,\"sourceRoot\":\"src\",\"packs\":[\"rust\"]}\n";
    write_files(
        root,
        &[
            ("mimeograph.json", config),
            ("Cargo.toml", CARGO_TOML),
            ("src/clean.rs", "pub fn clean() {}\n"),
            ("src/broken.rs", "fn broken() {\n"),
        ],
    )?;
    init_git(root)?;
    let git = find_git()?;
    let (_bin, path_var) = limited_path(&git)?;
    for command in ["init", "update"] {
        let output = run_binary(root, command, &path_var)?;
        assert_eq!(output.status.code(), Some(2), "{command}");
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(text.contains("rs-parse-error"), "{command}: {text}");
        assert!(!root.join("adoption/baseline.json").exists());
    }
    let strict = run_binary(root, "scan", &path_var)?;
    assert_eq!(strict.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&strict.stderr).contains("src/broken.rs:1: rs-parse-error: "));
    assert!(!root.join("adoption/baseline.json").exists());
    write_files(root, &[("src/broken.rs", "pub fn clean() {}\n")])?;
    let seeded = run_binary(root, "init", &path_var)?;
    assert_eq!(seeded.status.code(), Some(0));
    let baseline_path = root.join("adoption/baseline.json");
    let before = fs::read(&baseline_path)?;
    write_files(
        root,
        &[
            ("src/broken.rs", "fn broken() {\n"),
            ("src/suppression.rs", "#[allow(dead_code)]\npub fn f() {}\n"),
        ],
    )?;
    for command in ["scan", "init", "update"] {
        let output = run_binary(root, command, &path_var)?;
        assert_eq!(output.status.code(), Some(2), "{command}");
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(text.contains("rs-parse-error"), "{command}: {text}");
        assert!(!text.contains("Cargo.toml"), "{command}: {text}");
        assert!(
            !text.contains("suppression is prohibited"),
            "{command}: {text}"
        );
        assert_eq!(fs::read(&baseline_path)?, before);
    }
    write_files(root, &[("Cargo.toml", "[workspace]\nmembers = []\n")])?;
    for command in ["scan", "init", "update"] {
        let output = run_binary(root, command, &path_var)?;
        assert_eq!(output.status.code(), Some(2), "{command}");
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(text.contains("Cargo.toml"), "{command}: {text}");
        assert!(!text.contains("rs-parse-error"), "{command}: {text}");
        assert_eq!(fs::read(&baseline_path)?, before);
    }
    Ok(())
}
