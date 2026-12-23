import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { extractReleaseNotes } from "../tools/release/notes.mts";

const root = fileURLToPath(new URL("../", import.meta.url));

interface DocFile {
  readonly path: string;
  readonly content: string;
}

interface RuleDocumentation {
  readonly ruleId: string;
  readonly ruleFile: string;
  readonly line: number;
}

const removedSymbols = [
  "CI_RUNS_ON",
  "tools/adoption/",
  "ast:test",
  "@ast-grep/cli",
  "sgconfig.yml",
] as const;

const activeDocs = [
  "README.md",
  "INSTALL.md",
  "AGENTS.md",
  "docs/adoption.md",
  "docs/limits.md",
] as const;

const governanceDocs = [
  "CONTRIBUTING.md",
  "SECURITY.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
] as const;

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

const allowedRulePrefixes = ["rules/", "cli/src/packs/"] as const;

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

function readSvgAssets(): DocFile[] {
  const dir = join(root, "docs/assets");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".svg"))
    .sort()
    .map((name) => readDoc(`docs/assets/${name}`));
}

function readRemovedSymbolDocs(): DocFile[] {
  return [...activeDocs.map(readDoc), ...readSvgAssets()];
}

function readRootScripts(): string[] {
  const path = join(root, "package.json");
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

function readCheckStages(): string[] {
  const path = join(root, "package.json");
  const manifest = readJsonObject(path);
  const scripts = manifest.scripts;
  if (
    typeof scripts !== "object" ||
    scripts === null ||
    Array.isArray(scripts)
  ) {
    throw new Error(`${path} has no scripts object`);
  }
  const check = (scripts as Record<string, unknown>).check;
  if (typeof check !== "string") {
    throw new Error(`${path} has no check script`);
  }
  return check.split("&&").map((segment) => {
    const trimmed = segment.trim();
    const match = /^pnpm\s+(\S+)$/.exec(trimmed);
    if (match?.[1] === undefined) {
      throw new Error(
        `${path} check segment "${trimmed}" is not a pnpm script`,
      );
    }
    return match[1];
  });
}

function readSvgStages(svg: string): string[] {
  return [...svg.matchAll(/>pnpm ([a-z:]+)<\/text>/g)].map(
    (match) => match[1] ?? "",
  );
}

function checkGateDiagram(
  svg: string,
  checkStages: readonly string[],
): string[] {
  const svgStages = readSvgStages(svg);
  if (
    svgStages.length !== checkStages.length ||
    svgStages.some((stage, index) => stage !== checkStages[index])
  ) {
    return [
      `docs/assets/gate-pipeline.svg lists stages [${svgStages.join(", ")}], which differ from package.json check stages [${checkStages.join(", ")}]`,
    ];
  }
  return [];
}

function readPackRuleIds(packId: string): string[] {
  const packDir = join(root, "cli/src/packs", packId);
  const modPath = join(packDir, "mod.rs");
  if (!existsSync(modPath)) {
    throw new Error(`${packId} pack has no mod.rs`);
  }
  const source = readFileSync(modPath, "utf8");
  const fnPattern =
    /fn rule_ids\(&self\) -> &'static \[&'static str\] \{[\s\S]*?&\[([\s\S]*?)\]\s*\}/;
  const fnMatch = fnPattern.exec(source);
  const constMatch = /const RULE_IDS:[^=]*=\s*&\[([\s\S]*?)\];/.exec(source);
  const body = fnMatch?.[1] ?? constMatch?.[1];
  if (body === undefined) {
    throw new Error(`${packId} pack does not declare rule ids`);
  }
  const ids = [...body.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
  if (ids.length === 0) {
    throw new Error(`${packId} pack declares no rule ids`);
  }
  const sources = readdirSync(packDir)
    .filter((name) => name.endsWith(".rs"))
    .map((name) => readFileSync(join(packDir, name), "utf8"));
  for (const ruleId of ids) {
    if (!sources.some((text) => text.includes(`"${ruleId}"`))) {
      throw new Error(
        `${packId} pack declares rule "${ruleId}" without an implementation in cli/src/packs/${packId}/`,
      );
    }
  }
  return ids;
}

function readPacks(): Record<string, readonly string[]> {
  const packsDir = join(root, "cli/src/packs");
  const packIds = readdirSync(packsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const packs: Record<string, readonly string[]> = {};
  for (const packId of packIds) {
    packs[packId] = readPackRuleIds(packId);
  }
  return packs;
}

function readYamlRuleIds(): string[] {
  const ids: string[] = [];
  for (const directory of ["core", "second-error", "python", "go", "rust"]) {
    const ruleDir = join(root, "rules", directory);
    for (const name of readdirSync(ruleDir)) {
      if (!name.endsWith(".yml")) {
        continue;
      }
      const text = readFileSync(join(ruleDir, name), "utf8");
      const match = /^id:\s*(\S+)\s*$/m.exec(text);
      if (match?.[1] === undefined) {
        throw new Error(`rules/${directory}/${name} has no id`);
      }
      ids.push(match[1]);
    }
  }
  return ids.sort();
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
    const cells = trimmed
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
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

function hasAllowedRulePrefix(ruleFile: string): boolean {
  return allowedRulePrefixes.some((prefix) => ruleFile.startsWith(prefix));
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
    if (!hasAllowedRulePrefix(entry.ruleFile)) {
      diagnostics.push(
        `${markdownPath}:${entry.line}: rule file "${entry.ruleFile}" for rule "${entry.ruleId}" must be under rules/ or cli/src/packs/`,
      );
    } else if (!exists(entry.ruleFile)) {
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

function checkPnpmScripts(
  file: DocFile,
  rootScripts: readonly string[],
): string[] {
  const diagnostics: string[] = [];
  const allowed = new Set(rootScripts);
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
  test("rule tables match the four packs and existing rule files", () => {
    const file = readDoc("docs/adoption.md");
    const packs = readPacks();
    expect(Object.keys(packs)).toEqual(["go", "python", "rust", "typescript"]);
    const yamlIds = readYamlRuleIds();
    const declared = new Set(Object.values(packs).flat());
    for (const ruleId of yamlIds) {
      expect(declared.has(ruleId), ruleId).toBe(true);
    }
    const diagnostics = checkRuleTables(
      file.path,
      file.content,
      packs,
      (path) => existsSync(join(root, path)),
    );
    expect(diagnostics).toEqual([]);
  });

  test("README, INSTALL and adoption scripts and links exist", () => {
    const scripts = readRootScripts();
    const exists = (path: string): boolean => existsSync(join(root, path));
    const docs = ["README.md", "INSTALL.md", "docs/adoption.md"].map(readDoc);
    const diagnostics = docs.flatMap((file) => [
      ...checkPnpmScripts(file, scripts),
      ...checkMarkdownLinks(file, exists),
    ]);
    expect(diagnostics).toEqual([]);
  });

  test("governance documents exist and README and governance links resolve", () => {
    for (const path of governanceDocs) {
      expect(existsSync(join(root, path)), path).toBe(true);
    }
    const exists = (path: string): boolean => existsSync(join(root, path));
    const docs = ["README.md", ...governanceDocs].map(readDoc);
    const diagnostics = docs.flatMap((file) =>
      checkMarkdownLinks(file, exists),
    );
    expect(diagnostics).toEqual([]);
  });

  test("CHANGELOG Unreleased lists visible changes and 0.2.0 notes exclude them", () => {
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    const unreleasedMatch =
      /^## \[Unreleased\][^\n]*\n([\s\S]*?)(?=^## \[)/m.exec(changelog);
    const unreleased = unreleasedMatch?.[1];
    if (unreleased === undefined) {
      throw new Error("CHANGELOG.md has no Unreleased section");
    }
    const unreleasedBullets = unreleased
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("- "));
    expect(unreleasedBullets.length).toBeGreaterThan(0);
    expect(unreleased).toContain("mimeograph update");
    expect(unreleased).toContain("gh attestation verify");
    const notes = extractReleaseNotes(changelog, "0.2.0");
    expect(notes.startsWith("Mimeograph 0.2.0")).toBe(true);
    expect(notes).not.toContain("Unreleased");
    for (const bullet of unreleasedBullets) {
      expect(notes).not.toContain(bullet.slice(2));
    }
  });

  test("active documentation and SVG assets do not mention removed symbols", () => {
    const docs = readRemovedSymbolDocs();
    const diagnostics = docs.flatMap((file) =>
      checkRemovedSymbols(file, removedSymbols),
    );
    expect(diagnostics).toEqual([]);
  });

  test("removed-symbol check includes the five real SVG assets and fails if they are omitted", () => {
    const expected = [
      "docs/assets/adoption-ratchet.svg",
      "docs/assets/gate-pipeline.svg",
      "docs/assets/logo-mark.svg",
      "docs/assets/logo-wordmark.svg",
      "docs/assets/orchestration-stack.svg",
    ];
    const files = readRemovedSymbolDocs();
    const svgPaths = (docs: readonly DocFile[]): string[] =>
      docs
        .map((file) => file.path)
        .filter((path) => path.startsWith("docs/assets/"))
        .sort();
    expect(svgPaths(files)).toEqual(expected);
    for (const path of expected) {
      const file = files.find((entry) => entry.path === path);
      expect(file?.content).toBe(readFileSync(join(root, path), "utf8"));
    }
    const withoutSvgs = files.filter(
      (file) => !file.path.startsWith("docs/assets/"),
    );
    expect(svgPaths(withoutSvgs)).not.toEqual(expected);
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
    const phantomTable = [
      table,
      "| `ghost-rule` | `rules/core/ghost.yml` |",
    ].join("\n");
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

  test("rule table verifier reports a duplicate documented rule id", () => {
    const table = [
      "| Rule id | Rule file |",
      "| --- | --- |",
      "| `known` | `rules/core/known.yml` |",
      "| `known` | `rules/core/known.yml` |",
    ].join("\n");
    const diagnostics = checkRuleTables(
      "docs/simulated.md",
      table,
      { demo: ["known"] },
      () => true,
    );
    expect(diagnostics).toEqual([
      'docs/simulated.md:4: duplicate documented rule id "known"',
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

  test("rule table verifier rejects a legacy or unknown rule file prefix", () => {
    const table = [
      "| Rule id | Rule file |",
      "| --- | --- |",
      "| `demo-rule` | `tools/adoption/packs/demo/boundary.mts` |",
      "| `native-rule` | `cli/src/packs/demo/mod.rs` |",
    ].join("\n");
    const diagnostics = checkRuleTables(
      "docs/simulated.md",
      table,
      { demo: ["demo-rule", "native-rule"] },
      () => true,
    );
    expect(diagnostics).toEqual([
      'docs/simulated.md:3: rule file "tools/adoption/packs/demo/boundary.mts" for rule "demo-rule" must be under rules/ or cli/src/packs/',
    ]);
  });

  test("verifiers report a missing script and a broken link", () => {
    const file: DocFile = {
      path: "docs/simulated.md",
      content: [
        "[existing](./exists.md)",
        "[broken](./missing.md#section)",
        "Run `pnpm check` and `pnpm ghost-script`.",
      ].join("\n"),
    };
    const scripts = ["check"];
    const exists = (path: string): boolean => path === "docs/exists.md";
    expect(checkPnpmScripts(file, scripts)).toEqual([
      'docs/simulated.md: pnpm script "ghost-script" does not exist in package.json',
    ]);
    expect(checkMarkdownLinks(file, exists)).toEqual([
      'docs/simulated.md: broken local link "./missing.md#section" resolves to "docs/missing.md"',
    ]);
  });

  test("removed-symbol verifier reports all removed tooling symbols", () => {
    const file: DocFile = {
      path: "docs/simulated.md",
      content:
        "The removed CI_RUNS_ON variable must not return.\nDo not mention tools/adoption/ in active docs.\nDo not run ast:test or @ast-grep/cli.\nRemove sgconfig.yml.\n",
    };
    expect(checkRemovedSymbols(file, removedSymbols)).toEqual([
      'docs/simulated.md:1: removed symbol "CI_RUNS_ON" must not appear',
      'docs/simulated.md:2: removed symbol "tools/adoption/" must not appear',
      'docs/simulated.md:3: removed symbol "ast:test" must not appear',
      'docs/simulated.md:3: removed symbol "@ast-grep/cli" must not appear',
      'docs/simulated.md:4: removed symbol "sgconfig.yml" must not appear',
    ]);
  });

  test("gate diagram lists the package.json check stages in order", () => {
    const file = readDoc("docs/assets/gate-pipeline.svg");
    const checkStages = readCheckStages();
    expect(checkStages).toEqual([
      "lint",
      "ast",
      "typecheck",
      "knip",
      "format:check",
      "test",
    ]);
    expect(checkGateDiagram(file.content, checkStages)).toEqual([]);
  });

  test("gate diagram verifier reports a swapped stage", () => {
    const svg = "<text>pnpm lint</text><text>pnpm ast:test</text>";
    expect(checkGateDiagram(svg, ["lint", "ast"])).toEqual([
      "docs/assets/gate-pipeline.svg lists stages [lint, ast:test], which differ from package.json check stages [lint, ast]",
    ]);
  });

  test("gate diagram verifier reports a missing stage", () => {
    const svg = "<text>pnpm lint</text>";
    expect(checkGateDiagram(svg, ["lint", "ast"])).toEqual([
      "docs/assets/gate-pipeline.svg lists stages [lint], which differ from package.json check stages [lint, ast]",
    ]);
  });

  test("gate diagram verifier reports an extra stage", () => {
    const svg = "<text>pnpm lint</text><text>pnpm ast</text>";
    expect(checkGateDiagram(svg, ["lint"])).toEqual([
      "docs/assets/gate-pipeline.svg lists stages [lint, ast], which differ from package.json check stages [lint]",
    ]);
  });

  test("gate diagram verifier reports stages out of order", () => {
    const svg = "<text>pnpm ast</text><text>pnpm lint</text>";
    expect(checkGateDiagram(svg, ["lint", "ast"])).toEqual([
      "docs/assets/gate-pipeline.svg lists stages [ast, lint], which differ from package.json check stages [lint, ast]",
    ]);
  });
});
