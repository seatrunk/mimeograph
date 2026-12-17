import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { add, type Counts } from "../../core/baseline.mts";
import type { PackContext } from "../../core/pack.mts";

interface BoundaryResult {
  counts: Counts;
  diagnostics: string[];
  links: string[];
}

interface Entries {
  scriptFiles: string[];
  links: string[];
}

interface SpecifierMatch {
  file: string;
  text: string;
  line: number;
}

interface SpecifierEntry {
  file: string;
  text: string;
  range: { start: { line: number } };
}

const ruleText = `id: collect-specifiers
language: Tsx
severity: error
rule:
  all:
    - any:
        - kind: string
        - kind: template_string
    - any:
        - inside:
            kind: import_statement
            field: source
        - inside:
            kind: export_statement
            field: source
        - inside:
            kind: import_require_clause
            field: source
        - all:
            - nthChild: 1
            - inside:
                kind: arguments
                inside:
                  kind: call_expression
                  has:
                    field: function
                    any:
                      - kind: import
                      - kind: identifier
                        regex: "^require$"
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

function isScriptPath(path: string): boolean {
  return /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(path);
}

function normalizePath(path: string): string {
  return path.replace(/^\.\//, "");
}

function isSpecifierMatch(value: unknown): value is SpecifierEntry {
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
  if ((first === '"' || first === "'" || first === "`") && last === first) {
    return text.slice(1, -1);
  }
  return text;
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  );
}

function isUrlSpecifier(specifier: string): boolean {
  const match = /^([^/:]+):/.exec(specifier);
  return match !== null && match[1] !== "node";
}

function resolvesOutsideSrc(
  cwd: string,
  sourceRoot: string,
  file: string,
  specifier: string,
): boolean {
  const resolved = posix.normalize(posix.join(posix.dirname(file), specifier));
  if (resolved !== sourceRoot && !resolved.startsWith(`${sourceRoot}/`)) {
    return true;
  }
  let urlPath: string;
  try {
    urlPath = fileURLToPath(new URL(specifier, pathToFileURL(join(cwd, file))));
  } catch {
    return true;
  }
  const relativePath = relative(cwd, urlPath).replaceAll("\\", "/");
  return (
    relativePath !== sourceRoot && !relativePath.startsWith(`${sourceRoot}/`)
  );
}

function walkSrc(cwd: string, sourceRoot: string): Entries {
  const scriptFiles: string[] = [];
  const links: string[] = [];
  const root = join(cwd, sourceRoot);
  const rootInfo = lstatSync(root, { throwIfNoEntry: false });
  if (rootInfo === undefined) {
    return { scriptFiles, links };
  }
  if (rootInfo.isSymbolicLink()) {
    links.push(sourceRoot);
    return { scriptFiles, links };
  }
  if (!rootInfo.isDirectory()) {
    return { scriptFiles, links };
  }
  const visit = (dir: string, linksOnly: boolean): void => {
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
        if (entry.name === "node_modules") {
          visit(relativePath, true);
          continue;
        }
        visit(relativePath, linksOnly);
      } else if (!linksOnly && info.isFile() && isScriptPath(relativePath)) {
        scriptFiles.push(relativePath);
      }
    }
  };
  visit(sourceRoot, false);
  return { scriptFiles: scriptFiles.sort(), links: links.sort() };
}

function adoptionEntries(
  cwd: string,
  sourceRoot: string,
  paths: string[],
): Entries {
  const scriptFiles: string[] = [];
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
    if (info.isFile() && isScriptPath(path)) {
      scriptFiles.push(path);
    }
  }
  return { scriptFiles: scriptFiles.sort(), links: links.sort() };
}

function scanSpecifierBatch(cwd: string, files: string[]): SpecifierMatch[] {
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
  const matches: SpecifierMatch[] = [];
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
    if (!isSpecifierMatch(entry)) {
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
      `ast-grep reported errors but no specifiers: ${result.stderr.trim()}`,
    );
  }
  return matches;
}

function specifierMatches(cwd: string, files: string[]): SpecifierMatch[] {
  const matches: SpecifierMatch[] = [];
  for (let index = 0; index < files.length; index += batchSize) {
    const group = files.slice(index, index + batchSize);
    matches.push(...scanSpecifierBatch(cwd, group));
  }
  return matches;
}

export function scanBoundary(ctx: PackContext): BoundaryResult {
  const entries =
    ctx.mode === "strict" || ctx.paths === null
      ? walkSrc(ctx.root, ctx.sourceRoot)
      : adoptionEntries(ctx.root, ctx.sourceRoot, ctx.paths);
  const counts: Counts = new Map();
  const diagnostics: string[] = [];
  const sourcePath = `${ctx.sourceRoot}/`;
  for (const file of entries.links) {
    add(counts, file, "symlink-in-src");
    diagnostics.push(
      `${file}: symlink-in-src: symbolic links are not allowed inside ${sourcePath}. Move the real file into ${sourcePath} and import it with a normal path.`,
    );
  }
  for (const match of specifierMatches(ctx.root, entries.scriptFiles)) {
    const specifier = unquote(match.text);
    if (specifier.includes("\\")) {
      add(counts, match.file, "backslash-in-specifier");
      diagnostics.push(
        `${match.file}:${match.line + 1}: backslash-in-specifier: backslashes are not allowed in specifiers. Write the specifier without escapes or use #features/<name> or #shared/<file> for aliases.`,
      );
      continue;
    }
    if (specifier.startsWith("/")) {
      add(counts, match.file, "absolute-specifier");
      diagnostics.push(
        `${match.file}:${match.line + 1}: absolute-specifier: absolute specifier "${specifier}" is not allowed. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside ${sourcePath}.`,
      );
      continue;
    }
    if (isUrlSpecifier(specifier)) {
      add(counts, match.file, "url-specifier");
      diagnostics.push(
        `${match.file}:${match.line + 1}: url-specifier: URL specifier "${specifier}" is not allowed; only node: built-ins may use a scheme. Use a bare package name, #features/<name> or #shared/<file>.`,
      );
      continue;
    }
    if (!isRelativeSpecifier(specifier)) {
      continue;
    }
    if (!resolvesOutsideSrc(ctx.root, ctx.sourceRoot, match.file, specifier)) {
      continue;
    }
    add(counts, match.file, "relative-outside-src");
    diagnostics.push(
      `${match.file}:${match.line + 1}: relative-outside-src: relative specifier "${specifier}" resolves outside ${sourcePath}. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside ${sourcePath}.`,
    );
  }
  diagnostics.sort();
  return { counts, diagnostics, links: entries.links };
}
