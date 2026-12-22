import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));

function read(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

const rustYamlRuleIds = [
  "rs-no-comments",
  "rs-no-suppression-attr",
  "rs-no-unsafe",
  "rs-no-panic-or-swallowed-err",
  "rs-string-escape",
  "rs-no-shadow-prelude",
];

const rustRuleIds = [
  ...rustYamlRuleIds,
  "rs-feature-boundaries",
  "rs-symlink-in-src",
  "rs-parse-error",
];

const rustLimitTerms = [
  ".ok()",
  ".unwrap_or(",
  ".unwrap_or_else(",
  ".unwrap_or_default()",
  "let _ = <variable>",
  "Dynamic resolution",
  "function pointers",
  "trait objects",
  "function aliases",
  "Err(_) => { let a = 1; }",
  "Err(_) => log_err()",
  "calls that return unit",
  "rs-parse-error",
  "ERROR",
  "tree-sitter-rust",
  "ast-grep-core 0.51.4",
  "rustc",
  "use outro_crate::*;",
  "external symbol table",
  "slice[i]",
  "division by zero",
  "arithmetic overflow",
  "debug mode",
  "std::process::Command",
  "std::process::exit",
  "std::process::abort",
  "std::mem::forget",
  "build.rs",
  "proc-macro",
  "multi-package Cargo workspaces",
  "single Cargo package",
  "[package]",
  "workspace",
  "target/",
  "node_modules/",
  ".rs",
  "cli/src/core/git.rs",
  "symlink_metadata",
  "git ls-files -co --exclude-standard",
  ".gitignore",
  "sourceRoot",
  "symbolic links",
  "python",
  "go",
];

describe("Rust documentation", () => {
  test("README.md cites the Rust template and Path E", () => {
    const readme = read("README.md");
    const line = readme
      .split("\n")
      .find((entry) => entry.includes("Rust project"));
    expect(line).toBeDefined();
    expect(line).toContain("[templates/rust](./templates/rust)");
    expect(line).toContain("Path E");
  });

  test("adoption docs cover the Rust pack, rules and native implementation", () => {
    const adoption = read("docs/adoption.md");
    expect(adoption).toContain("The `rust` pack covers `.rs` files");
    expect(adoption).toContain("cli/src/packs/rust/boundary.rs");
    expect(adoption).toContain(
      "`rs-feature-boundaries` is implemented only in `cli/src/packs/rust/boundary.rs`",
    );
    expect(adoption).not.toContain("`rs-feature-boundaries` also receives");
    expect(adoption).not.toContain("tools/adoption");
    expect(adoption).not.toContain("sgconfig");
    expect(adoption).toContain("ast-grep-core 0.51.4");
    expect(adoption).toContain("cli/src/engine/catalog.rs");
    expect(adoption).toContain("cli/tests/embedded_rules.rs");
    const rustSection = adoption.slice(
      adoption.indexOf("The `rust` pack covers"),
    );
    const rustHeader = rustSection
      .split("\n")
      .find((line) => line.startsWith("| Rule id"));
    expect(rustHeader).toMatch(/^\| Rule id\s+\| Rule file\s+\|$/);
    for (const ruleId of rustRuleIds) {
      expect(adoption).toContain(`| \`${ruleId}\``);
    }
    for (const ruleId of rustYamlRuleIds) {
      const path = `rules/rust/${ruleId}.yml`;
      expect(existsSync(join(root, path)), path).toBe(true);
      expect(read(path)).toContain(`id: ${ruleId}`);
    }
    expect(adoption).toContain("In an examined `.rs` file");
  });

  test("docs/limits.md has a Rust section covering the declared limits", () => {
    const limits = read("docs/limits.md");
    const heading = "\n## Rust\n";
    const start = limits.indexOf(heading);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = limits.slice(start + heading.length);
    const next = rest.search(/\n## /);
    const section = next === -1 ? rest : rest.slice(0, next);
    expect(section).toContain("rules/rust/");
    expect(section).toContain("cli/src/packs/rust/");
    expect(section).toContain("cli/src/core/git.rs");
    for (const term of rustLimitTerms) {
      expect(section, term).toContain(term);
    }
    expect(section).not.toContain("@ast-grep/cli");
    expect(section).not.toContain("core/git.mts");
  });
});
