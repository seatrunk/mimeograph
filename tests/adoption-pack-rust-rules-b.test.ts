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

const panicRule = "rs-no-panic-or-swallowed-err";
const shadowRule = "rs-no-shadow-prelude";

function scanRepo(repo: { dir: string }, mode: "strict" | "adoption") {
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

const validFiles: Record<string, string> = {
  "mimeograph.json": rustConfig,
  "Cargo.toml": cargoToml,
  "src/clean.rs": [
    "fn fallible() -> Result<u8, &'static str> {",
    "    Ok(1)",
    "}",
    "",
    "pub struct AppError;",
    "",
    "pub fn clean(",
    "    r: Result<u8, &'static str>,",
    "    opt: Option<u8>,",
    "    x: u8,",
    ") -> Result<u8, &'static str> {",
    "    let v = fallible()?;",
    "    let _ = fallible()?;",
    "    let _ = x;",
    "    let y = r.ok();",
    "    assert_eq!(x, x);",
    "    if let Some(value) = opt {",
    "        let _ = value;",
    "    }",
    "    while let Some(value) = opt {",
    "        let _ = value;",
    "        break;",
    "    }",
    "    let closure = |opt: Option<u8>| match opt {",
    "        None => 0,",
    "        Some(value) => value,",
    "    };",
    "    let matched = match r {",
    "        Ok(value) => value,",
    "        Err(e) => return Err(e),",
    "    };",
    "    let _ = (v, y, closure, matched);",
    "    Ok(x)",
    "}",
    "",
  ].join("\n"),
  "src/patterns.rs": [
    "pub fn patterns(",
    "    opt: Option<u8>,",
    "    r: Result<u8, &'static str>,",
    ") -> Result<u8, &'static str> {",
    "    let closure = |value: Option<u8>| match value {",
    "        None => 0,",
    "        Some(v) => v,",
    "    };",
    "    if let Some(v) = opt {",
    "        let _ = v;",
    "    }",
    "    while let Some(v) = opt {",
    "        let _ = v;",
    "        break;",
    "    }",
    "    match r {",
    "        Ok(v) => Ok(closure(Some(v))),",
    "        Err(e) => return Err(e),",
    "    }",
    "}",
    "",
  ].join("\n"),
  "src/macro_string.rs": [
    "pub fn log() {",
    '    println!("x.unwrap() // allow(all)");',
    "}",
    "",
  ].join("\n"),
  "src/imports.rs": [
    "use std::result::Result::Ok as MyOk;",
    "use std::result::Result::{Ok as MyOkAlias};",
    "",
    "pub fn valid_imports() -> (Result<u8, ()>, Result<u8, ()>) {",
    "    (MyOk(1), MyOkAlias(2))",
    "}",
    "",
  ].join("\n"),
  "src/import_macro.rs": [
    "macro_rules! import_tokens {",
    "    () => {",
    "        use std::result::Result::Ok as MyOk;",
    "        use std::result::Result::{Ok as MyOkAlias};",
    "    };",
    "}",
    "",
  ].join("\n"),
  "src/panic_module.rs": [
    "mod panic {",
    "    macro_rules! something {",
    "        ($value:expr) => {",
    "            $value",
    "        };",
    "    }",
    "",
    "    pub(crate) use something;",
    "}",
    "",
    "pub fn custom_macro() -> u8 {",
    "    panic::something!(1)",
    "}",
    "",
  ].join("\n"),
};

const invalidFiles: Record<string, string> = {
  "mimeograph.json": rustConfig,
  "Cargo.toml": cargoToml,
  "src/twice.rs": [
    "pub fn f(x: Option<u8>, y: Option<u8>) -> u8 {",
    "    let a = x.unwrap();",
    "    let b = y.unwrap();",
    "    a + b",
    "}",
    "",
  ].join("\n"),
  "src/macro_token.rs": [
    "pub fn f(x: Option<u8>) -> u8 {",
    "    assert_eq!(x.unwrap(), 1);",
    "    0",
    "}",
    "",
  ].join("\n"),
  "src/panic_macro.rs": 'pub fn f() {\n    panic!("boom");\n}\n',
  "src/discard.rs":
    "fn fetch() -> u32 {\n    1\n}\n\npub fn f() {\n    let _ = fetch();\n}\n",
  "src/format_discard.rs": 'pub fn f() {\n    let _ = format!("x");\n}\n',
  "src/underscore_assign.rs":
    "fn fetch() -> u32 {\n    1\n}\n\npub fn f() {\n    _ = fetch();\n}\n",
  "src/await_discard.rs": [
    "async fn fetch() -> u32 {",
    "    1",
    "}",
    "",
    "pub async fn f() {",
    "    let _ = fetch().await;",
    "}",
    "",
  ].join("\n"),
  "src/err_arm.rs": [
    "pub fn f(r: Result<(), ()>) {",
    "    match r {",
    "        Ok(()) => (),",
    "        Err(_) => {}",
    "    }",
    "}",
    "",
  ].join("\n"),
  "src/if_let_err.rs": [
    "pub fn f(r: Result<(), ()>) {",
    "    if let Err(_) = r {}",
    "}",
    "",
  ].join("\n"),
  "src/shadow_decl.rs": "pub struct Result;\n",
  "src/shadow_import.rs": "use std::result::Result as Ok;\n",
  "src/shadow_enum.rs": "pub enum Option {\n    A,\n}\n",
  "src/shadow_generic.rs":
    "pub fn g<Result>(x: Result) -> Result {\n    x\n}\n",
  "src/shadow_macro.rs": [
    "macro_rules! panic {",
    "    () => {};",
    "}",
    "macro_rules! debug_assert {",
    "    () => {};",
    "}",
    "",
  ].join("\n"),
  "src/shadow_binding.rs": [
    "pub fn bindings(xs: &[u8], Option: u8) -> u8 {",
    "    for Result in xs {",
    "        let _ = Result;",
    "    }",
    "    let Result = Option;",
    "    let closure = |Result: u8| Result;",
    "    closure(Result)",
    "}",
    "",
  ].join("\n"),
  "src/shadow_import_qualified.rs": "use std::result::Result;\n",
  "src/shadow_import_option.rs": "use std::option::Option;\n",
  "src/shadow_import_ok.rs": "use std::result::Result::Ok;\n",
  "src/panic_path.rs": 'pub fn f() {\n    core::panic!("boom");\n}\n',
  "src/closure_macro.rs": [
    "macro_rules! closure {",
    "    () => {",
    "        let _ = |_, Result| Result;",
    "    };",
    "}",
    "",
  ].join("\n"),
  "src/closure_binding.rs": [
    "pub fn closure_binding() -> u8 {",
    "    let closure = |_, Result: u8| Result;",
    "    closure(0u8, 1u8)",
    "}",
    "",
  ].join("\n"),
};

const expectedCounts: Record<string, Record<string, number>> = {
  "src/twice.rs": { [panicRule]: 2 },
  "src/macro_token.rs": { [panicRule]: 1 },
  "src/panic_macro.rs": { [panicRule]: 1 },
  "src/discard.rs": { [panicRule]: 1 },
  "src/format_discard.rs": { [panicRule]: 1 },
  "src/underscore_assign.rs": { [panicRule]: 1 },
  "src/await_discard.rs": { [panicRule]: 1 },
  "src/err_arm.rs": { [panicRule]: 1 },
  "src/if_let_err.rs": { [panicRule]: 1 },
  "src/shadow_decl.rs": { [shadowRule]: 1 },
  "src/shadow_import.rs": { [shadowRule]: 1 },
  "src/shadow_enum.rs": { [shadowRule]: 1 },
  "src/shadow_generic.rs": { [shadowRule]: 1 },
  "src/shadow_macro.rs": { [shadowRule]: 2 },
  "src/shadow_binding.rs": { [shadowRule]: 4 },
  "src/shadow_import_qualified.rs": { [shadowRule]: 1 },
  "src/shadow_import_option.rs": { [shadowRule]: 1 },
  "src/shadow_import_ok.rs": { [shadowRule]: 1 },
  "src/panic_path.rs": { [panicRule]: 1 },
  "src/closure_macro.rs": { [shadowRule]: 1 },
  "src/closure_binding.rs": { [shadowRule]: 1 },
};

describe.concurrent("rust panic and shadow rules", { timeout: 120_000 }, () => {
  test("accepts valid propagation, assertions and prelude patterns", () =>
    withRepo(validFiles, (repo) => {
      for (const mode of ["strict", "adoption"] as const) {
        const result = scanRepo(repo, mode);
        expect(result.counts.size).toBe(0);
        expect(result.diagnostics).toEqual([]);
      }
    }));

  test("reports panic methods, macros, Err arms, discards and shadows", () =>
    withRepo(invalidFiles, (repo) => {
      for (const mode of ["strict", "adoption"] as const) {
        const result = scanRepo(repo, mode);
        expect(result.counts.size).toBe(Object.keys(expectedCounts).length);
        for (const [file, rules] of Object.entries(expectedCounts)) {
          for (const [rule, count] of Object.entries(rules)) {
            expect(result.counts.get(file)?.get(rule)).toBe(count);
          }
        }
        expect(result.diagnostics).toHaveLength(26);
        for (const diagnostic of result.diagnostics) {
          expect(diagnostic).toMatch(/^src\/[a-z_]+\.rs:\d+: rs-[a-z-]+: /);
        }
        expect(
          result.diagnostics.filter((diagnostic) =>
            diagnostic.startsWith("src/twice.rs:2: "),
          ),
        ).toHaveLength(1);
        expect(
          result.diagnostics.filter((diagnostic) =>
            diagnostic.startsWith("src/macro_token.rs:2: "),
          ),
        ).toHaveLength(1);
        expect(
          result.diagnostics.filter((diagnostic) =>
            diagnostic.startsWith("src/shadow_binding.rs:1: "),
          ),
        ).toHaveLength(1);
      }
    }));

  test("ignores prelude names in generic, tuple and pattern positions", () =>
    withRepo(
      {
        "mimeograph.json": rustConfig,
        "Cargo.toml": cargoToml,
        "src/call_generic.rs": "fn f() { call::<u8, Result, u8>(); }\n",
        "src/trait_bound.rs": "trait Foo: Bar<A, Result, B> {}\n",
        "src/type_pair.rs": "type Pair = (u8, Option, u8);\n",
        "src/ok_pattern.rs": "fn f() { let Ok(x) = r; }\n",
        "src/result_struct_pattern.rs":
          "fn f() { let Result { a }: Result<T, E> = r; }\n",
        "src/panic_hook.rs": "fn f() { panic::set_hook(); }\n",
      },
      (repo) => {
        const result = scanRepo(repo, "strict");
        expect(result.counts.size).toBe(0);
        expect(result.diagnostics).toEqual([]);
      },
    ));

  test("counts two occurrences of the same id on the same line", () =>
    withRepo(
      {
        "mimeograph.json": rustConfig,
        "Cargo.toml": cargoToml,
        "src/twice_one_line.rs":
          "pub fn f(x: Option<u8>, y: Option<u8>) -> u8 { let a = x.unwrap(); let b = y.unwrap(); a + b }\n",
      },
      (repo) => {
        const result = scanRepo(repo, "strict");
        expect(result.counts.get("src/twice_one_line.rs")?.get(panicRule)).toBe(
          2,
        );
        expect(
          result.diagnostics.filter((diagnostic) =>
            diagnostic.startsWith(
              "src/twice_one_line.rs:1: rs-no-panic-or-swallowed-err: ",
            ),
          ),
        ).toHaveLength(2);
      },
    ));
});
