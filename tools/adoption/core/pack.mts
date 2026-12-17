import { extname } from "node:path";
import type { Counts } from "./baseline.mts";

export type ScanMode = "strict" | "adoption";

export interface PackContext {
  readonly root: string;
  readonly sourceRoot: string;
  readonly files: string[] | null;
  readonly paths: string[] | null;
  readonly mode: ScanMode;
}

export interface ScanResult {
  readonly counts: Counts;
  readonly diagnostics: readonly string[];
  readonly status?: number;
  readonly uncheckedFiles?: readonly string[];
}

export interface LanguagePack {
  readonly id: string;
  readonly extensions: readonly string[];
  scan(ctx: PackContext): ScanResult | Promise<ScanResult>;
  suppressions(
    ctx: PackContext,
  ): readonly string[] | Promise<readonly string[]>;
  ruleIds(): readonly string[];
  passthrough?(ctx: PackContext): number | Promise<number>;
  showDiagnostics?(
    ctx: PackContext,
    files: readonly string[],
  ): void | Promise<void>;
}

export interface CollectedScan {
  readonly counts: Counts;
  readonly diagnostics: string[];
  readonly status: number;
}

function normalizeExtension(extension: string): string {
  return extension.startsWith(".") ? extension.slice(1) : extension;
}

function extensionOf(file: string): string {
  return normalizeExtension(extname(file));
}

function declaredExtensions(pack: LanguagePack): Set<string> {
  return new Set(pack.extensions.map(normalizeExtension));
}

function validateFile(
  pack: LanguagePack,
  extensions: ReadonlySet<string>,
  file: string,
  kind: string,
): void {
  const extension = extensionOf(file);
  if (!extensions.has(extension)) {
    const shown = extension === "" ? "(none)" : `.${extension}`;
    throw new Error(
      `pack "${pack.id}" returned ${kind} "${file}" with extension ${shown} not in extensions`,
    );
  }
}

function validateScanResult(pack: LanguagePack, result: ScanResult): void {
  const extensions = declaredExtensions(pack);
  const rules = new Set(pack.ruleIds());
  const unchecked = new Set(result.uncheckedFiles ?? []);
  for (const [file, rulesForFile] of result.counts) {
    if (!unchecked.has(file)) {
      validateFile(pack, extensions, file, "file");
    }
    for (const rule of rulesForFile.keys()) {
      if (!rules.has(rule)) {
        throw new Error(
          `pack "${pack.id}" returned rule id "${rule}" not in ruleIds()`,
        );
      }
    }
  }
}

function validateSuppressionFiles(
  pack: LanguagePack,
  files: readonly string[],
): void {
  const extensions = declaredExtensions(pack);
  for (const file of files) {
    validateFile(pack, extensions, file, "suppression file");
  }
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

export function validatePacks(packs: readonly LanguagePack[]): void {
  const owners = new Map<string, string>();
  for (const pack of packs) {
    for (const rule of pack.ruleIds()) {
      const owner = owners.get(rule);
      if (owner !== undefined && owner !== pack.id) {
        throw new Error(
          `pack "${pack.id}" declares rule id "${rule}" already declared by pack "${owner}"`,
        );
      }
      owners.set(rule, pack.id);
    }
  }
}

export async function collectScan(
  ctx: PackContext,
  packs: readonly LanguagePack[],
): Promise<CollectedScan> {
  validatePacks(packs);
  const counts: Counts = new Map();
  const diagnostics: string[] = [];
  let status = 0;
  for (const pack of packs) {
    const result = await pack.scan(ctx);
    validateScanResult(pack, result);
    mergeCounts(counts, result.counts);
    diagnostics.push(...result.diagnostics);
    if (result.status !== undefined && result.status !== 0 && status === 0) {
      status = result.status;
    }
  }
  return { counts, diagnostics, status };
}

export async function collectSuppressions(
  ctx: PackContext,
  packs: readonly LanguagePack[],
): Promise<string[]> {
  const found: string[] = [];
  for (const pack of packs) {
    const files = await pack.suppressions(ctx);
    validateSuppressionFiles(pack, files);
    found.push(...files);
  }
  return found;
}
