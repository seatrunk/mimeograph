import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  legacy,
  swallowedCatch,
  withMimeographBinEnv,
  withRepo,
} from "./adoption-repo.ts";

type TestRepo = Parameters<Parameters<typeof withRepo>[1]>[0];

interface RunResult {
  status: number;
  text: string;
}

interface IsolatedResult extends RunResult {
  leftovers: string[];
}

function fixture(root: string): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [path, content] of Object.entries(legacy)) {
    base[path.replace(/^src\//, `${root}/`)] = content;
  }
  return {
    ...base,
    [`${root}/absolute.ts`]: 'import "/tmp/x.ts";\n',
    [`${root}/backslash.ts`]: 'import ".\\\\x.ts";\n',
    [`${root}/effects-outside.ts`]:
      "export function render(): void {\n  useEffect(() => {}, []);\n}\n",
    [`${root}/features/a/index.ts`]:
      'import { b } from "../b/inner.ts";\n\nexport const a = b;\n',
    [`${root}/hash.ts`]:
      'import { x } from "#unknown/x";\n\nexport const hash = x;\n',
    [`${root}/legacy/catch-direct.ts`]: [
      "export function probe(): string {",
      "  try {",
      '    return JSON.parse("bad");',
      "  } catch (e) {",
      "    return e.message;",
      "  }",
      "}",
      "",
    ].join("\n"),
    [`${root}/legacy/error-name.ts`]:
      "export function f(Error: unknown): unknown {\n  return Error;\n}\n",
    [`${root}/legacy/escape.ts`]: 'export const text = "\\x41";\n',
    [`${root}/legacy/import.ts`]:
      "export async function load(name: string): Promise<unknown> {\n  return await import(name);\n}\n",
    [`${root}/new-relative.ts`]:
      'import { s } from "../outside/clean.ts";\n\nexport const probe = s;\n',
    [`${root}/shared/effects/hook.ts`]:
      "export function useHook(): void {\n  useEffect(() => {}, []);\n}\n",
    [`${root}/shared/use-feature.ts`]:
      'import { y } from "#features/y";\n\nexport const shared = y;\n',
    [`${root}/url.ts`]: 'import "https://example.test/x.ts";\n',
  };
}

function expectedBaseline(
  root: string,
): Record<string, Record<string, number>> {
  return {
    [`${root}/absolute.ts`]: { "absolute-specifier": 1 },
    [`${root}/app/main.ts`]: { "feature-public-api-only": 1 },
    [`${root}/backslash.ts`]: { "backslash-in-specifier": 1 },
    [`${root}/effects-outside.ts`]: { "no-use-effect": 1 },
    [`${root}/features/a/index.ts`]: { "feature-no-parent-import": 1 },
    [`${root}/hash.ts`]: { "import-hash-specifier": 1 },
    [`${root}/legacy/a.ts`]: { "no-comments": 2, "no-swallowed-catch": 1 },
    [`${root}/legacy/b.ts`]: { "no-comments": 1 },
    [`${root}/legacy/catch-direct.ts`]: { "catch-direct-propagation": 1 },
    [`${root}/legacy/error-name.ts`]: { "no-shadow-native-error": 1 },
    [`${root}/legacy/escape.ts`]: { "string-no-hex-unicode-escape": 1 },
    [`${root}/legacy/import.ts`]: { "import-literal-specifier": 1 },
    [`${root}/legacy/node_modules/fake`]: { "symlink-in-src": 1 },
    [`${root}/link.ts`]: { "symlink-in-src": 1 },
    [`${root}/new-relative.ts`]: { "relative-outside-src": 1 },
    [`${root}/shared/node_modules`]: { "symlink-in-src": 1 },
    [`${root}/shared/use-feature.ts`]: { "shared-no-features": 1 },
    [`${root}/url.ts`]: { "url-specifier": 1 },
    "outside/comment.ts": { "no-comments": 1 },
  };
}

function addLinks(repo: TestRepo, root: string): void {
  repo.write({
    "outside/bad.ts": swallowedCatch,
    "outside/clean.ts": "export const outsideClean = 1;\n",
    "outside/comment.ts": "// repo wide\nexport const comment = 1;\n",
  });
  repo.link(`${root}/link.ts`, "../outside/clean.ts");
  repo.link(`${root}/shared/node_modules`, "../../outside");
  repo.link(`${root}/legacy/node_modules/fake`, "../../../outside");
  repo.git(
    "add",
    "-f",
    `${root}/shared/node_modules`,
    `${root}/legacy/node_modules/fake`,
  );
  repo.commit("fixture");
}

function tree(dir: string): string[] {
  const entries: string[] = [];
  const visit = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") {
        continue;
      }
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      entries.push(path);
      if (entry.isDirectory()) {
        visit(join(current, entry.name), path);
      }
    }
  };
  visit(dir, "");
  return entries.sort();
}

