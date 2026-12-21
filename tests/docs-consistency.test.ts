import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import goPack from "../tools/adoption/packs/go/index.mts";
import pythonPack from "../tools/adoption/packs/python/index.mts";
import rustPack from "../tools/adoption/packs/rust/index.mts";
import typescriptPack from "../tools/adoption/packs/typescript/index.mts";

const root = fileURLToPath(new URL("../", import.meta.url));

interface DocFile {
  readonly path: string;
  readonly content: string;
}

interface PackageScripts {
  readonly root: readonly string[];
  readonly templates: Readonly<Record<string, readonly string[]>>;
}

interface RuleDocumentation {
  readonly ruleId: string;
  readonly ruleFile: string;
  readonly line: number;
}

const removedSymbols = ["CI_RUNS_ON"] as const;

const pnpmNonScriptTokens = new Set([
  "add",
  "allows",
  "and",
  "dlx",
  "exec",
  "init",
  "install",
  "installs",
  "link",
  "pack",
  "publish",
  "refuses",
  "remove",
  "run",
  "store",
  "unlink",
  "update",
  "version",
]);

const pnpmPattern = /\bpnpm\s+([A-Za-z][A-Za-z0-9_-]*(?::[A-Za-z0-9_-]+)*)/g;

const markdownLinkPattern = /\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;

function readDoc(path: string): DocFile {
  return { path, content: readFileSync(join(root, path), "utf8") };
}

function readJsonObject(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

function readScripts(path: string): string[] {
  const manifest = readJsonObject(path);
  const scripts = manifest.scripts;
  if (
    typeof scripts !== "object" ||
    scripts === null ||
    Array.isArray(scripts)
  ) {
    throw new Error(`${path} has no scripts object`);
  }
  return Object.keys(scripts);
}

function readPackageScripts(rootPath: string): PackageScripts {
  const templatesDir = join(rootPath, "templates");
  const templates: Record<string, readonly string[]> = {};
  for (const entry of readdirSync(templatesDir, { withFileTypes: true })) {
    const manifestPath = join(templatesDir, entry.name, "package.json");
    if (entry.isDirectory() && existsSync(manifestPath)) {
      templates[entry.name] = readScripts(manifestPath);
    }
  }
  return {
    root: readScripts(join(rootPath, "package.json")),
    templates,
  };
}

function stripBackticks(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("`") && trimmed.endsWith("`")) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseRuleTables(markdown: string): RuleDocumentation[] {
  const entries: RuleDocumentation[] = [];
  let inRuleTable = false;
  const lines = markdown.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? "").trim();
    if (!trimmed.startsWith("|")) {
      inRuleTable = false;
      continue;
    }
    const cells = trimmed.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 2) {
      inRuleTable = false;
      continue;
    }
    if (
      stripBackticks(cells[0] ?? "").toLowerCase() === "rule id" &&
      stripBackticks(cells[1] ?? "").toLowerCase() === "rule file"
    ) {
      inRuleTable = true;
      continue;
    }
    if (!inRuleTable) {
      continue;
    }
    if (/^:?-+:?$/.test((cells[0] ?? "").replaceAll(" ", ""))) {
      continue;
    }
    const ruleId = stripBackticks(cells[0] ?? "");
    const ruleFile = stripBackticks(cells[1] ?? "");
    if (ruleId !== "" && ruleFile !== "") {
      entries.push({ ruleId, ruleFile, line: index + 1 });
    }
  }
  return entries;
}

function checkRuleTables(
  markdownPath: string,
  markdown: string,
  packs: Readonly<Record<string, readonly string[]>>,
  exists: (path: string) => boolean,
): string[] {
  const diagnostics: string[] = [];
  const documented = new Set<string>();
  for (const entry of parseRuleTables(markdown)) {
    if (documented.has(entry.ruleId)) {
      diagnostics.push(
        `${markdownPath}:${entry.line}: duplicate documented rule id "${entry.ruleId}"`,
      );
    }
    documented.add(entry.ruleId);
    if (
      (entry.ruleFile.startsWith("rules/") ||
        entry.ruleFile.startsWith("tools/adoption/packs/")) &&
      !exists(entry.ruleFile)
    ) {
      diagnostics.push(
        `${markdownPath}:${entry.line}: rule file "${entry.ruleFile}" for rule "${entry.ruleId}" does not exist`,
      );
    }
  }
  const expected = new Map<string, string>();
  for (const [packId, ruleIds] of Object.entries(packs)) {
    for (const ruleId of ruleIds) {
      expected.set(ruleId, packId);
    }
  }
  for (const [ruleId, packId] of expected) {
    if (!documented.has(ruleId)) {
      diagnostics.push(
        `${markdownPath}: missing documented rule id "${ruleId}" declared by pack "${packId}"`,
      );
    }
  }
  for (const ruleId of documented) {
    if (!expected.has(ruleId)) {
      diagnostics.push(
        `${markdownPath}: documented rule id "${ruleId}" is not declared by any pack`,
      );
    }
  }
  return diagnostics;
}

function checkPnpmScripts(file: DocFile, scripts: PackageScripts): string[] {
  const diagnostics: string[] = [];
  const allowed = new Set(scripts.root);
  const templateEntries = Object.entries(scripts.templates);
  for (const [template, templateScripts] of templateEntries) {
    if (file.content.includes(`templates/${template}`)) {
      for (const script of templateScripts) {
        allowed.add(script);
      }
    }
  }
  const seen = new Set<string>();
  for (const match of file.content.matchAll(pnpmPattern)) {
    const name = match[1];
    if (name === undefined || pnpmNonScriptTokens.has(name) || seen.has(name)) {
      continue;
    }
    seen.add(name);
    if (!allowed.has(name)) {
      diagnostics.push(
        `${file.path}: pnpm script "${name}" does not exist in package.json`,
      );
    }
  }
  return diagnostics;
}

