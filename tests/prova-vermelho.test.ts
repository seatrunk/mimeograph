import { describe, expect, test } from "vitest";
import {
  evaluate,
  exemption,
  isScoped,
  parseHunks,
  parseNameStatus,
  parseTests,
  productionFiles,
  shouldRunProof,
} from "../.github/workflows/prova-vermelho/prova-vermelho.mjs";
import type {
  ChangedFile,
  TestEntry,
} from "../.github/workflows/prova-vermelho/prova-vermelho.mjs";

function namedTest(tests: TestEntry[], name: string): TestEntry {
  const found = tests.find((entry) => entry.name === name);
  if (found === undefined) {
    throw new Error(`missing test: ${name}`);
  }
  return found;
}

function scopedEntry(name: string, extra: Partial<TestEntry> = {}): TestEntry {
  return {
    name,
    each: false,
    startLine: 1,
    endLine: 3,
    ...extra,
  };
}

describe("scope", () => {
  test("scopes new test files and it/test declarations on changed lines", () => {
    const source = [
      'import { it, test } from "vitest";',
      "",
      'it("untouched", () => {',
      "  expect(1).toBe(1);",
      "});",
      "",
      'test("changed", () => {',
      "  expect(1).toBe(2);",
      "});",
    ].join("\n");
    const tests = parseTests(source);
    expect(tests.map((entry) => entry.name)).toEqual(["untouched", "changed"]);
    const untouched = namedTest(tests, "untouched");
    const changed = namedTest(tests, "changed");
    const changedLine = { all: false, lines: new Set([8]) };
    expect(isScoped(untouched, changedLine, "M")).toBe(false);
    expect(isScoped(changed, changedLine, "M")).toBe(true);
    const newFile = { all: true, lines: new Set<number>() };
    expect(isScoped(untouched, newFile, "A")).toBe(true);
    expect(isScoped(changed, newFile, "A")).toBe(true);
  });

  test("ignores a test whose title is not a string literal", () => {
    const source = [
      'const title = "dynamic";',
      "it(title, () => {});",
      'test("literal", () => {});',
    ].join("\n");
    const tests = parseTests(source);
    expect(tests.map((entry) => entry.name)).toEqual(["literal"]);
  });

  test("ignores it/test text inside comments, strings and regex literals", () => {
    const source = [
      '// it("comment", () => {});',
      '/* test("block", () => {}); */',
      'const text = "it(\\"string\\", () => {})";',
      'const pattern = /test\\("regex", \\(\\) => {}\\)/;',
      'it("real", () => {});',
    ].join("\n");
    expect(parseTests(source).map((entry) => entry.name)).toEqual(["real"]);
  });

  test("maps unified zero hunks to changed head lines including deletions", () => {
    const output = ["@@ -2,0 +3,2 @@", "@@ -8,2 +9,0 @@", "@@ -12 +13 @@"].join(
      "\n",
    );
    expect([...parseHunks(output)].sort((left, right) => left - right)).toEqual(
      [3, 4, 9, 13],
    );
  });
});

