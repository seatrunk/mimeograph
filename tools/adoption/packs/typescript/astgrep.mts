import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { add, type Counts } from "../../core/baseline.mts";
import type { PackContext, ScanResult } from "../../core/pack.mts";
import { scanBoundary } from "./boundary.mts";
import { configArgs, withRuleConfig } from "./rules.mts";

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

function normalizePath(path: string): string {
  return path.replace(/^\.\//, "");
}

function parseStream(output: string, counts: Counts): void {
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

function scanBatch(
  ctx: PackContext,
  files: string[] | null,
  config: string | null,
): Counts {
  const args = ["scan", "--json=stream", ...configArgs(config), ...walkArgs];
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
    throw new Error(`ast-grep scan failed: ${result.stderr.trim()}`);
  }
  const counts: Counts = new Map();
  parseStream(result.stdout, counts);
  if (result.status === 1 && counts.size === 0) {
    throw new Error(
      `ast-grep reported errors but no violations: ${result.stderr.trim()}`,
    );
  }
  return counts;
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
  if (ctx.mode === "strict") {
    const boundary = scanBoundary(ctx);
    return {
      counts: boundary.counts,
      diagnostics: boundary.diagnostics,
      uncheckedFiles: boundary.links,
    };
  }
  const files = sourceFiles(ctx);
  const counts: Counts = new Map();
  if (files === null || files.length > 0) {
    withRuleConfig(ctx, (config) => {
      if (files === null) {
        mergeCounts(counts, scanBatch(ctx, null, config));
        return;
      }
      for (const group of batch(files)) {
        mergeCounts(counts, scanBatch(ctx, group, config));
      }
    });
  }
  const boundary = scanBoundary(ctx);
  mergeCounts(counts, boundary.counts);
  return {
    counts,
    diagnostics: boundary.diagnostics,
    uncheckedFiles: boundary.links,
  };
}

export function passthrough(ctx: PackContext): number {
  return withRuleConfig(ctx, (config) => {
    const files = sourceFiles(ctx);
    if (files === null) {
      const result = spawnSync(
        "ast-grep",
        ["scan", ...configArgs(config), ...walkArgs],
        {
          cwd: ctx.root,
          stdio: "inherit",
        },
      );
      if (result.error) {
        throw new Error("could not run ast-grep", { cause: result.error });
      }
      return result.status ?? 1;
    }
    if (files.length === 0) {
      return 0;
    }
    let status = 0;
    for (const group of batch(files)) {
      const result = spawnSync(
        "ast-grep",
        [
          "scan",
          ...configArgs(config),
          ...walkArgs,
          ...group.map((file) => `./${file}`),
        ],
        {
          cwd: ctx.root,
          stdio: "inherit",
        },
      );
      if (result.error) {
        throw new Error("could not run ast-grep", { cause: result.error });
      }
      if (result.status !== 0 && status === 0) {
        status = result.status ?? 1;
      }
    }
    return status;
  });
}

export function showDiagnostics(
  ctx: PackContext,
  files: readonly string[],
): void {
  if (files.length === 0) {
    return;
  }
  withRuleConfig(ctx, (config) => {
    spawnSync(
      "ast-grep",
      [
        "scan",
        ...configArgs(config),
        ...walkArgs,
        ...files.map((file) => `./${file}`),
      ],
      {
        cwd: ctx.root,
        stdio: "inherit",
      },
    );
  });
}
