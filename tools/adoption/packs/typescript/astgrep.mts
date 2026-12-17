import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { add, type Counts } from "../../core/baseline.mts";
import type { PackContext, ScanResult } from "../../core/pack.mts";
import { scanBoundary } from "./boundary.mts";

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

interface ViolationEntry {
  file: string;
  ruleId: string;
  severity?: unknown;
  message?: unknown;
  range?: unknown;
  lines?: unknown;
}

interface BatchResult {
  counts: Counts;
  diagnostics: string[];
  status: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isViolation(value: unknown): value is ViolationEntry {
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

function normalizePath(path: string): string {
  return path.replace(/^\.\//, "");
}

function rangePosition(
  value: unknown,
  field: "start" | "end",
  part: "line" | "column",
  fallback: number,
): number {
  if (!isRecord(value)) {
    return fallback;
  }
  const position = value[field];
  if (!isRecord(position)) {
    return fallback;
  }
  const number = position[part];
  return typeof number === "number" ? number : fallback;
}

function formatDiagnostic(entry: ViolationEntry): string {
  const file = normalizePath(entry.file);
  const severity =
    typeof entry.severity === "string" ? entry.severity : "error";
  const message = typeof entry.message === "string" ? entry.message : "";
  const line = rangePosition(entry.range, "start", "line", 0) + 1;
  const column = rangePosition(entry.range, "start", "column", 0) + 1;
  const endLine = rangePosition(entry.range, "end", "line", line - 1) + 1;
  const endColumn = rangePosition(entry.range, "end", "column", column - 1) + 1;
  const header = `${severity}[${entry.ruleId}]: ${message}`;
  const location = `  ┌─ ${file}:${line}:${column}`;
  const text = typeof entry.lines === "string" ? entry.lines : "";
  if (text === "") {
    return `${header}\n${location}`;
  }
  const firstLine = text.split("\n")[0] ?? "";
  const start = Math.max(0, column - 1);
  const rawWidth =
    endLine === line ? endColumn - column : firstLine.length - start;
  const width = Math.min(
    Math.max(1, rawWidth),
    Math.max(1, firstLine.length - start),
  );
  const pointer = `${" ".repeat(start)}${"^".repeat(width)}`;
  return `${header}\n${location}\n  │\n${line} │ ${firstLine}\n  │ ${pointer}`;
}

function parseStream(
  output: string,
  counts: Counts,
  diagnostics: string[],
): void {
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
    diagnostics.push(formatDiagnostic(entry));
  }
}

function sourceFiles(ctx: PackContext): string[] | null {
  if (ctx.files === null) {
    return null;
  }
  return ctx.files.filter(isScriptPath);
}

function batch<T>(items: T[]): T[][] {
  const groups: T[][] = [];
  for (let index = 0; index < items.length; index += batchSize) {
    groups.push(items.slice(index, index + batchSize));
  }
  return groups;
}

function querySuppressions(
  cwd: string,
  kind: string,
  files: string[] | null,
  found: Set<string>,
): Promise<void> {
  const args = ["run", "--kind", kind, "--json=stream", ...walkArgs];
  if (files !== null) {
    args.push(...files.map((file) => `./${file}`));
  }
  return new Promise((resolve, reject) => {
    const child = spawn("ast-grep", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      child.kill();
      reject(error);
    };
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      fail(new Error("could not run ast-grep", { cause: error }));
    });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line: string) => {
      if (settled || line.trim() === "") {
        return;
      }
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch (error) {
        fail(
          new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`, {
            cause: error,
          }),
        );
        return;
      }
      if (!isCommentMatch(entry)) {
        fail(new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`));
        return;
      }
      if (isScriptPath(entry.file) && isSuppressionComment(entry.text)) {
        found.add(normalizePath(entry.file));
      }
    });
    child.on("close", (code) => {
      lines.close();
      if (settled) {
        return;
      }
      if (code !== 0 && code !== 1) {
        settled = true;
        reject(new Error(`ast-grep run failed: ${stderr.trim()}`));
        return;
      }
      settled = true;
      resolve();
    });
  });
}

export async function suppressions(ctx: PackContext): Promise<string[]> {
  const files = sourceFiles(ctx);
  if (files !== null && files.length === 0) {
    return [];
  }
  const found = new Set<string>();
  for (const kind of ["comment", "html_comment"]) {
    if (files === null) {
      await querySuppressions(ctx.root, kind, null, found);
    } else {
      for (const group of batch(files)) {
        await querySuppressions(ctx.root, kind, group, found);
      }
    }
  }
  return [...found].sort();
}

function scanBatch(ctx: PackContext, files: string[] | null): BatchResult {
  const args = ["scan", "--json=stream", ...walkArgs];
  if (files !== null) {
    args.push(...files.map((file) => `./${file}`));
  }
  const result = spawnSync("ast-grep", args, {
    cwd: ctx.root,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error("could not run ast-grep", { cause: result.error });
  }
  if (result.status !== 0 && result.status !== 1) {
    if (ctx.mode === "strict") {
      const stderr = result.stderr.trim();
      return {
        counts: new Map(),
        diagnostics: stderr === "" ? [] : [stderr],
        status: result.status ?? 1,
      };
    }
    throw new Error(`ast-grep scan failed: ${result.stderr.trim()}`);
  }
  const counts: Counts = new Map();
  const diagnostics: string[] = [];
  parseStream(result.stdout, counts, diagnostics);
  if (ctx.mode !== "strict" && result.status === 1 && counts.size === 0) {
    throw new Error(
      `ast-grep reported errors but no violations: ${result.stderr.trim()}`,
    );
  }
  return { counts, diagnostics, status: result.status ?? 0 };
}

function mergeCounts(target: Counts, source: Counts): void {
  for (const [file, rules] of source) {
    const existing = target.get(file) ?? new Map<string, number>();
    for (const [rule, count] of rules) {
      existing.set(rule, (existing.get(rule) ?? 0) + count);
    }
    target.set(file, existing);
  }
}

export function scan(ctx: PackContext): ScanResult {
  const files = sourceFiles(ctx);
  const counts: Counts = new Map();
  const astDiagnostics: string[] = [];
  let status = 0;
  const collectBatch = (group: string[] | null): void => {
    const result = scanBatch(ctx, group);
    mergeCounts(counts, result.counts);
    astDiagnostics.push(...result.diagnostics);
    if (result.status !== 0 && status === 0) {
      status = result.status;
    }
  };
  const boundary = ctx.mode === "strict" ? scanBoundary(ctx) : null;
  if (files === null) {
    collectBatch(null);
  } else {
    for (const group of batch(files)) {
      collectBatch(group);
    }
  }
  const scannedBoundary = boundary ?? scanBoundary(ctx);
  mergeCounts(counts, scannedBoundary.counts);
  const diagnostics =
    ctx.mode === "strict"
      ? [...scannedBoundary.diagnostics, ...astDiagnostics]
      : [...astDiagnostics, ...scannedBoundary.diagnostics];
  return { counts, diagnostics, status };
}
