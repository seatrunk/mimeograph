import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { add, type Counts } from "../../core/baseline.mts";
import type { PackContext } from "../../core/pack.mts";
import { readModule } from "./module.mts";

interface BoundaryResult {
  counts: Counts;
  diagnostics: string[];
  links: string[];
}

interface Entries {
  goFiles: string[];
  links: string[];
}

interface ImportMatch {
  file: string;
  text: string;
  line: number;
}

interface ImportEntry {
  file: string;
  text: string;
  range: { start: { line: number } };
}

const ruleText = `id: collect-go-imports
language: Go
severity: error
rule:
  all:
    - inside:
        kind: import_spec
        field: path
        stopBy: neighbor
    - any:
        - kind: interpreted_string_literal
        - kind: raw_string_literal
`;

const walkArgs = [
  "--no-ignore",
  "hidden",
  "--no-ignore",
  "dot",
  "--no-ignore",
  "vcs",
  "--no-ignore",
  "exclude",
  "--no-ignore",
  "global",
  "--no-ignore",
  "parent",
  "--globs",
  "!node_modules",
  "--globs",
  "!node_modules/**",
  "--globs",
  "!**/node_modules",
  "--globs",
  "!**/node_modules/**",
  "--globs",
  "!.git",
  "--globs",
  "!.git/**",
  "--globs",
  "!**/.git",
  "--globs",
  "!**/.git/**",
];

const batchSize = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGoPath(path: string): boolean {
  return path.endsWith(".go");
}

function normalizePath(path: string): string {
  return path.replace(/^\.\//, "");
}

function isImportEntry(value: unknown): value is ImportEntry {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value.file !== "string" || typeof value.text !== "string") {
    return false;
  }
  const range = value.range;
  if (!isRecord(range)) {
    return false;
  }
  const start = range.start;
  return isRecord(start) && typeof start.line === "number";
}

function unquote(text: string): string {
  if (text.length < 2) {
    return "";
  }
  const first = text.slice(0, 1);
  const last = text.slice(-1);
  if ((first === '"' || first === "`") && last === first) {
    return text.slice(1, -1);
  }
  return text;
}

function isRelativeImport(path: string): boolean {
  return (
    path === "." ||
    path === ".." ||
    path.startsWith("./") ||
    path.startsWith("../")
  );
}

