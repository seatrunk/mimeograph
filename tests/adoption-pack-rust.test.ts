import { describe, expect, test } from "vitest";
import rustPack from "../tools/adoption/packs/rust/index.mts";
import { withRepo } from "./adoption-repo.ts";

const rustConfig = JSON.stringify({
  version: 1,
  sourceRoot: "src",
  packs: ["rust"],
});

const cargoToml = [
  "[package]",
  'name = "app"',
  'version = "0.1.0"',
  'edition = "2024"',
  "",
].join("\n");

const fixtureFiles: Record<string, string> = {
  "mimeograph.json": rustConfig,
  "Cargo.toml": cargoToml,
  "src/clean.rs": [
    'pub type SafeCallback = extern "C" fn();',
    'pub extern "C" fn ffi() {}',
    "#[derive(Debug)]",
    "pub struct S;",
    "pub fn safe() -> &'static str {",
    '    let raw = r"\\x41";',
    '    let text = "a\\nb\\tc\\"\\\\";',
    "    let ch = '\\'';",
    "    let _ = (raw, text, ch);",
    '    "ok"',
    "}",
    "",
  ].join("\n"),
  "src/comments.rs": "// nope\npub fn f() {}\n",
  "src/suppression.rs":
    "#[allow(dead_code)]\n#[cfg_attr(all(), r#expect(unused))]\npub fn f() {}\n",
  "src/unsafe.rs": "pub fn f() { unsafe { let x = 1; } }\n",
  "src/escape.rs": 'pub fn f() -> &\'static str { "\\x41" }\n',
  "src/macro.rs":
    "macro_rules! m { () => { unsafe { let _ = 1; } }; }\npub fn use_m() { m!(); }\n",
  "src/println.rs": 'pub fn f() { println!("\\x41"); }\n',
  "src/double.rs": "pub fn f() { unsafe {}; unsafe {}; }\n",
  "src/ignored.rs": "// ast-grep-ignore\n// segundo\npub fn f() {}\n",
  "notes.txt": "// not rust\n",
};

const cliFiles: Record<string, string> = {
  "mimeograph.json": rustConfig,
  "Cargo.toml": cargoToml,
  "src/bad.rs": [
    "// nope",
    "pub fn f() { unsafe { let x = 1; } }",
    'pub fn g() -> &\'static str { "\\x41" }',
    "",
  ].join("\n"),
};

function scanRepo(
  repo: { dir: string },
  mode: "strict" | "adoption" = "strict",
) {
  const result = rustPack.scan({
    root: repo.dir,
    sourceRoot: "src",
    files: null,
    paths: null,
    mode,
  });
  if (result instanceof Promise) {
    throw new Error("rust pack scan must be synchronous");
  }
  return result;
}

