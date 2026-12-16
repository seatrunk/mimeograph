import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { add, type Counts } from "./baseline.mts";
import { listPaths } from "./git.mts";

interface BoundaryResult {
  counts: Counts;
  diagnostics: string[];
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

function resolvesOutsideSrc(file: string, specifier: string): boolean {
  const resolved = posix.normalize(posix.join(posix.dirname(file), specifier));
  return resolved !== "src" && !resolved.startsWith("src/");
}

function walkSrc(cwd: string): Entries {
  const scriptFiles: string[] = [];
  const links: string[] = [];
  const root = join(cwd, "src");
  const rootInfo = lstatSync(root, { throwIfNoEntry: false });
  if (rootInfo === undefined) {
    return { scriptFiles, links };
  }
  if (rootInfo.isSymbolicLink()) {
    links.push("src");
    return { scriptFiles, links };
  }
  if (!rootInfo.isDirectory()) {
    return { scriptFiles, links };
  }
  const visit = (dir: string): void => {
    for (const entry of readdirSync(join(cwd, dir), { withFileTypes: true })) {
      const relative = `${dir}/${entry.name}`;
      const info = lstatSync(join(cwd, relative), { throwIfNoEntry: false });
      if (info === undefined) {
        continue;
      }
      if (info.isSymbolicLink()) {
        links.push(relative);
        continue;
      }
      if (info.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") {
          continue;
        }
        visit(relative);
      } else if (info.isFile() && isScriptPath(relative)) {
        scriptFiles.push(relative);
      }
    }
  };
  visit("src");
  return { scriptFiles: scriptFiles.sort(), links: links.sort() };
}

function adoptionEntries(cwd: string): Entries {
  const paths = listPaths(cwd);
  if (paths === null) {
    return walkSrc(cwd);
  }
  const scriptFiles: string[] = [];
  const links: string[] = [];
  for (const path of paths) {
    if (path !== "src" && !path.startsWith("src/")) {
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

export function scanBoundary(
  cwd: string,
  mode: "strict" | "adoption",
): BoundaryResult {
  const entries = mode === "strict" ? walkSrc(cwd) : adoptionEntries(cwd);
  const counts: Counts = new Map();
  const diagnostics: string[] = [];
  for (const file of entries.links) {
    add(counts, file, "symlink-in-src");
    diagnostics.push(
      `${file}: symlink-in-src: symbolic links are not allowed inside src/. Move the real file into src/ and import it with a normal path.`,
    );
  }
  for (const match of specifierMatches(cwd, entries.scriptFiles)) {
    const specifier = unquote(match.text);
    if (!isRelativeSpecifier(specifier)) {
      continue;
    }
    if (!resolvesOutsideSrc(match.file, specifier)) {
      continue;
    }
    add(counts, match.file, "relative-outside-src");
    diagnostics.push(
      `${match.file}:${match.line + 1}: relative-outside-src: relative specifier "${specifier}" resolves outside src/. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside src/.`,
    );
  }
  diagnostics.sort();
  return { counts, diagnostics };
}
