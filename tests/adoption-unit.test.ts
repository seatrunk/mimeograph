import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { scan } from "../tools/adoption/core/adoption.mts";
import {
  batch,
  fileArgs,
  isCommentMatch,
  isRecord,
  isViolation,
  normalizePath,
  parseStream,
  walkArgs,
} from "../tools/adoption/core/astgrep.mts";
import {
  growth,
  parseBaseline,
  serializeBaseline,
  shrink,
  type Counts,
} from "../tools/adoption/core/baseline.mts";
import { evaluate } from "../tools/adoption/core/evaluate.mts";
import { uniquePaths } from "../tools/adoption/core/git.mts";
import type {
  LanguagePack,
  PackContext,
} from "../tools/adoption/core/pack.mts";
import goPack from "../tools/adoption/packs/go/index.mts";
import pythonPack from "../tools/adoption/packs/python/index.mts";
import typescriptPack from "../tools/adoption/packs/typescript/index.mts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const typescriptAstgrep = new URL(
  "../tools/adoption/packs/typescript/astgrep.mts",
  import.meta.url,
).href;
const pythonAstgrep = new URL(
  "../tools/adoption/packs/python/astgrep.mts",
  import.meta.url,
).href;
const goAstgrep = new URL(
  "../tools/adoption/packs/go/astgrep.mts",
  import.meta.url,
).href;

function counts(spec: Record<string, Record<string, number>>): Counts {
  return new Map(
    Object.entries(spec).map(([file, rules]) => [
      file,
      new Map(Object.entries(rules)),
    ]),
  );
}

function flat(value: Counts): Record<string, Record<string, number>> {
  return Object.fromEntries(
    [...value].map(([file, rules]) => [file, Object.fromEntries(rules)]),
  );
}

function fakePack(
  id: string,
  ruleIds: string[],
  files: Record<string, Record<string, number>>,
): LanguagePack {
  return {
    id,
    extensions: [".ts"],
    scan: () => ({ counts: counts(files), diagnostics: [] }),
    suppressions: () => [],
    ruleIds: () => ruleIds,
  };
}

