import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import {
  batch,
  fileArgs,
  isCommentMatch,
  mergeCounts,
  normalizePath,
  parseStream,
  walkArgs,
  withoutSymlinks,
} from "../../core/astgrep.mts";
import type { Counts } from "../../core/baseline.mts";
import type { PackContext, ScanResult } from "../../core/pack.mts";
import { scanBoundary } from "./boundary.mts";
import { configArgs, withRuleConfig } from "./rules.mts";

const pythonWalkArgs = [
  ...walkArgs,
  "--globs",
  "!/.venv",
  "--globs",
  "!/.venv/**",
];

const suppressionMarkers = [
  "ast-grep-ignore",
  "noqa",
  "type: ignore",
  "pyright:",
];

function isPythonPath(path: string): boolean {
  return /\.(?:py|pyi)$/.test(path);
}

function isSuppressionComment(text: string): boolean {
  return suppressionMarkers.some((marker) => text.includes(marker));
}

function sourceFiles(ctx: PackContext): string[] | null {
  if (ctx.files === null) {
    return null;
  }
  return ctx.files.filter(isPythonPath);
}

function querySuppressions(
  cwd: string,
  files: string[] | null,
  found: Set<string>,
): Promise<void> {
  const args = ["run", "--kind", "comment", "--json=stream", ...pythonWalkArgs];
  if (files !== null) {
    args.push(...fileArgs(files));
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
      if (isPythonPath(entry.file) && isSuppressionComment(entry.text)) {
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
  await querySuppressions(ctx.root, files, found);
  return [...found].sort();
}

function scanBatch(
  ctx: PackContext,
  files: string[] | null,
  config: string | null,
): Counts {
  const args = [
    "scan",
    "--json=stream",
    ...configArgs(config),
    ...pythonWalkArgs,
  ];
  if (files !== null) {
    args.push(...fileArgs(files));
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
        ["scan", ...configArgs(config), ...pythonWalkArgs],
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
        ["scan", ...configArgs(config), ...pythonWalkArgs, ...fileArgs(group)],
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
  const target = withoutSymlinks(ctx.root, files.filter(isPythonPath));
  if (target.length === 0) {
    return;
  }
  withRuleConfig(ctx, (config) => {
    spawnSync(
      "ast-grep",
      ["scan", ...configArgs(config), ...pythonWalkArgs, ...fileArgs(target)],
      {
        cwd: ctx.root,
        stdio: "inherit",
      },
    );
  });
}
