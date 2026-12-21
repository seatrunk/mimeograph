import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));

function read(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

const rustRuleIds = [
  "rs-no-comments",
  "rs-no-suppression-attr",
  "rs-no-unsafe",
  "rs-no-panic-or-swallowed-err",
  "rs-string-escape",
  "rs-no-shadow-prelude",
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
  "@ast-grep/cli 0.51.3",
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
  "core/git.mts",
  "statSync",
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

  test("adoption docs and config cover the rust pack and rules", () => {
    const adoption = read("docs/adoption.md");
    const config = read("rules/rust/sgconfig.yml");
    expect(adoption).toContain("The `rust` pack covers `.rs` files");
    expect(adoption).toContain("rules/rust/sgconfig.yml");
    expect(adoption).toContain(
      "`rs-feature-boundaries` is implemented only in `tools/adoption/packs/rust/boundary.mts`",
    );
    expect(adoption).not.toContain("`rs-feature-boundaries` also receives");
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
    for (const ruleId of rustRuleIds.slice(0, 6)) {
      expect(config).toContain(`- ${ruleId}.yml`);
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
    expect(section).toContain("tools/adoption/packs/rust/");
    for (const term of rustLimitTerms) {
      expect(section, term).toContain(term);
    }
  });
});
