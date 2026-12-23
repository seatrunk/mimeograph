import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Fence {
  readonly language: string;
  readonly content: string;
}

interface BlockResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function withStep<T>(step: string, action: () => T): T {
  try {
    return action();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`step ${step}: ${message}`, { cause: error });
  }
}

function requireSection(
  document: string,
  heading: string,
  nextHeading: string,
): string {
  const start = document.indexOf(`\n## ${heading}`);
  if (start === -1) {
    throw new Error(`missing section ${heading}`);
  }
  const next = document.indexOf(`\n## ${nextHeading}`, start + 1);
  return document.slice(start, next === -1 ? undefined : next);
}

function fencedBlocks(markdown: string): Fence[] {
  const blocks: Fence[] = [];
  for (const match of markdown.matchAll(/```([^\n]*)\n([\s\S]*?)```/g)) {
    blocks.push({
      language: (match[1] ?? "").trim(),
      content: match[2] ?? "",
    });
  }
  return blocks;
}

function blockAfter(body: string, marker: string, language: string): string {
  const at = body.indexOf(marker);
  if (at === -1) {
    throw new Error(`missing marker ${marker}`);
  }
  const block = fencedBlocks(body.slice(at)).find(
    (entry) => entry.language === language,
  );
  if (block === undefined) {
    throw new Error(`missing ${language} block after ${marker}`);
  }
  return block.content;
}

function blockBefore(body: string, marker: string, language: string): string {
  const at = body.indexOf(marker);
  if (at === -1) {
    throw new Error(`missing marker ${marker}`);
  }
  const blocks = fencedBlocks(body.slice(0, at)).filter(
    (entry) => entry.language === language,
  );
  const block = blocks.at(-1);
  if (block === undefined) {
    throw new Error(`missing ${language} block before ${marker}`);
  }
  return block.content;
}

function runSh(block: string, env: NodeJS.ProcessEnv): BlockResult {
  const result = spawnSync("sh", ["-ec", block], {
    cwd: process.cwd(),
    encoding: "utf8",
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined) {
    throw new Error(`could not run sh: ${result.error.message}`, {
      cause: result.error,
    });
  }
  const status = result.status ?? -1;
  if (status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    const suffix = detail === "" ? "" : `: ${detail}`;
    throw new Error(`block exited with status ${status}${suffix}`);
  }
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  return {
    status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function expectOutput(actual: string, expected: string): void {
  if (actual.trimEnd() !== expected) {
    const got = JSON.stringify(actual);
    const want = JSON.stringify(expected);
    throw new Error(`unexpected output: expected ${want}, got ${got}`);
  }
}

function runPathA(): void {
  const target = process.env["TARGET"];
  if (target === undefined || target.trim() === "") {
    throw new Error("step input: TARGET is not set");
  }
  const name = process.env["NAME"];
  if (name === undefined || name.trim() === "") {
    throw new Error("step input: NAME is not set");
  }
  const document = withStep("load INSTALL.md", () =>
    readFileSync("INSTALL.md", "utf8"),
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TARGET: target,
    NAME: name,
  };
  const step5 = withStep("step 5 main", () =>
    requireSection(document, "Step 5.", "Step 6."),
  );
  withStep("step 5 main", () => {
    const block = blockBefore(step5, "Then replace", "sh");
    const result = runSh(block, env);
    expectOutput(result.stdout, "step5-ok");
  });
  withStep("step 5 readme", () => {
    const block = fencedBlocks(step5).find(
      (entry) => entry.language === "md",
    );
    if (block === undefined) {
      throw new Error("missing md block in Step 5");
    }
    const content = block.content.replaceAll("<name>", name);
    writeFileSync(join(target, "README.md"), content);
  });
  withStep("step 5 check", () => {
    const block = blockAfter(step5, "Check:", "sh");
    const result = runSh(block, env);
    expectOutput(result.stdout, `# ${name}`);
  });
  const step6 = withStep("step 6 guard", () =>
    requireSection(document, "Step 6.", "Step 7."),
  );
  withStep("step 6 guard", () => {
    const block = blockBefore(step6, "Then, using the full paths", "sh");
    const result = runSh(block, env);
    expectOutput(result.stdout, "guard-ok");
  });
  withStep("step 6 edit package.json", () => {
    const path = join(target, "package.json");
    const before = readFileSync(path, "utf8");
    const replacement = `"name": "${name}"`;
    const after = before.replace('"name": "mimeograph"', () => replacement);
    if (after === before) {
      throw new Error("package.json name edit made no change");
    }
    writeFileSync(path, after);
  });
  withStep("step 6 edit AGENTS.md", () => {
    const path = join(target, "AGENTS.md");
    const before = readFileSync(path, "utf8");
    const after = before.replace(
      /^# AGENTS\.md \(Mimeograph\)(?=\r?\n|$)/,
      "# AGENTS.md",
    );
    if (after === before) {
      throw new Error("AGENTS.md first-line edit made no change");
    }
    writeFileSync(path, after);
  });
  withStep("step 6 check", () => {
    const block = blockAfter(step6, "Check:", "sh");
    const result = runSh(block, env);
    expectOutput(result.stdout, `${name}\n# AGENTS.md`);
  });
}

function main(): number {
  try {
    runPathA();
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`path-a: ${message}\n`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
