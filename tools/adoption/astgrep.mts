import { spawnSync } from "node:child_process";
import { add, type Counts } from "./baseline.mts";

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

function isViolation(
  value: unknown,
): value is { file: string; ruleId: string; severity?: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    "file" in value &&
    typeof value.file === "string" &&
    "ruleId" in value &&
    typeof value.ruleId === "string"
  );
}

function isCommentMatch(
  value: unknown,
): value is { file: string; text: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "file" in value &&
    typeof value.file === "string" &&
    "text" in value &&
    typeof value.text === "string"
  );
}

function isScriptPath(path: string): boolean {
  return /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(path);
}

function isSuppressionComment(text: string): boolean {
  const first = /[\p{L}]/u.exec(text);
  return (
    first !== null && text.slice(first.index).startsWith("ast-grep-ignore")
  );
}

function parseStream(output: string): Counts {
  const counts: Counts = new Map();
  for (const line of output.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const entry: unknown = JSON.parse(line);
    if (!isViolation(entry)) {
      throw new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`);
    }
    if (entry.severity === undefined || entry.severity === "error") {
      add(counts, entry.file, entry.ruleId);
    }
  }
  return counts;
}

export function suppressionFiles(cwd: string): string[] {
  const result = spawnSync(
    "ast-grep",
    ["run", "--kind", "comment", "--json=stream", ...walkArgs],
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
    throw new Error(`ast-grep run failed: ${result.stderr.trim()}`);
  }
  const files = new Set<string>();
  for (const line of result.stdout.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const entry: unknown = JSON.parse(line);
    if (!isCommentMatch(entry)) {
      throw new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`);
    }
    if (isScriptPath(entry.file) && isSuppressionComment(entry.text)) {
      files.add(entry.file.replace(/^\.\//, ""));
    }
  }
  return [...files].sort();
}

export function reportSuppressions(files: string[]): void {
  for (const file of files) {
    process.stderr.write(
      `${file}: suppression is prohibited: remove the ast-grep-ignore comment and fix the rule violation.\n`,
    );
  }
}

export function scanCounts(cwd: string): Counts {
  const result = spawnSync("ast-grep", ["scan", "--json=stream", ...walkArgs], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error("could not run ast-grep", { cause: result.error });
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`ast-grep scan failed: ${result.stderr.trim()}`);
  }
  const counts = parseStream(result.stdout);
  if (result.status === 1 && counts.size === 0) {
    throw new Error(
      `ast-grep reported errors but no violations: ${result.stderr.trim()}`,
    );
  }
  return counts;
}

export function showDiagnostics(cwd: string, files: string[]): void {
  if (files.length > 0) {
    spawnSync(
      "ast-grep",
      ["scan", ...walkArgs, ...files.map((file) => `./${file}`)],
      {
        cwd,
        stdio: "inherit",
      },
    );
  }
}

export function scanPassthrough(cwd: string): number {
  const result = spawnSync("ast-grep", ["scan", ...walkArgs], {
    cwd,
    stdio: "inherit",
  });
  if (result.error) {
    throw new Error("could not run ast-grep", { cause: result.error });
  }
  return result.status ?? 1;
}
