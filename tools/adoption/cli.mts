import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  reportSuppressions,
  scanCounts,
  scanPassthrough,
  showBoundaryDiagnostics,
  showDiagnostics,
  suppressionFiles,
} from "./astgrep.mts";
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
  readAt,
  resolveBase,
  topLevel,
  tryTopLevel,
} from "./git.mts";

const usage = "usage: cli.mts scan | init | update";

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

function requireRoot(): string {
  const cwd = realpathSync(process.cwd());
  if (realpathSync(topLevel(cwd)) !== cwd) {
    throw new Error("run this from the root of the git repository");
  }
  return cwd;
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

async function scan(env: Record<string, string | undefined>): Promise<number> {
  const cwd = realpathSync(process.cwd());
  if (!existsSync(join(cwd, baselinePath))) {
    const top = tryTopLevel(cwd);
    if (
      top !== null &&
      realpathSync(top) !== cwd &&
      existsSync(join(top, baselinePath))
    ) {
      throw new Error("run this from the root of the git repository");
    }
    const suppressed = await suppressionFiles(cwd);
    if (suppressed.length > 0) {
      reportSuppressions(suppressed);
      return 1;
    }
    return scanPassthrough(cwd);
  }
  const root = requireRoot();
  const counts = scanCounts(root);
  const suppressed = await suppressionFiles(root);
  if (suppressed.length > 0) {
    reportSuppressions(suppressed);
    return 1;
  }
  const baseline = loadBaseline(root);
  const base = resolveBase(root, env);
  const atBase = readAt(root, base, baselinePath);
  const grown = atBase === null ? [] : growth(baseline, parseBaseline(atBase));
  const changed = changedFiles(root, base);
  const problems = evaluate(counts, baseline, changed);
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
  showDiagnostics(root, problemFiles);
  showBoundaryDiagnostics(root, problemFiles);
  if (grown.length === 0 && problems.length === 0) {
    out("adoption: ok");
    return 0;
  }
  return 1;
}

function write(root: string, counts: Counts): void {
  const target = join(root, baselinePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, serializeBaseline(counts));
}

async function rejectSuppressions(root: string): Promise<boolean> {
  const suppressed = await suppressionFiles(root);
  if (suppressed.length === 0) {
    return false;
  }
  reportSuppressions(suppressed);
  return true;
}

async function init(root: string): Promise<number> {
  if (await rejectSuppressions(root)) {
    return 1;
  }
  if (existsSync(join(root, baselinePath))) {
    out(
      `${baselinePath} already exists. It can only shrink: use "pnpm adoption:update".`,
    );
    return 1;
  }
  const counts = scanCounts(root);
  write(root, counts);
  out(
    `wrote ${baselinePath}: ${total(counts)} violation(s) in ${counts.size} file(s)`,
  );
  return 0;
}

async function update(root: string): Promise<number> {
  if (await rejectSuppressions(root)) {
    return 1;
  }
  if (!existsSync(join(root, baselinePath))) {
    out(`${baselinePath} does not exist. Run "pnpm adoption:init" first.`);
    return 1;
  }
  const previous = loadBaseline(root);
  const next = shrink(previous, scanCounts(root));
  write(root, next);
  out(
    `${baselinePath}: ${total(previous)} -> ${total(next)} violation(s), ${previous.size} -> ${next.size} file(s)`,
  );
  return 0;
}

async function main(
  args: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const command = args[0];
  if (command === "scan") {
    return scan(env);
  }
  if (command === "init") {
    return await init(requireRoot());
  }
  if (command === "update") {
    return await update(requireRoot());
  }
  out(usage);
  return 2;
}

try {
  process.exitCode = await main(process.argv.slice(2), process.env);
} catch (error) {
  process.stderr.write(
    `adoption: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 2;
}