describe.concurrent("rust adoption pack", { timeout: 120_000 }, () => {
  test("declares the rust id, extensions and rs-prefixed rules", () => {
    expect(rustPack.id).toBe("rust");
    expect(rustPack.extensions).toEqual([".rs"]);
    const ruleIds = rustPack.ruleIds();
    expect(ruleIds.every((ruleId) => ruleId.startsWith("rs-"))).toBe(true);
    expect(ruleIds).toEqual(
      expect.arrayContaining([
        "rs-no-comments",
        "rs-no-suppression-attr",
        "rs-no-unsafe",
        "rs-string-escape",
      ]),
    );
    expect(rustPack.passthrough).toBeUndefined();
    expect(rustPack.showDiagnostics).toBeUndefined();
  });

  test("reports the four rules with counts, line diagnostics, macros and ignored comments", () =>
    withRepo(fixtureFiles, (repo) => {
      for (const mode of ["strict", "adoption"] as const) {
        const result = scanRepo(repo, mode);
        expect(result.counts.size).toBe(8);
        expect(
          result.counts.get("src/comments.rs")?.get("rs-no-comments"),
        ).toBe(1);
        expect(
          result.counts
            .get("src/suppression.rs")
            ?.get("rs-no-suppression-attr"),
        ).toBe(2);
        expect(result.counts.get("src/unsafe.rs")?.get("rs-no-unsafe")).toBe(1);
        expect(
          result.counts.get("src/escape.rs")?.get("rs-string-escape"),
        ).toBe(1);
        expect(result.counts.get("src/macro.rs")?.get("rs-no-unsafe")).toBe(1);
        expect(
          result.counts.get("src/println.rs")?.get("rs-string-escape"),
        ).toBe(1);
        expect(result.counts.get("src/double.rs")?.get("rs-no-unsafe")).toBe(2);
        expect(result.counts.get("src/ignored.rs")?.get("rs-no-comments")).toBe(
          2,
        );
        expect(result.counts.has("src/clean.rs")).toBe(false);
        expect(result.counts.has("notes.txt")).toBe(false);
        expect(result.diagnostics).toHaveLength(11);
        expect(
          result.diagnostics.some((diagnostic) =>
            diagnostic.startsWith("src/comments.rs:1: rs-no-comments: "),
          ),
        ).toBe(true);
        expect(
          result.diagnostics.filter((diagnostic) =>
            diagnostic.startsWith(
              "src/suppression.rs:1: rs-no-suppression-attr: ",
            ),
          ),
        ).toHaveLength(1);
        expect(
          result.diagnostics.filter((diagnostic) =>
            diagnostic.startsWith(
              "src/suppression.rs:2: rs-no-suppression-attr: ",
            ),
          ),
        ).toHaveLength(1);
        expect(
          result.diagnostics.filter((diagnostic) =>
            diagnostic.startsWith("src/double.rs:1: rs-no-unsafe: "),
          ),
        ).toHaveLength(2);
        expect(
          result.diagnostics.filter((diagnostic) =>
            diagnostic.startsWith("src/ignored.rs:1: rs-no-comments: "),
          ),
        ).toHaveLength(1);
        expect(
          result.diagnostics.filter((diagnostic) =>
            diagnostic.startsWith("src/ignored.rs:2: rs-no-comments: "),
          ),
        ).toHaveLength(1);
        for (const diagnostic of result.diagnostics) {
          expect(diagnostic).toMatch(/^src\/[a-z]+\.rs:\d+: rs-[a-z-]+: /);
        }
      }
    }));

  test("ignores attribute string literals and counts each doc token", () =>
    withRepo(
      {
        "mimeograph.json": rustConfig,
        "Cargo.toml": cargoToml,
        "src/attr_doc_string.rs":
          '#[my_attr("doc = \\"x\\"")]\npub fn f() {}\n',
        "src/attr_raw_doc.rs": '#[my_attr(r#"doc = "x""#)]\npub fn f() {}\n',
        "src/attr_unsafe_string.rs":
          '#[cfg_attr(all(), my_attr("unsafe()"))]\npub fn f() {}\n',
        "src/attr_raw_unsafe.rs":
          '#[cfg_attr(all(), my_attr(r#"unsafe()"#))]\npub fn f() {}\n',
        "src/doc_twice.rs":
          '#[cfg_attr(all(), doc = "a", doc = "b")]\npub fn f() {}\n',
        "src/doc_single.rs": '#[doc = "x"]\npub fn f() {}\n',
        "src/unsafe_attr.rs":
          '#[unsafe(no_mangle)]\npub extern "C" fn f() {}\n',
        "src/cfg_doc.rs": '#[cfg_attr(all(), doc = "x")]\npub fn f() {}\n',
        "src/cfg_unsafe.rs":
          '#[cfg_attr(all(), unsafe(no_mangle))]\npub extern "C" fn f() {}\n',
      },
      (repo) => {
        const result = scanRepo(repo);
        expect(result.counts.get("src/attr_doc_string.rs")).toBeUndefined();
        expect(result.counts.get("src/attr_raw_doc.rs")).toBeUndefined();
        expect(result.counts.get("src/attr_unsafe_string.rs")).toBeUndefined();
        expect(result.counts.get("src/attr_raw_unsafe.rs")).toBeUndefined();
        expect(
          result.counts.get("src/doc_twice.rs")?.get("rs-no-comments"),
        ).toBe(2);
        expect(
          result.counts.get("src/doc_single.rs")?.get("rs-no-comments"),
        ).toBe(1);
        expect(
          result.counts.get("src/unsafe_attr.rs")?.get("rs-no-unsafe"),
        ).toBe(1);
        expect(result.counts.get("src/cfg_doc.rs")?.get("rs-no-comments")).toBe(
          1,
        );
        expect(
          result.counts.get("src/cfg_unsafe.rs")?.get("rs-no-unsafe"),
        ).toBe(1);
        expect(result.diagnostics).toHaveLength(6);
      },
    ));

  test("strict CLI scan reports the rust diagnostics", () =>
    withRepo(cliFiles, (repo) => {
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("src/bad.rs:1: rs-no-comments");
      expect(result.text).toContain("src/bad.rs:2: rs-no-unsafe");
      expect(result.text).toContain("src/bad.rs:3: rs-string-escape");
    }));
});