function runIsolated(repo: TestRepo, command: string): IsolatedResult {
  const temp = mkdtempSync(join(tmpdir(), "adoption-source-root-tmp-"));
  try {
    const result = repo.adoption(command, {
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
    });
    return { ...result, leftovers: readdirSync(temp) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function sortedLines(text: string): string[] {
  return text.split("\n").sort();
}

function normalizeLib(text: string): string {
  return text.replaceAll("lib/", "src/");
}

function problemOutput(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith("adoption: base "))
    .join("\n");
}

async function runScenario(root: string): Promise<{
  strict: RunResult;
  init: RunResult;
  baseline: Record<string, Record<string, number>>;
  adoption: RunResult;
}> {
  const files =
    root === "src"
      ? fixture(root)
      : {
          ...fixture(root),
          "mimeograph.json": JSON.stringify({
            version: 1,
            sourceRoot: "lib",
            packs: ["typescript"],
          }),
        };
  let outcome: {
    strict: RunResult;
    init: RunResult;
    baseline: Record<string, Record<string, number>>;
    adoption: RunResult;
  } | null = null;
  await withRepo(files, (repo) => {
    addLinks(repo, root);
    if (root === "lib") {
      repo.write({ "src/ignored.ts": swallowedCatch });
    }
    const hasRules = repo.exists("rules/core/no-use-effect.yml");
    const hasConfig = repo.exists("sgconfig.yml");
    const beforeTree = tree(repo.dir);
    const beforeRules = hasRules
      ? repo.read("rules/core/no-use-effect.yml")
      : "";
    const beforeConfig = hasConfig ? repo.read("sgconfig.yml") : "";
    const strict = runIsolated(repo, "scan");
    expect(strict.leftovers).toEqual([]);
    expect(tree(repo.dir)).toEqual(beforeTree);
    if (hasRules) {
      expect(repo.read("rules/core/no-use-effect.yml")).toBe(beforeRules);
    }
    if (hasConfig) {
      expect(repo.read("sgconfig.yml")).toBe(beforeConfig);
    }
    const init = runIsolated(repo, "init");
    expect(init.leftovers).toEqual([]);
    expect(init.status).toBe(0);
    const baseline = repo.baseline();
    repo.write({
      [`${root}/added.ts`]: "// added\nexport const added = 1;\n",
      [`${root}/added-boundary.ts`]:
        'import { s } from "../outside/clean.ts";\n\nexport const addedBoundary = s;\n',
    });
    const adoption = runIsolated(repo, "scan");
    expect(adoption.leftovers).toEqual([]);
    outcome = {
      strict: { status: strict.status, text: strict.text },
      init: { status: init.status, text: init.text },
      baseline,
      adoption: { status: adoption.status, text: adoption.text },
    };
  });
  if (outcome === null) {
    throw new Error("scenario did not run");
  }
  return outcome;
}

describe.concurrent("adoption source root", { timeout: 120_000 }, () => {
  test("sourceRoot lib matches src for every check and writes only in the temp repo or os.tmpdir()", async () => {
    const src = await runScenario("src");
    const lib = await runScenario("lib");
    expect(src.strict.status).toBe(1);
    expect(lib.strict.status).toBe(1);
    expect(lib.strict.text).toContain("resolves outside lib/.");
    expect(lib.strict.text).toContain("inside lib/.");
    expect(lib.strict.text).toContain("lib/shared/effects/**");
    expect(lib.strict.text).toContain("lib/shared cannot depend on features");
    expect(sortedLines(normalizeLib(lib.strict.text))).toEqual(
      sortedLines(src.strict.text),
    );
    expect(src.baseline).toEqual(expectedBaseline("src"));
    expect(lib.baseline).toEqual(expectedBaseline("lib"));
    expect(lib.init.text).toBe(src.init.text);
    expect(src.adoption.status).toBe(1);
    expect(lib.adoption.status).toBe(1);
    expect(lib.adoption.text).toContain("STRICT lib/added.ts: no-comments x1");
    expect(lib.adoption.text).toContain(
      "STRICT lib/added-boundary.ts: relative-outside-src x1",
    );
    expect(sortedLines(problemOutput(normalizeLib(lib.adoption.text)))).toEqual(
      sortedLines(problemOutput(src.adoption.text)),
    );
  });

  test("under MIMEOGRAPH_BIN the scenario runs the binary without repository tool files", async () => {
    const binDir = mkdtempSync(join(tmpdir(), "mimeograph-bin-"));
    try {
      const binary = join(binDir, "mimeograph");
      writeFileSync(
        binary,
        [
          "#!/bin/sh",
          "printf '%s\\n' \"$1\"",
          'if [ "$1" = init ]; then',
          "  mkdir -p adoption",
          "  printf '{\"version\":1,\"violations\":{}}' > adoption/baseline.json",
          "fi",
          "exit 0",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const result = await withMimeographBinEnv(binary, () => {
        return runScenario("src");
      });
      expect(result.strict).toEqual({ status: 0, text: "scan\n" });
      expect(result.init).toEqual({ status: 0, text: "init\n" });
      expect(result.baseline).toEqual({});
      expect(result.adoption).toEqual({ status: 0, text: "scan\n" });
    } finally {
      rmSync(binDir, { recursive: true, force: true });
    }
  });
});
