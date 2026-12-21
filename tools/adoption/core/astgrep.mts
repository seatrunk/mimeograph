import { lstatSync } from "node:fs";
import { join } from "node:path";
import { add, type Counts } from "./baseline.mts";

export const walkArgs = [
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

export function batch<T>(items: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (let index = 0; index < items.length; index += batchSize) {
    groups.push(items.slice(index, index + batchSize));
  }
  return groups;
}

export function normalizePath(path: string): string {
  return path.replace(/^\.\//, "");
}

export function fileArgs(files: readonly string[]): string[] {
  return files.map((file) => `./${file}`);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ViolationEntry {
  file: string;
  ruleId: string;
  severity?: unknown;
}

export function isViolation(value: unknown): value is ViolationEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    "file" in value &&
    typeof value.file === "string" &&
    "ruleId" in value &&
    typeof value.ruleId === "string"
  );
}

interface CommentMatch {
  file: string;
  text: string;
}

export function isCommentMatch(value: unknown): value is CommentMatch {
  return (
    typeof value === "object" &&
    value !== null &&
    "file" in value &&
    typeof value.file === "string" &&
    "text" in value &&
    typeof value.text === "string"
  );
}

export function parseStream(output: string, counts: Counts): void {
  for (const line of output.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const entry: unknown = JSON.parse(line);
    if (!isViolation(entry)) {
      throw new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`);
    }
    if (entry.severity === undefined || entry.severity === "error") {
      add(counts, normalizePath(entry.file), entry.ruleId);
    }
  }
}

export function mergeCounts(target: Counts, source: Counts): void {
  for (const [file, rules] of source) {
    const existing = target.get(file) ?? new Map<string, number>();
    for (const [rule, count] of rules) {
      existing.set(rule, (existing.get(rule) ?? 0) + count);
    }
    target.set(file, existing);
  }
}

export function withoutSymlinks(
  root: string,
  files: readonly string[],
): string[] {
  return files.filter((file) => {
    const info = lstatSync(join(root, file), { throwIfNoEntry: false });
    return info !== undefined && !info.isSymbolicLink();
  });
}