describe("base evaluation", () => {
  test("rejects a scoped test with no matching assertion on the base", () => {
    const scopedByFile = new Map([
      ["tests/probe.test.ts", [scopedEntry("missing title")]],
    ]);
    const report = {
      testResults: [
        {
          name: "/repo/base/tests/probe.test.ts",
          status: "passed",
          assertionResults: [
            { title: "other title", fullName: "other title", status: "passed" },
          ],
        },
      ],
    };
    const result = evaluate(report, "/repo/base", scopedByFile);
    expect(result.unmeasured).toEqual([
      { file: "tests/probe.test.ts", name: "missing title" },
    ]);
    expect(result.passedOnBase).toEqual([]);
    expect(result.matched).toBe(0);
    expect(result.ok).toBe(false);
  });

  test("rejects a template title whose expanded assertion does not match", () => {
    const source = "it(`value ${x}`, () => {});";
    const scoped = parseTests(source);
    expect(scoped.map((entry) => entry.name)).toEqual(["value ${x}"]);
    const scopedByFile = new Map([["tests/probe.test.ts", scoped]]);
    const report = {
      testResults: [
        {
          name: "/repo/base/tests/probe.test.ts",
          status: "passed",
          assertionResults: [
            { title: "value 1", fullName: "value 1", status: "failed" },
          ],
        },
      ],
    };
    const result = evaluate(report, "/repo/base", scopedByFile);
    expect(result.unmeasured).toEqual([
      { file: "tests/probe.test.ts", name: "value ${x}" },
    ]);
    expect(result.ok).toBe(false);
  });

  test("rejects a scoped test that passes on the base", () => {
    const scopedByFile = new Map([
      ["tests/probe.test.ts", [scopedEntry("passes on base")]],
    ]);
    const report = {
      testResults: [
        {
          name: "/repo/base/tests/probe.test.ts",
          status: "passed",
          assertionResults: [
            {
              title: "passes on base",
              fullName: "passes on base",
              status: "passed",
            },
          ],
        },
      ],
    };
    const result = evaluate(report, "/repo/base", scopedByFile);
    expect(result.passedOnBase).toEqual([
      { file: "tests/probe.test.ts", name: "passes on base" },
    ]);
    expect(result.unmeasured).toEqual([]);
    expect(result.ok).toBe(false);
  });

  test("counts every scoped test in a file that fails to load as failing on the base", () => {
    const scopedByFile = new Map([
      ["tests/probe.test.ts", [scopedEntry("first"), scopedEntry("second")]],
    ]);
    const report = {
      testResults: [
        {
          name: "/repo/base/tests/probe.test.ts",
          status: "failed",
          assertionResults: [],
        },
      ],
    };
    const result = evaluate(report, "/repo/base", scopedByFile);
    expect(result.loadFailures).toEqual([
      { file: "tests/probe.test.ts", count: 2 },
    ]);
    expect(result.loadFailedTests).toBe(2);
    expect(result.passedOnBase).toEqual([]);
    expect(result.unmeasured).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

describe("exemption", () => {
  test("exempts only when the label and a non-empty Sem vermelho line are present", () => {
    expect(exemption(["sem-vermelho"], "Sem vermelho: refactor only")).toEqual({
      status: "exempt",
    });
  });

  test("rejects the label without a Sem vermelho body line", () => {
    expect(exemption(["sem-vermelho"], "Body without the line")).toEqual({
      status: "fail",
      message:
        "Label sem-vermelho requires a PR body line: Sem vermelho: <reason>",
    });
    expect(exemption(["sem-vermelho"], "Sem vermelho:")).toEqual({
      status: "fail",
      message:
        "Label sem-vermelho requires a PR body line: Sem vermelho: <reason>",
    });
  });

  test("does not exempt without the label even with the body line", () => {
    expect(exemption([], "Sem vermelho: reason")).toEqual({ status: "none" });
  });
});

describe("production changes", () => {
  test("skips the proof when a PR has no changes in tools, rules or src", () => {
    const files = parseNameStatus(
      [
        "M\tdocs/notes.md",
        "M\t.github/workflows/prova-vermelho.yml",
        "A\ttests/probe.test.ts",
      ].join("\n"),
    );
    expect(productionFiles(files)).toEqual([]);
    expect(shouldRunProof(files)).toBe(false);
  });

  test("treats a rename from tools to docs as a production change", () => {
    const files = parseNameStatus("R100\ttools/old.mts\tdocs/new.md\n");
    expect(files).toEqual([
      { status: "R", path: "docs/new.md", oldPath: "tools/old.mts" },
    ]);
    const changed: ChangedFile[] = files;
    expect(productionFiles(changed)).toEqual(changed);
    expect(shouldRunProof(changed)).toBe(true);
  });
});