async function scanWithPacks(packs: LanguagePack[]): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "adoption-core-"));
  try {
    return await scan({
      cwd: dir,
      env: {},
      config: { sourceRoot: "src" },
      packs,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("pack contract", () => {
  test("rejects a rule id that is not in ruleIds()", async () => {
    await expect(
      scanWithPacks([
        fakePack("alpha", ["known"], { "src/a.ts": { unknown: 1 } }),
      ]),
    ).rejects.toThrow(
      'pack "alpha" returned rule id "unknown" not in ruleIds()',
    );
  });

  test("rejects a file whose extension is not in extensions", async () => {
    await expect(
      scanWithPacks([
        fakePack("alpha", ["known"], { "src/a.py": { known: 1 } }),
      ]),
    ).rejects.toThrow(
      'pack "alpha" returned file "src/a.py" with extension .py not in extensions',
    );
  });

  test("rejects a rule id declared by another active pack", async () => {
    await expect(
      scanWithPacks([
        fakePack("alpha", ["shared-rule"], {}),
        fakePack("beta", ["shared-rule"], {}),
      ]),
    ).rejects.toThrow(
      'pack "beta" declares rule id "shared-rule" already declared by pack "alpha"',
    );
  });
});

describe("baseline format", () => {
  test("serializes sorted and stable, and parses back to the same counts", () => {
    const original = counts({
      "src/b.ts": { "no-comments": 2 },
      "src/a.ts": { "no-swallowed-catch": 1, "no-comments": 3 },
    });
    const text = serializeBaseline(original);
    expect(text).toBe(
      `${JSON.stringify(
        {
          version: 1,
          violations: {
            "src/a.ts": { "no-comments": 3, "no-swallowed-catch": 1 },
            "src/b.ts": { "no-comments": 2 },
          },
        },
        null,
        2,
      )}\n`,
    );
    expect(flat(parseBaseline(text))).toEqual(flat(original));
    expect(serializeBaseline(parseBaseline(text))).toBe(text);
  });

  test("an empty baseline is valid", () => {
    const text = serializeBaseline(new Map());
    expect(text).toBe('{\n  "version": 1,\n  "violations": {}\n}\n');
    expect(parseBaseline(text).size).toBe(0);
  });

  test("keeps a file literally named __proto__ as data", () => {
    const text = serializeBaseline(
      new Map([["__proto__", new Map([["no-comments", 1]])]]),
    );
    expect(parseBaseline(text).get("__proto__")?.get("no-comments")).toBe(1);
  });

  const invalid: [string, string][] = [
    ["not JSON", "{"],
    ["an array", "[]"],
    ["a missing version", '{"violations":{}}'],
    ["another version", '{"version":2,"violations":{}}'],
    ["an extra key", '{"version":1,"violations":{},"base":"main"}'],
    ["violations not an object", '{"version":1,"violations":[]}'],
    ["a file with no rules", '{"version":1,"violations":{"a.ts":{}}}'],
    ["a zero count", '{"version":1,"violations":{"a.ts":{"r":0}}}'],
    ["a negative count", '{"version":1,"violations":{"a.ts":{"r":-1}}}'],
    ["a fractional count", '{"version":1,"violations":{"a.ts":{"r":1.5}}}'],
    ["a string count", '{"version":1,"violations":{"a.ts":{"r":"1"}}}'],
  ];

  test.each(invalid)("rejects %s", (_name, text) => {
    expect(() => parseBaseline(text)).toThrow("adoption/baseline.json");
  });
});

describe("shrink", () => {
  test("lowers counts and drops entries that reached zero", () => {
    const previous = counts({
      "a.ts": { "no-comments": 3, "no-swallowed-catch": 1 },
      "b.ts": { "no-comments": 2 },
    });
    const current = counts({
      "a.ts": { "no-comments": 1 },
    });
    expect(flat(shrink(previous, current))).toEqual({
      "a.ts": { "no-comments": 1 },
    });
  });

  test("never raises a count and never adds a file or a rule", () => {
    const previous = counts({ "a.ts": { "no-comments": 1 } });
    const current = counts({
      "a.ts": { "no-comments": 9, "no-swallowed-catch": 4 },
      "new.ts": { "no-comments": 1 },
    });
    expect(flat(shrink(previous, current))).toEqual({
      "a.ts": { "no-comments": 1 },
    });
  });

  test("is idempotent", () => {
    const previous = counts({ "a.ts": { "no-comments": 3 } });
    const current = counts({ "a.ts": { "no-comments": 2 } });
    const once = shrink(previous, current);
    expect(flat(shrink(once, current))).toEqual(flat(once));
  });
});

describe("growth against the base baseline", () => {
  const base = counts({ "a.ts": { "no-comments": 2 } });

  test("reports a raised count, a new rule and a new file", () => {
    const head = counts({
      "a.ts": { "no-comments": 3, "no-swallowed-catch": 1 },
      "z.ts": { "no-comments": 1 },
    });
    expect(growth(head, base)).toEqual([
      { file: "a.ts", rule: "no-comments", head: 3, base: 2 },
      { file: "a.ts", rule: "no-swallowed-catch", head: 1, base: 0 },
      { file: "z.ts", rule: "no-comments", head: 1, base: 0 },
    ]);
  });

  test("accepts equal, lower and removed entries", () => {
    expect(growth(base, base)).toEqual([]);
    expect(growth(counts({ "a.ts": { "no-comments": 1 } }), base)).toEqual([]);
    expect(growth(new Map(), base)).toEqual([]);
  });
});

describe("evaluate", () => {
  const baseline = counts({
    "old.ts": { "no-comments": 2 },
    "other.ts": { "no-swallowed-catch": 1 },
  });
  const noChanges = new Set<string>();

  test("passes when an untouched file matches the baseline exactly", () => {
    expect(evaluate(baseline, baseline, noChanges)).toEqual([]);
  });

  test("a changed file gets no baseline allowance", () => {
    const problems = evaluate(baseline, baseline, new Set(["old.ts"]));
    expect(problems).toEqual([
      { kind: "strict", file: "old.ts", rule: "no-comments", count: 2 },
    ]);
  });

  test("a new file with any violation is strict", () => {
    const current = counts({
      ...flat(baseline),
      "new.ts": { "no-comments": 1 },
    });
    expect(evaluate(current, baseline, new Set(["new.ts"]))).toEqual([
      { kind: "strict", file: "new.ts", rule: "no-comments", count: 1 },
    ]);
  });

  test("an untouched file with more violations than allowed is new", () => {
    const current = counts({
      ...flat(baseline),
      "old.ts": { "no-comments": 3 },
    });
    expect(evaluate(current, baseline, noChanges)).toEqual([
      {
        kind: "new",
        file: "old.ts",
        rule: "no-comments",
        count: 3,
        allowed: 2,
      },
    ]);
  });

  test("an untouched file with a violation missing from the baseline is new", () => {
    const current = counts({
      ...flat(baseline),
      "old.ts": { "no-comments": 2, "no-swallowed-catch": 1 },
    });
    expect(evaluate(current, baseline, noChanges)).toEqual([
      {
        kind: "new",
        file: "old.ts",
        rule: "no-swallowed-catch",
        count: 1,
        allowed: 0,
      },
    ]);
  });

  test("fewer violations than the baseline lists is stale until it shrinks", () => {
    const current = counts({ "other.ts": { "no-swallowed-catch": 1 } });
    expect(evaluate(current, baseline, noChanges)).toEqual([
      {
        kind: "stale",
        file: "old.ts",
        rule: "no-comments",
        count: 0,
        allowed: 2,
      },
    ]);
  });

  test("a changed file that is now clean leaves a stale baseline entry", () => {
    const current = counts({ "other.ts": { "no-swallowed-catch": 1 } });
    expect(evaluate(current, baseline, new Set(["old.ts"]))).toEqual([
      {
        kind: "stale",
        file: "old.ts",
        rule: "no-comments",
        count: 0,
        allowed: 2,
      },
    ]);
  });

  test("a changed file that is clean and not in the baseline is fine", () => {
    expect(evaluate(baseline, baseline, new Set(["clean.ts"]))).toEqual([]);
  });
});

describe("git path hygiene", () => {
  test("deduplicates paths preserving first occurrence order", () => {
    const duplicated = [
      "src/b.ts",
      "src/a.ts",
      "src/b.ts",
      "src/c.ts",
      "src/a.ts",
    ];
    expect(uniquePaths(duplicated)).toEqual([
      "src/b.ts",
      "src/a.ts",
      "src/c.ts",
    ]);
  });
});

describe("shared ast-grep helpers", () => {
  test("exposes walk flags, path normalization, batching and JSON guards", () => {
    expect(walkArgs).toContain("--no-ignore");
    expect(walkArgs).toContain("!**/node_modules/**");
    expect(walkArgs).toContain("!**/.git/**");
    expect(normalizePath("./src/a.ts")).toBe("src/a.ts");
    expect(normalizePath("src/a.ts")).toBe("src/a.ts");
    expect(fileArgs(["src/a.ts", "src/b.ts"])).toEqual([
      "./src/a.ts",
      "./src/b.ts",
    ]);
    const groups = batch(Array.from({ length: 205 }, (_, index) => index));
    expect(groups.map((group) => group.length)).toEqual([200, 5]);
    expect(isRecord({})).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    const entry = { file: "./src/a.ts", ruleId: "no-comments" };
    expect(isViolation(entry)).toBe(true);
    expect(isViolation({ file: "src/a.ts" })).toBe(false);
    expect(isCommentMatch({ file: "src/a.ts", text: "x" })).toBe(true);
    expect(isCommentMatch({ file: "src/a.ts" })).toBe(false);
    const errorLine = JSON.stringify({
      file: "./src/co:lon.ts",
      ruleId: "no-comments",
      severity: "error",
    });
    const warningLine = JSON.stringify({
      file: "./src/a.ts",
      ruleId: "no-comments",
      severity: "warning",
    });
    const parsed: Counts = new Map();
    parseStream(`${errorLine}\n${warningLine}`, parsed);
    expect(flat(parsed)).toEqual({ "src/co:lon.ts": { "no-comments": 1 } });
  });
});

describe("pack diagnostics with colon paths", () => {
  test("native diagnostics keep colon paths and source lines", () => {
    const root = mkdtempSync(join(tmpdir(), "adoption-colon-"));
    try {
      mkdirSync(join(root, "src"), { recursive: true });
      symlinkSync(join(projectRoot, "rules"), join(root, "rules"));
      symlinkSync(
        join(projectRoot, "sgconfig.yml"),
        join(root, "sgconfig.yml"),
      );
      writeFileSync(join(root, "go.mod"), "module app\n\ngo 1.27\n");
      writeFileSync(
        join(root, "src/co:lon.ts"),
        "export const a = 1;\n// nope\nexport const b = 2;\n",
      );
      writeFileSync(join(root, "src/co:lon.py"), "x = 1\n# nope\n");
      writeFileSync(join(root, "src/co:lon.go"), "package co\n\n// nope\n");
      const script = [
        `import { showDiagnostics as showTypeScript } from ${JSON.stringify(typescriptAstgrep)};`,
        `import { showDiagnostics as showPython } from ${JSON.stringify(pythonAstgrep)};`,
        `import { showDiagnostics as showGo } from ${JSON.stringify(goAstgrep)};`,
        'const ctx = { root: process.cwd(), sourceRoot: "src", files: [], paths: [], mode: "adoption" };',
        'showTypeScript(ctx, ["src/co:lon.ts"]);',
        'showPython(ctx, ["src/co:lon.py"]);',
        'showGo(ctx, ["src/co:lon.go"]);',
      ].join("\n");
      const result = spawnSync(
        "node",
        [
          "--disable-warning=ExperimentalWarning",
          "--input-type=module",
          "--eval",
          script,
        ],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            NO_COLOR: "1",
            PATH: `${join(projectRoot, "node_modules/.bin")}:${process.env.PATH ?? ""}`,
          },
        },
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("src/co:lon.ts:2");
      expect(result.stdout).toContain("src/co:lon.py:2");
      expect(result.stdout).toContain("src/co:lon.go:3");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("showDiagnostics symlink filtering", () => {
  test("skips symlinked problem paths for typescript, python and go", () => {
    const root = mkdtempSync(join(tmpdir(), "adoption-diag-"));
    const originalPath = process.env.PATH;
    const originalLog = process.env.FAKE_AST_GREP_LOG;
    try {
      mkdirSync(join(root, "src"), { recursive: true });
      mkdirSync(join(root, "lib"), { recursive: true });
      mkdirSync(join(root, "bin"), { recursive: true });
      writeFileSync(join(root, "go.mod"), "module app\n\ngo 1.27\n");
      for (const file of [
        "src/real.ts",
        "src/real.py",
        "src/real.go",
        "lib/target.ts",
        "lib/target.py",
        "lib/target.go",
      ]) {
        writeFileSync(join(root, file), "");
      }
      symlinkSync("../lib/target.ts", join(root, "src/link.ts"));
      symlinkSync("../lib/target.py", join(root, "src/link.py"));
      symlinkSync("../lib/target.go", join(root, "src/link.go"));
      symlinkSync("../lib", join(root, "src/dirlink.ts"));
      const logPath = join(root, "ast-grep.log");
      const fake = join(root, "bin/ast-grep");
      writeFileSync(
        fake,
        '#!/bin/sh\nprintf "%s\\n" "$@" >> "$FAKE_AST_GREP_LOG"\n',
      );
      chmodSync(fake, 0o755);
      process.env.PATH = `${join(root, "bin")}:${originalPath ?? ""}`;
      process.env.FAKE_AST_GREP_LOG = logPath;
      const ctx: PackContext = {
        root,
        sourceRoot: "src",
        files: [],
        paths: [],
        mode: "adoption",
      };
      const scriptFiles = ["src/real.ts", "src/link.ts", "src/dirlink.ts"];
      typescriptPack.showDiagnostics?.(ctx, scriptFiles);
      pythonPack.showDiagnostics?.(ctx, ["src/real.py", "src/link.py"]);
      goPack.showDiagnostics?.(ctx, ["src/real.go", "src/link.go"]);
      const before = readFileSync(logPath, "utf8");
      expect(before).toContain("./src/real.ts");
      expect(before).toContain("./src/real.py");
      expect(before).toContain("./src/real.go");
      expect(before).not.toContain("link.ts");
      expect(before).not.toContain("dirlink");
      expect(before).not.toContain("link.py");
      expect(before).not.toContain("link.go");
      typescriptPack.showDiagnostics?.(ctx, ["src/link.ts"]);
      expect(readFileSync(logPath, "utf8")).toBe(before);
    } finally {
      if (originalPath === undefined) {
        delete process.env.PATH;
      } else {
        process.env.PATH = originalPath;
      }
      if (originalLog === undefined) {
        delete process.env.FAKE_AST_GREP_LOG;
      } else {
        process.env.FAKE_AST_GREP_LOG = originalLog;
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
});