function walkSrc(cwd: string, sourceRoot: string): Entries {
  const goFiles: string[] = [];
  const links: string[] = [];
  const root = join(cwd, sourceRoot);
  const rootInfo = lstatSync(root, { throwIfNoEntry: false });
  if (rootInfo === undefined) {
    return { goFiles, links };
  }
  if (rootInfo.isSymbolicLink()) {
    links.push(sourceRoot);
    return { goFiles, links };
  }
  if (!rootInfo.isDirectory()) {
    return { goFiles, links };
  }
  const visit = (dir: string): void => {
    for (const entry of readdirSync(join(cwd, dir), { withFileTypes: true })) {
      const relativePath = `${dir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        links.push(relativePath);
        continue;
      }
      const info = lstatSync(join(cwd, relativePath), {
        throwIfNoEntry: false,
      });
      if (info === undefined) {
        continue;
      }
      if (info.isDirectory()) {
        if (entry.name === ".git") {
          continue;
        }
        visit(relativePath);
      } else if (info.isFile() && isGoPath(relativePath)) {
        goFiles.push(relativePath);
      }
    }
  };
  visit(sourceRoot);
  return { goFiles: goFiles.sort(), links: links.sort() };
}

function adoptionEntries(
  cwd: string,
  sourceRoot: string,
  paths: string[],
): Entries {
  const goFiles: string[] = [];
  const links: string[] = [];
  const prefix = `${sourceRoot}/`;
  for (const path of paths) {
    if (path !== sourceRoot && !path.startsWith(prefix)) {
      continue;
    }
    const info = lstatSync(join(cwd, path), { throwIfNoEntry: false });
    if (info === undefined) {
      continue;
    }
    if (info.isSymbolicLink()) {
      links.push(path);
      continue;
    }
    if (info.isFile() && isGoPath(path)) {
      goFiles.push(path);
    }
  }
  return { goFiles: goFiles.sort(), links: links.sort() };
}

function scanImportBatch(cwd: string, files: string[]): ImportMatch[] {
  const result = spawnSync(
    "ast-grep",
    [
      "scan",
      "--inline-rules",
      ruleText,
      "--json=stream",
      ...walkArgs,
      ...files.map((file) => `./${file}`),
    ],
    {
      cwd,
      encoding: "utf8",
      maxBuffer: 1024 * 1024 * 1024,
    },
  );
  if (result.error) {
    throw new Error("could not run ast-grep", { cause: result.error });
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`ast-grep scan failed: ${result.stderr.trim()}`);
  }
  const matches: ImportMatch[] = [];
  for (const line of result.stdout.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch (error) {
      throw new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`, {
        cause: error,
      });
    }
    if (!isImportEntry(entry)) {
      throw new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`);
    }
    matches.push({
      file: normalizePath(entry.file),
      text: entry.text,
      line: entry.range.start.line,
    });
  }
  if (result.status === 1 && matches.length === 0) {
    throw new Error(
      `ast-grep reported errors but no imports: ${result.stderr.trim()}`,
    );
  }
  return matches;
}

function importMatches(cwd: string, files: string[]): ImportMatch[] {
  const matches: ImportMatch[] = [];
  for (let index = 0; index < files.length; index += batchSize) {
    const group = files.slice(index, index + batchSize);
    matches.push(...scanImportBatch(cwd, group));
  }
  return matches;
}

export function scanBoundary(ctx: PackContext): BoundaryResult {
  const modulePath = readModule(ctx.root);
  const entries =
    ctx.mode === "strict" || ctx.paths === null
      ? walkSrc(ctx.root, ctx.sourceRoot)
      : adoptionEntries(ctx.root, ctx.sourceRoot, ctx.paths);
  const counts: Counts = new Map();
  const diagnostics: string[] = [];
  const sourcePath = `${ctx.sourceRoot}/`;
  for (const file of entries.links) {
    add(counts, file, "go-symlink-in-src");
    diagnostics.push(
      `${file}: go-symlink-in-src: symbolic links are not allowed inside ${sourcePath}. Move the real file into ${sourcePath} and import it with a normal path.`,
    );
  }
  const featureBase = `${modulePath}/${ctx.sourceRoot}/features`;
  const featurePrefix = `${featureBase}/`;
  const sharedPrefix = `${ctx.sourceRoot}/shared/`;
  if (entries.goFiles.length > 0) {
    for (const match of importMatches(ctx.root, entries.goFiles)) {
      const specifier = unquote(match.text);
      if (isRelativeImport(specifier)) {
        continue;
      }
      if (match.file.startsWith(sharedPrefix)) {
        if (specifier === featureBase || specifier.startsWith(featurePrefix)) {
          add(counts, match.file, "go-feature-boundaries");
          diagnostics.push(
            `${match.file}:${match.line + 1}: go-feature-boundaries: files in shared/ cannot import features or anything below them. Keep shared/ independent of features and move the import to the composition root or to a feature module.`,
          );
        }
        continue;
      }
      if (!specifier.startsWith(featurePrefix)) {
        continue;
      }
      const remainder = specifier.slice(featurePrefix.length);
      const segments = remainder.split("/");
      const name = segments[0] ?? "";
      if (name === "" || segments.length < 2) {
        continue;
      }
      if (match.file.startsWith(`${sourcePath}features/${name}/`)) {
        continue;
      }
      add(counts, match.file, "go-feature-boundaries");
      diagnostics.push(
        `${match.file}:${match.line + 1}: go-feature-boundaries: feature "${name}" has subpackages that must stay inside it. Import another feature only through its root package ${featureBase}/<name> and keep subpackage imports inside the feature itself.`,
      );
    }
  }
  diagnostics.sort();
  return { counts, diagnostics, links: entries.links };
}
