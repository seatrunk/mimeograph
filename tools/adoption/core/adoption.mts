import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  baselinePath,
  growth,
  parseBaseline,
  serializeBaseline,
  shrink,
  total,
  type Counts,
} from "./baseline.mts";
import { evaluate, type Problem } from "./evaluate.mts";
import {
  changedFiles,
  listFiles,
  listPaths,
  readAt,
  resolveBase,
  topLevel,
  tryTopLevel,
} from "./git.mts";
import {
  collectScan,
  collectSuppressions,
  validatePacks,
  type LanguagePack,
  type PackContext,
  type ScanMode,
} from "./pack.mts";

interface CoreConfig {
  readonly sourceRoot: string;
  readonly suppressionAdvice?: string;
}

interface CommandOptions {
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly config: CoreConfig;
  readonly packs: readonly LanguagePack[];
}

const fallbackAdvice =
  "remove the suppression comment and fix the rule violation.";

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

function requireRoot(cwd: string): string {
  const root = realpathSync(cwd);
  if (realpathSync(topLevel(root)) !== root) {
    throw new Error("run this from the root of the git repository");
  }
  return root;
}

function describe(problem: Problem): string {
  const where = `${problem.file}: ${problem.rule}`;
  if (problem.kind === "strict") {
    return `STRICT ${where} x${problem.count}: the file is new or changed, so no baseline allowance applies. Fix it.`;
  }
  if (problem.kind === "new") {
    return `NEW    ${where} x${problem.count}, baseline allows ${problem.allowed}. Fix it; the baseline never grows.`;
  }
  return `STALE  ${where} x${problem.count}, baseline still lists ${problem.allowed}. Run "pnpm adoption:update" and commit ${baselinePath}.`;
}

function loadBaseline(root: string): Counts {
  return parseBaseline(readFileSync(join(root, baselinePath), "utf8"));
}

function makeContext(
  root: string,
  config: CoreConfig,
  mode: ScanMode,
): PackContext {
  const paths = listPaths(root, config.sourceRoot);
  const files = listFiles(root, config.sourceRoot, paths);
  return {
    root,
    sourceRoot: config.sourceRoot,
    files,
    paths,
    mode,
  };
}

function reportSuppressions(
  files: readonly string[],
  config: CoreConfig,
): void {
  const advice = config.suppressionAdvice ?? fallbackAdvice;
  for (const file of files) {
    process.stderr.write(`${file}: suppression is prohibited: ${advice}\n`);
  }
}

function diagnosticMentionsFile(diagnostic: string, file: string): boolean {
  return diagnostic.startsWith(`${file}:`);
}

function printProblemDiagnostics(
  diagnostics: readonly string[],
  files: readonly string[],
): void {
  if (files.length === 0) {
    return;
  }
  for (const diagnostic of diagnostics) {
    if (files.some((file) => diagnosticMentionsFile(diagnostic, file))) {
      process.stderr.write(`${diagnostic}\n`);
    }
  }
}

function write(root: string, counts: Counts): void {
  const target = join(root, baselinePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, serializeBaseline(counts));
}

async function rejectSuppressions(
  ctx: PackContext,
  options: CommandOptions,
): Promise<boolean> {
  const suppressed = await collectSuppressions(ctx, options.packs);
  if (suppressed.length === 0) {
    return false;
  }
  reportSuppressions(suppressed, options.config);
  return true;
}

export async function scan(options: CommandOptions): Promise<number> {
  const cwd = realpathSync(options.cwd);
  validatePacks(options.packs);
  if (!existsSync(join(cwd, baselinePath))) {
    const top = tryTopLevel(cwd);
    if (
      top !== null &&
      realpathSync(top) !== cwd &&
      existsSync(join(top, baselinePath))
    ) {
      throw new Error("run this from the root of the git repository");
    }
    const ctx = makeContext(cwd, options.config, "strict");
    const suppressed = await collectSuppressions(ctx, options.packs);
    if (suppressed.length > 0) {
      reportSuppressions(suppressed, options.config);
      return 1;
    }
    const result = await collectScan(ctx, options.packs);
    for (const diagnostic of result.diagnostics) {
      process.stderr.write(`${diagnostic}\n`);
    }
    let status = result.status ?? 0;
    for (const pack of options.packs) {
      if (pack.passthrough === undefined) {
        continue;
      }
      const packStatus = await pack.passthrough(ctx);
      if (packStatus !== 0 && status === 0) {
        status = packStatus;
      }
    }
    if (status !== 0) {
      return status;
    }
    return result.counts.size > 0 ? 1 : 0;
  }
  const root = requireRoot(cwd);
  const ctx = makeContext(root, options.config, "adoption");
  const scanned = await collectScan(ctx, options.packs);
  if (await rejectSuppressions(ctx, options)) {
    return 1;
  }
  const baseline = loadBaseline(root);
  const base = resolveBase(root, options.env);
  const atBase = readAt(root, base, baselinePath);
  const grown = atBase === null ? [] : growth(baseline, parseBaseline(atBase));
  const changed = changedFiles(root, base);
  const problems = evaluate(scanned.counts, baseline, changed);
  out(
    `adoption: base ${base.slice(0, 12)}, ${changed.size} changed file(s), baseline ${total(baseline)} violation(s) in ${baseline.size} file(s)`,
  );
  for (const item of grown) {
    out(
      `GROWTH ${item.file}: ${item.rule} x${item.head} in ${baselinePath}, ${item.base} at the base. The baseline can only shrink.`,
    );
  }
  for (const problem of problems) {
    out(describe(problem));
  }
  const problemFiles = problems
    .filter((problem) => problem.kind !== "stale")
    .map((problem) => problem.file)
    .filter((file, index, all) => all.indexOf(file) === index)
    .slice(0, 50);
  for (const pack of options.packs) {
    await pack.showDiagnostics?.(ctx, problemFiles);
  }
  printProblemDiagnostics(scanned.diagnostics, problemFiles);
  if (grown.length === 0 && problems.length === 0) {
    out("adoption: ok");
    return 0;
  }
  return 1;
}

export async function init(options: CommandOptions): Promise<number> {
  validatePacks(options.packs);
  const root = requireRoot(options.cwd);
  const ctx = makeContext(root, options.config, "adoption");
  if (await rejectSuppressions(ctx, options)) {
    return 1;
  }
  if (existsSync(join(root, baselinePath))) {
    out(
      `${baselinePath} already exists. It can only shrink: use "pnpm adoption:update".`,
    );
    return 1;
  }
  const result = await collectScan(ctx, options.packs);
  const counts = result.counts;
  write(root, counts);
  out(
    `wrote ${baselinePath}: ${total(counts)} violation(s) in ${counts.size} file(s)`,
  );
  return 0;
}

export async function update(options: CommandOptions): Promise<number> {
  validatePacks(options.packs);
  const root = requireRoot(options.cwd);
  const ctx = makeContext(root, options.config, "adoption");
  if (await rejectSuppressions(ctx, options)) {
    return 1;
  }
  if (!existsSync(join(root, baselinePath))) {
    out(`${baselinePath} does not exist. Run "pnpm adoption:init" first.`);
    return 1;
  }
  const previous = loadBaseline(root);
  const result = await collectScan(ctx, options.packs);
  const next = shrink(previous, result.counts);
  write(root, next);
  out(
    `${baselinePath}: ${total(previous)} -> ${total(next)} violation(s), ${previous.size} -> ${next.size} file(s)`,
  );
  return 0;
}