function checkMarkdownLinks(
  file: DocFile,
  exists: (path: string) => boolean,
): string[] {
  const diagnostics: string[] = [];
  for (const match of file.content.matchAll(markdownLinkPattern)) {
    const raw = match[1];
    if (
      raw === undefined ||
      raw.startsWith("http://") ||
      raw.startsWith("https://") ||
      raw.startsWith("#") ||
      raw.startsWith("mailto:")
    ) {
      continue;
    }
    const fragmentless = raw.split("#")[0] ?? "";
    if (fragmentless === "") {
      continue;
    }
    const resolved = posix.normalize(
      posix.join(posix.dirname(file.path), fragmentless),
    );
    if (!exists(resolved)) {
      diagnostics.push(
        `${file.path}: broken local link "${raw}" resolves to "${resolved}"`,
      );
    }
  }
  return diagnostics;
}

function checkRemovedSymbols(
  file: DocFile,
  symbols: readonly string[],
): string[] {
  const diagnostics: string[] = [];
  for (const symbol of symbols) {
    let from = 0;
    while (from <= file.content.length) {
      const index = file.content.indexOf(symbol, from);
      if (index === -1) {
        break;
      }
      const line = file.content.slice(0, index).split("\n").length;
      diagnostics.push(
        `${file.path}:${line}: removed symbol "${symbol}" must not appear`,
      );
      from = index + symbol.length;
    }
  }
  return diagnostics;
}

describe("documentation consistency", () => {
  test("docs/adoption.md rule tables match the four packs and existing rule files", () => {
    const file = readDoc("docs/adoption.md");
    const packs: Record<string, readonly string[]> = {
      typescript: typescriptPack.ruleIds(),
      python: pythonPack.ruleIds(),
      go: goPack.ruleIds(),
      rust: rustPack.ruleIds(),
    };
    const diagnostics = checkRuleTables(
      file.path,
      file.content,
      packs,
      (path) => existsSync(join(root, path)),
    );
    expect(diagnostics).toEqual([]);
  });

  test("README.md, INSTALL.md and docs/adoption.md scripts and links exist", () => {
    const scripts = readPackageScripts(root);
    const exists = (path: string): boolean => existsSync(join(root, path));
    const docs = ["README.md", "INSTALL.md", "docs/adoption.md"].map(readDoc);
    const diagnostics = docs.flatMap((file) => [
      ...checkPnpmScripts(file, scripts),
      ...checkMarkdownLinks(file, exists),
    ]);
    expect(diagnostics).toEqual([]);
  });

  test("documentation does not mention removed symbols", () => {
    const docs = [
      "README.md",
      "INSTALL.md",
      "docs/adoption.md",
      "docs/limits.md",
    ].map(readDoc);
    const diagnostics = docs.flatMap((file) =>
      checkRemovedSymbols(file, removedSymbols),
    );
    expect(diagnostics).toEqual([]);
  });

  test("rule table verifier reports missing and phantom rule ids", () => {
    const table = [
      "| Rule id | Rule file |",
      "| --- | --- |",
      "| `known` | `rules/core/known.yml` |",
    ].join("\n");
    const missing = checkRuleTables(
      "docs/simulated.md",
      table,
      { demo: ["known", "real-but-undocumented"] },
      () => true,
    );
    expect(missing).toEqual([
      'docs/simulated.md: missing documented rule id "real-but-undocumented" declared by pack "demo"',
    ]);
    const phantomTable = `${table}\n| \`ghost-rule\` | \`rules/core/ghost.yml\` |`;
    const phantom = checkRuleTables(
      "docs/simulated.md",
      phantomTable,
      { demo: ["known"] },
      () => true,
    );
    expect(phantom).toEqual([
      'docs/simulated.md: documented rule id "ghost-rule" is not declared by any pack',
    ]);
  });

  test("rule table verifier reports a missing rule file", () => {
    const table = [
      "| Rule id | Rule file |",
      "| --- | --- |",
      "| `demo-rule` | `rules/demo/missing.yml` |",
    ].join("\n");
    const diagnostics = checkRuleTables(
      "docs/simulated.md",
      table,
      { demo: ["demo-rule"] },
      () => false,
    );
    expect(diagnostics).toEqual([
      'docs/simulated.md:3: rule file "rules/demo/missing.yml" for rule "demo-rule" does not exist',
    ]);
  });

  test("script and link verifiers report a missing script and a broken link", () => {
    const file: DocFile = {
      path: "docs/simulated.md",
      content: [
        "[existing](./exists.md)",
        "[broken](./missing.md#section)",
        "Run `pnpm check` and `pnpm ghost-script`.",
      ].join("\n"),
    };
    const scripts: PackageScripts = {
      root: ["check"],
      templates: { python: ["only-in-python"] },
    };
    const exists = (path: string): boolean => path === "docs/exists.md";
    expect(checkPnpmScripts(file, scripts)).toEqual([
      'docs/simulated.md: pnpm script "ghost-script" does not exist in package.json',
    ]);
    expect(checkMarkdownLinks(file, exists)).toEqual([
      'docs/simulated.md: broken local link "./missing.md#section" resolves to "docs/missing.md"',
    ]);
  });

  test("removed-symbol verifier reports CI_RUNS_ON", () => {
    const file: DocFile = {
      path: "docs/simulated.md",
      content: "The removed CI_RUNS_ON variable must not return.\n",
    };
    expect(checkRemovedSymbols(file, removedSymbols)).toEqual([
      'docs/simulated.md:1: removed symbol "CI_RUNS_ON" must not appear',
    ]);
  });
});
