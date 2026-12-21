import { fork, spawnSync, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import rustPack from "../tools/adoption/packs/rust/index.mts";
import {
  baselineFile,
  copyTree,
  withMimeographBinEnv,
} from "./adoption-repo.ts";

const rustConfig = JSON.stringify({
  version: 1,
  sourceRoot: "src",
  packs: ["rust"],
});

const cargoToml = [
  "[package]",
  'name = "app"',
  'version = "0.1.0"',
  'edition = "2024"',
  "",
].join("\n");

const legacyRust: Record<string, string> = {
  "mimeograph.json": rustConfig,
  "Cargo.toml": cargoToml,
  "src/legacy/old.rs": [
    "// legacy one",
    "// legacy two",
    "pub fn old() { unsafe { let x = 1; } }",
    'pub fn esc() -> &\'static str { "\\x41" }',
    "",
  ].join("\n"),
};

const parseReason = "Rust files must parse without parser ERROR nodes";

interface CliResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly text: string;
}

interface CliRepo {
  adoption(command: string, extra: Record<string, string>): Promise<CliResult>;
}

async function runCli(
  repo: CliRepo,
  command: string,
  extra: Record<string, string> = {},
): Promise<CliResult> {
  return await repo.adoption(command, extra);
}

const suppressionFiles: Record<string, string> = {
  "src/ignore.rs": "// ast-grep-ignore\npub fn ignore() {}\n",
  "src/allow.rs": "#[allow(dead_code)]\npub fn allow() {}\n",
  "src/expect.rs": "#[expect(dead_code)]\npub fn expect_attr() {}\n",
};

const invalidCargoManifests: Record<string, string | null> = {
  missing: null,
  virtualWorkspace: "[workspace]\nmembers = []\n",
  workspaceWithPackage: '[workspace]\n[package]\nname = "app"\n',
  dottedWorkspace: "workspace.members = []\n",
  missingPackageName: '[package]\nversion = "0.1.0"\n',
  emptyPackageName: '[package]\nname = ""\n',
  metadataOnlyName: '[package.metadata]\nname = "x"\n',
};

const mixedCleanFiles: Record<string, string> = {
  "go.mod": "module app\n\ngo 1.27\n",
  "Cargo.toml": cargoToml,
  "src/a.ts": "export const a = 1;\n",
  "src/b.py": "x = 1\n",
  "src/c.go": "package c\n",
  "src/broken.rs": "fn broken() {\n",
};

const mixedViolatingFiles: Record<string, string> = {
  "src/a.ts": "// one\nexport const a = 1;\n",
  "src/b.py": "# one\nx = 1\n",
  "src/c.go": "package c\n\n// one\n",
};

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const baseTemplates = new Map<string, string>();
const adoptedTemplates = new Map<string, string>();
const templateDirs = new Set<string>();
const pending = new Map<number, PendingRequest>();
const cliPath = join(repoRoot, "tools/adoption/cli.mts");
let cliWorker: ChildProcess | null = null;
let workerDirectory: string | null = null;
let cliRequestId = 0;

interface PendingRequest {
  readonly resolve: (result: CliResult) => void;
  readonly reject: (error: Error) => void;
}

const cliWorkerSource = `
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { isAbsolute, join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const childProcess = require("node:child_process");
const originalSpawn = childProcess.spawn;
const originalSpawnSync = childProcess.spawnSync;
const astgrepCache = new Map();
const astgrepSpawnCache = new Map();
let activeEnvKey = "";

function fileState(path) {
  const hash = createHash("sha256");
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) {
      hash.update("symlink:");
      hash.update(readlinkSync(path));
    } else if (info.isFile()) {
      hash.update("file:");
      hash.update(readFileSync(path));
    } else {
      hash.update("other");
    }
  } catch (error) {
    if (
      error !== null &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      hash.update("missing");
    } else {
      throw error;
    }
  }
  return hash.digest("hex");
}

function isFileTarget(cwd, args) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg.startsWith("./")) {
      return true;
    }
    if (arg.startsWith(cwd + "/") && args[index - 1] !== "--config") {
      return true;
    }
  }
  return false;
}

function envFingerprint(env) {
  const hash = createHash("sha256");
  for (const key of Object.keys(env).sort()) {
    const value = env[key];
    hash.update(key);
    hash.update("\0");
    hash.update(typeof value === "string" ? value : "");
    hash.update("\0");
  }
  return hash.digest("hex");
}

function astgrepKey(cwd, args, env) {
  const hash = createHash("sha256");
  hash.update(
    env === undefined || env === null ? activeEnvKey : envFingerprint(env),
  );
  hash.update("\0");
  for (const arg of args) {
    const normalized =
      arg === cwd
        ? "<cwd>"
        : arg.startsWith(cwd + "/")
          ? "<cwd>" + arg.slice(cwd.length)
          : arg;
    hash.update(normalized);
    hash.update("\0");
    if (arg.startsWith("./")) {
      hash.update(fileState(join(cwd, arg)));
      hash.update("\0");
    } else if (arg.startsWith(cwd + "/")) {
      hash.update(fileState(arg));
      hash.update("\0");
    } else if (arg.endsWith(".yml")) {
      hash.update(fileState(isAbsolute(arg) ? arg : join(cwd, arg)));
      hash.update("\0");
    }
  }
  return hash.digest("hex");
}

const cwdToken = "\\u0000mimeograph-cwd\\u0000";

function encodeCwd(value, cwd) {
  if (typeof value !== "string" || !value.includes(cwd)) {
    return value;
  }
  return value.split(cwd).join(cwdToken);
}

function decodeCwd(value, cwd) {
  if (typeof value !== "string" || !value.includes(cwdToken)) {
    return value;
  }
  return value.split(cwdToken).join(cwd);
}

function encodeResult(result, cwd) {
  if (result.error !== undefined && result.error !== null) {
    const message =
      typeof result.error.message === "string" ? result.error.message : "";
    if (message.includes(cwd)) {
      return null;
    }
  }
  return {
    ...result,
    stdout: encodeCwd(result.stdout, cwd),
    stderr: encodeCwd(result.stderr, cwd),
    output: Array.isArray(result.output)
      ? result.output.map((chunk) => encodeCwd(chunk, cwd))
      : result.output,
  };
}

function decodeResult(result, cwd) {
  return {
    ...result,
    stdout: decodeCwd(result.stdout, cwd),
    stderr: decodeCwd(result.stderr, cwd),
    output: Array.isArray(result.output)
      ? result.output.map((chunk) => decodeCwd(chunk, cwd))
      : result.output,
  };
}

function pipeCompatible(stdio) {
  if (stdio === undefined) {
    return true;
  }
  return (
    Array.isArray(stdio) &&
    stdio.length === 3 &&
    stdio[0] === "ignore" &&
    stdio[1] === "pipe" &&
    stdio[2] === "pipe"
  );
}

childProcess.spawnSync = function patchedSpawnSync(command, args, options) {
  if (
    command === "ast-grep" &&
    Array.isArray(args) &&
    options !== undefined &&
    options !== null &&
    options.encoding === "utf8" &&
    !("stdio" in options)
  ) {
    const cwd = typeof options.cwd === "string" ? options.cwd : process.cwd();
    if (isFileTarget(cwd, args)) {
      const key = astgrepKey(cwd, args, options.env);
      const cached = astgrepCache.get(key);
      if (cached !== undefined) {
        return decodeResult(cached, cwd);
      }
      const result = originalSpawnSync(command, args, options);
      const stored = encodeResult(result, cwd);
      if (stored !== null) {
        astgrepCache.set(key, stored);
      }
      return result;
    }
  }
  return originalSpawnSync(command, args, options);
};

childProcess.spawn = function patchedSpawn(command, args, options) {
  if (
    command !== "ast-grep" ||
    !Array.isArray(args) ||
    options === undefined ||
    options === null ||
    !pipeCompatible(options.stdio)
  ) {
    return originalSpawn(command, args, options);
  }
  const cwd = typeof options.cwd === "string" ? options.cwd : process.cwd();
  if (!isFileTarget(cwd, args)) {
    return originalSpawn(command, args, options);
  }
  const key = astgrepKey(cwd, args, options.env);
  let cached = astgrepSpawnCache.get(key);
  if (cached === undefined) {
    const result = originalSpawnSync(command, args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 1024 * 1024 * 1024,
      env: options.env,
    });
    const entry = {
      status: result.status ?? -1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      error: result.error,
    };
    const stored = encodeResult(entry, cwd);
    if (stored !== null) {
      astgrepSpawnCache.set(key, stored);
      cached = stored;
    } else {
      cached = entry;
    }
  }
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  process.nextTick(() => {
    if (cached.error !== undefined) {
      child.emit("error", cached.error);
      return;
    }
    child.stdout.end(decodeCwd(cached.stdout, cwd));
    child.stderr.end(decodeCwd(cached.stderr, cwd));
    setImmediate(() => {
      child.emit("close", cached.status, null);
    });
  });
  return child;
};
syncBuiltinESMExports();

let run = 0;
let tail = Promise.resolve();

async function handle(message) {
  const savedArgv = process.argv;
  const savedCwd = process.cwd();
  const savedEnv = { ...process.env };
  const savedExitCode = process.exitCode;
  const savedOut = process.stdout.write;
  const savedErr = process.stderr.write;
  const out = [];
  const err = [];
  process.argv = [process.execPath, message.cliPath, message.command];
  process.stdout.write = (chunk) => {
    out.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  };
  process.stderr.write = (chunk) => {
    err.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  };
  try {
    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    for (const [key, value] of Object.entries(message.env)) {
      process.env[key] = value;
    }
    activeEnvKey = envFingerprint(process.env);
    process.chdir(message.cwd);
    process.exitCode = 0;
    run += 1;
    await import(pathToFileURL(message.cliPath).href + "?run=" + run);
    const code = process.exitCode;
    process.send({
      id: message.id,
      status: typeof code === "number" ? code : 0,
      stdout: out.join(""),
      stderr: err.join(""),
    });
  } catch (error) {
    process.send({
      id: message.id,
      error: error instanceof Error ? error.stack ?? error.message : String(error),
    });
  } finally {
    process.stdout.write = savedOut;
    process.stderr.write = savedErr;
    process.chdir(savedCwd);
    for (const key of Object.keys(process.env)) {
      delete process.env[key];
    }
    for (const [key, value] of Object.entries(savedEnv)) {
      process.env[key] = value;
    }
    process.argv = savedArgv;
    process.exitCode = savedExitCode === undefined ? 0 : savedExitCode;
  }
}

process.on("message", (message) => {
  tail = tail.then(() => handle(message));
});
`;

function templateKey(
  files: Record<string, string>,
  branch: string,
  mimeographBin: string,
): string {
  const entries = Object.entries(files).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const mode = mimeographBin === "" ? "node" : `bin:${mimeographBin}`;
  return `${branch}\0${mode}\0${JSON.stringify(entries)}`;
}

function snapshot(dir: string): string {
  const parent = mkdtempSync(join(tmpdir(), "adoption-template-"));
  templateDirs.add(parent);
  const copy = join(parent, "repo");
  copyTree(dir, copy);
  return copy;
}

function handleWorkerMessage(message: unknown): void {
  if (typeof message !== "object" || message === null) {
    return;
  }
  const record = message as Record<string, unknown>;
  const id = record.id;
  if (typeof id !== "number") {
    return;
  }
  const entry = pending.get(id);
  if (entry === undefined) {
    return;
  }
  pending.delete(id);
  const error = record.error;
  if (typeof error === "string") {
    entry.reject(new Error(error));
    return;
  }
  const status = record.status;
  const stdout = record.stdout;
  const stderr = record.stderr;
  if (
    typeof status !== "number" ||
    typeof stdout !== "string" ||
    typeof stderr !== "string"
  ) {
    entry.reject(new Error("invalid CLI worker response"));
    return;
  }
  entry.resolve({ status, stdout, stderr, text: `${stdout}${stderr}` });
}

function runCliWorker(
  cwd: string,
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<CliResult> {
  let child = cliWorker;
  if (child === null) {
    const directory = mkdtempSync(join(tmpdir(), "adoption-cli-worker-"));
    workerDirectory = directory;
    const script = join(directory, "worker.mjs");
    writeFileSync(script, cliWorkerSource);
    const started = fork(script);
    started.on("message", handleWorkerMessage);
    started.on("exit", () => {
      if (cliWorker === started) {
        cliWorker = null;
      }
      for (const entry of pending.values()) {
        entry.reject(new Error("CLI worker exited"));
      }
      pending.clear();
    });
    cliWorker = started;
    child = started;
  }
  const serializableEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      serializableEnv[key] = value;
    }
  }
  cliRequestId += 1;
  const id = cliRequestId;
  return new Promise<CliResult>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.send({ id, cwd, command, env: serializableEnv, cliPath }, (error) => {
      if (error) {
        pending.delete(id);
        reject(error);
      }
    });
  });
}

afterAll(async () => {
  const child = cliWorker;
  cliWorker = null;
  if (child !== null) {
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once("exit", () => resolve());
      child.kill();
    });
  }
  if (workerDirectory !== null) {
    rmSync(workerDirectory, { recursive: true, force: true });
    workerDirectory = null;
  }
  for (const directory of templateDirs) {
    rmSync(directory, { recursive: true, force: true });
  }
  templateDirs.clear();
});

class Repo {
  readonly dir: string;
  readonly templateKey: string;
  private readonly parent: string;
  private readonly bin: string;
  private readonly mimeographBin: string;

  constructor(files: Record<string, string>, branch = "main") {
    this.mimeographBin = (process.env.MIMEOGRAPH_BIN ?? "").trim();
    this.templateKey = templateKey(files, branch, this.mimeographBin);
    this.parent = mkdtempSync(join(tmpdir(), "adoption-"));
    this.dir = join(this.parent, "repo");
    this.bin = join(repoRoot, "node_modules", ".bin");
    const cached = baseTemplates.get(this.templateKey);
    if (cached !== undefined) {
      copyTree(cached, this.dir);
      return;
    }
    mkdirSync(this.dir);
    if (this.mimeographBin === "") {
      for (const entry of ["rules", "sgconfig.yml"]) {
        cpSync(join(repoRoot, entry), join(this.dir, entry), {
          recursive: true,
        });
      }
      symlinkSync(join(repoRoot, "tools"), join(this.dir, "tools"));
      symlinkSync(
        join(repoRoot, "node_modules"),
        join(this.dir, "node_modules"),
      );
    }
    writeFileSync(join(this.dir, ".gitignore"), "node_modules\n");
    this.write(files);
    this.git("init", "-q", "-b", branch);
    this.commit("base");
    baseTemplates.set(this.templateKey, snapshot(this.dir));
  }

  write(files: Record<string, string>): void {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(this.dir, path)), { recursive: true });
      writeFileSync(join(this.dir, path), content);
    }
  }

  link(path: string, target: string): void {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true });
    symlinkSync(target, join(this.dir, path));
  }

  read(path: string): string {
    return readFileSync(join(this.dir, path), "utf8");
  }

  exists(path: string): boolean {
    return existsSync(join(this.dir, path));
  }

  git(...args: string[]): string {
    const result = spawnSync("git", args, {
      cwd: this.dir,
      encoding: "utf8",
      env: this.env({
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_AUTHOR_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "test",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "commit.gpgsign",
        GIT_CONFIG_VALUE_0: "false",
      }),
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    }
    return result.stdout;
  }

  commit(message: string): void {
    this.git("add", "-A");
    this.git("commit", "-q", "-m", message);
  }

  env(extra: Record<string, string>): NodeJS.ProcessEnv {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.startsWith("VITEST") &&
          !key.startsWith("GIT_") &&
          key !== "ADOPTION_BASE" &&
          key !== "GITHUB_BASE_REF",
      ),
    );
    env.PATH = `${this.bin}:${process.env.PATH ?? ""}`;
    env.NO_COLOR = "1";
    return { ...env, ...extra };
  }

  async adoption(
    command: string,
    extra: Record<string, string> = {},
    cwd: string = this.dir,
  ): Promise<CliResult> {
    const env = this.env(extra);
    if (this.mimeographBin !== "") {
      const result = spawnSync(this.mimeographBin, [command], {
        cwd,
        encoding: "utf8",
        env,
      });
      const stdout = result.stdout ?? "";
      const stderr = result.stderr ?? "";
      return {
        status: result.status ?? -1,
        stdout,
        stderr,
        text: `${stdout}${stderr}`,
      };
    }
    return await runCliWorker(cwd, command, env);
  }

  baseline(): Record<string, Record<string, number>> {
    const parsed: { violations: Record<string, Record<string, number>> } =
      JSON.parse(this.read(baselineFile));
    return parsed.violations;
  }

  destroy(): void {
    rmSync(this.parent, { recursive: true, force: true });
  }
}

async function withRepo(
  files: Record<string, string>,
  body: (repo: Repo) => Promise<void>,
  branch = "main",
): Promise<void> {
  const repo = new Repo(files, branch);
  try {
    await body(repo);
  } finally {
    repo.destroy();
  }
}

async function adopted(repo: Repo): Promise<void> {
  const cached = adoptedTemplates.get(repo.templateKey);
  if (cached !== undefined) {
    rmSync(repo.dir, { force: true, recursive: true });
    copyTree(cached, repo.dir);
    return;
  }
  repo.git("switch", "-q", "-c", "adopt");
  expect((await repo.adoption("init")).status).toBe(0);
  repo.commit("adopt");
  repo.git("switch", "-q", "main");
  repo.git("merge", "-q", "--ff-only", "adopt");
  repo.git("switch", "-q", "-c", "work");
  adoptedTemplates.set(repo.templateKey, snapshot(repo.dir));
}

beforeAll(async () => {
  await withRepo(legacyRust, async (repo) => {
    await adopted(repo);
  });
});

describe.concurrent(
  "rust adoption pack integration",
  { timeout: 120_000 },
  () => {
    test("under MIMEOGRAPH_BIN the local Repo runs the binary without repository tool files", async () => {
      const binDir = mkdtempSync(join(tmpdir(), "mimeograph-bin-"));
      try {
        const binary = join(binDir, "mimeograph");
        writeFileSync(binary, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n", {
          mode: 0o755,
        });
        const repo = withMimeographBinEnv(binary, () => {
          return new Repo({
            "mimeograph.json": rustConfig,
            "src/clean.rs": "pub fn clean() {}\n",
          });
        });
        try {
          for (const entry of [
            "rules",
            "sgconfig.yml",
            "tools",
            "node_modules",
          ]) {
            expect(repo.exists(entry)).toBe(false);
          }
          const result = await runCli(repo, "scan");
          expect(result.status).toBe(0);
          expect(result.stdout).toBe("scan\n");
          expect(result.stderr).toBe("");
        } finally {
          repo.destroy();
        }
      } finally {
        rmSync(binDir, { recursive: true, force: true });
      }
    });

    test("declares exactly the nine rs-prefixed rules and rust identity", () => {
      expect(rustPack.id).toBe("rust");
      expect(rustPack.extensions).toEqual([".rs"]);
      const ruleIds = rustPack.ruleIds();
      expect(new Set(ruleIds)).toEqual(
        new Set([
          "rs-no-comments",
          "rs-no-suppression-attr",
          "rs-no-unsafe",
          "rs-no-panic-or-swallowed-err",
          "rs-string-escape",
          "rs-no-shadow-prelude",
          "rs-feature-boundaries",
          "rs-symlink-in-src",
          "rs-parse-error",
        ]),
      );
      expect(ruleIds).toHaveLength(9);
      expect(ruleIds.every((ruleId) => ruleId.startsWith("rs-"))).toBe(true);
    });

    test("init records legacy Rust violations and scan passes after committing", async () =>
      withRepo(legacyRust, async (repo) => {
        const init = await repo.adoption("init");
        expect(init.status).toBe(0);
        expect(init.text).toContain("wrote adoption/baseline.json");
        expect(repo.baseline()).toEqual({
          "src/legacy/old.rs": {
            "rs-no-comments": 2,
            "rs-no-unsafe": 1,
            "rs-string-escape": 1,
          },
        });
        repo.commit("adopt");
        const scan = await repo.adoption("scan");
        expect(scan.status).toBe(0);
        expect(scan.text).toContain("adoption: ok");
      }));

    test("a new Rust file is STRICT with one stderr diagnostic per occurrence", async () =>
      withRepo(legacyRust, async (repo) => {
        await adopted(repo);
        repo.write({
          "src/new.rs": [
            "// one",
            "// two",
            "pub fn f() { unsafe { let x = 1; } }",
            "",
          ].join("\n"),
        });
        const result = await runCli(repo, "scan");
        expect(result.status).toBe(1);
        expect(result.stdout).toContain("STRICT src/new.rs: rs-no-comments x2");
        expect(result.stdout).toContain("STRICT src/new.rs: rs-no-unsafe x1");
        const stderrLines = result.stderr
          .split("\n")
          .filter((line) => line !== "");
        expect(stderrLines).toHaveLength(3);
        expect(new Set(stderrLines).size).toBe(3);
        expect(
          stderrLines.filter((line) =>
            line.startsWith("src/new.rs:1: rs-no-comments: "),
          ),
        ).toHaveLength(1);
        expect(
          stderrLines.filter((line) =>
            line.startsWith("src/new.rs:2: rs-no-comments: "),
          ),
        ).toHaveLength(1);
        expect(
          stderrLines.filter((line) =>
            line.startsWith("src/new.rs:3: rs-no-unsafe: "),
          ),
        ).toHaveLength(1);
        expect(result.stdout).not.toContain("src/new.rs:1:");
      }));

    test("an untouched Rust file with more violations than allowed is NEW", async () =>
      withRepo(legacyRust, async (repo) => {
        await adopted(repo);
        repo.write({
          [baselineFile]: repo
            .read(baselineFile)
            .replace('"rs-no-comments": 2', '"rs-no-comments": 1'),
        });
        const result = await repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "NEW    src/legacy/old.rs: rs-no-comments x2, baseline allows 1",
        );
      }));

    test("raising the Rust baseline is GROWTH against the base", async () =>
      withRepo(legacyRust, async (repo) => {
        await adopted(repo);
        repo.write({
          [baselineFile]: repo
            .read(baselineFile)
            .replace('"rs-no-comments": 2', '"rs-no-comments": 3'),
        });
        const result = await repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "GROWTH src/legacy/old.rs: rs-no-comments x3 in adoption/baseline.json, 2 at the base",
        );
      }));

    test("cleaning a Rust file is STALE and update drops the entry", async () =>
      withRepo(legacyRust, async (repo) => {
        await adopted(repo);
        repo.write({ "src/legacy/old.rs": "pub fn old() {}\n" });
        const stale = await repo.adoption("scan");
        expect(stale.status).toBe(1);
        expect(stale.text).toContain(
          "STALE  src/legacy/old.rs: rs-no-comments x0, baseline still lists 2",
        );
        const update = await repo.adoption("update");
        expect(update.status).toBe(0);
        expect(repo.baseline()).toEqual({});
        const after = await repo.adoption("scan");
        expect(after.status).toBe(0);
        expect(after.text).toContain("adoption: ok");
      }));

    test("suppressions are rejected through the CLI without creating or changing the baseline", async () =>
      withRepo(legacyRust, async (repo) => {
        repo.write(suppressionFiles);
        const strictScan = await runCli(repo, "scan");
        expect(strictScan.status).toBe(1);
        const init = await runCli(repo, "init");
        expect(init.status).toBe(1);
        expect(repo.exists(baselineFile)).toBe(false);
        for (const path of Object.keys(suppressionFiles)) {
          expect(strictScan.text).toContain(
            `${path}: suppression is prohibited`,
          );
          expect(init.text).toContain(`${path}: suppression is prohibited`);
        }
        await adopted(repo);
        repo.write(suppressionFiles);
        const before = repo.read(baselineFile);
        const update = await runCli(repo, "update");
        expect(update.status).toBe(1);
        expect(repo.read(baselineFile)).toBe(before);
        for (const path of Object.keys(suppressionFiles)) {
          expect(update.text).toContain(`${path}: suppression is prohibited`);
        }
        repo.commit("add suppressions");
        const scan = await runCli(repo, "scan");
        expect(scan.status).toBe(1);
        expect(scan.text).not.toContain("GROWTH");
        expect(repo.read(baselineFile)).toBe(before);
        expect(repo.git("show", `main:${baselineFile}`)).toBe(before);
        expect(repo.git("status", "--porcelain")).toBe("");
        for (const path of Object.keys(suppressionFiles)) {
          expect(scan.text).toContain(`${path}: suppression is prohibited`);
        }
      }));

    test("strict scan reports a suppression before a parse error", async () =>
      withRepo(legacyRust, async (repo) => {
        repo.write({
          "src/allow_broken.rs": "#[allow(dead_code)] fn broken() {\n",
        });
        const result = await runCli(repo, "scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "src/allow_broken.rs: suppression is prohibited",
        );
      }));

    test("each parse-error fixture alone exits 2 in adoption mode with and without a baseline", async () =>
      withRepo(legacyRust, async (repo) => {
        const fixtures = [
          {
            path: "src/broken.rs",
            source: "fn broken() {\n",
            report: ["src/broken.rs:1: rs-parse-error: "],
          },
          {
            path: "src/allow_broken.rs",
            source: "#[allow(dead_code)] fn broken() {\n",
            report: [
              "src/allow_broken.rs:1: rs-parse-error: ",
              "recognized diagnostics in src/allow_broken.rs:",
              "src/allow_broken.rs:1: rs-no-suppression-attr: ",
            ],
          },
        ] as const;
        const checkReport = (
          text: string,
          fixture: (typeof fixtures)[number],
        ): void => {
          expect(text).toContain(parseReason);
          for (const needle of fixture.report) {
            expect(text).toContain(needle);
          }
          for (const other of fixtures) {
            if (other.path !== fixture.path) {
              expect(text).not.toContain(other.path);
            }
          }
        };
        for (const fixture of fixtures) {
          repo.write({ [fixture.path]: fixture.source });
          for (const command of ["init", "update"] as const) {
            const result = await runCli(repo, command);
            expect(
              result.status,
              `${fixture.path} ${command} no baseline`,
            ).toBe(2);
            checkReport(result.text, fixture);
            expect(repo.exists(baselineFile)).toBe(false);
          }
          rmSync(join(repo.dir, fixture.path), { force: true });
        }
        await adopted(repo);
        const before = repo.read(baselineFile);
        expect(repo.git("show", `main:${baselineFile}`)).toBe(before);
        for (const fixture of fixtures) {
          repo.write({ [fixture.path]: fixture.source });
          repo.commit(`add ${fixture.path}`);
          for (const command of ["init", "update", "scan"] as const) {
            const result = await runCli(repo, command);
            expect(result.status, `${fixture.path} ${command}`).toBe(2);
            checkReport(result.text, fixture);
            expect(repo.read(baselineFile)).toBe(before);
          }
          rmSync(join(repo.dir, fixture.path), { force: true });
          repo.commit(`remove ${fixture.path}`);
        }
        expect(repo.git("status", "--porcelain")).toBe("");
      }));

    test("Cargo.toml errors exit 2 for scan, init and update without touching the baseline", async () =>
      withRepo(
        {
          "mimeograph.json": rustConfig,
          "src/readme.txt": "no rust files yet\n",
        },
        async (repo) => {
          for (const [name, content] of Object.entries(invalidCargoManifests)) {
            if (content === null) {
              rmSync(join(repo.dir, "Cargo.toml"), { force: true });
            } else {
              repo.write({ "Cargo.toml": content });
            }
            for (const command of ["scan", "init", "update"] as const) {
              const result = await runCli(repo, command);
              expect(result.status, `${name} ${command}`).toBe(2);
              expect(result.text).toContain("Cargo.toml");
              expect(repo.exists(baselineFile)).toBe(false);
            }
          }
          repo.write({ "Cargo.toml": cargoToml });
          const seeded = await runCli(repo, "init");
          expect(seeded.status).toBe(0);
          const before = repo.read(baselineFile);
          repo.write({ "Cargo.toml": "[workspace]\nmembers = []\n" });
          for (const command of ["scan", "init", "update"] as const) {
            const result = await runCli(repo, command);
            expect(result.status, `existing baseline ${command}`).toBe(2);
            expect(result.text).toContain("Cargo.toml");
            expect(repo.read(baselineFile)).toBe(before);
          }
        },
      ));

    test("all multi-pack pairs and the four-pack combination keep exact counts without collisions", async () =>
      withRepo(
        {
          "go.mod": "module app\n\ngo 1.27\n",
          "Cargo.toml": cargoToml,
          "src/a.ts": "// one\n// two\nexport const a = 1;\n",
          "src/b.py": "# one\n# two\nx = 1\n",
          "src/c.go": "package c\n\n// one\n// two\n",
          "src/d.rs": "// one\n// two\npub fn f() {}\n",
        },
        async (repo) => {
          const expectations: Record<
            string,
            {
              readonly packs: readonly string[];
              readonly counts: Record<string, Record<string, number>>;
            }
          > = {
            tsRust: {
              packs: ["typescript", "rust"],
              counts: {
                "src/a.ts": { "no-comments": 2 },
                "src/d.rs": { "rs-no-comments": 2 },
              },
            },
            pyRust: {
              packs: ["python", "rust"],
              counts: {
                "src/b.py": { "py-no-comments": 2 },
                "src/d.rs": { "rs-no-comments": 2 },
              },
            },
            goRust: {
              packs: ["go", "rust"],
              counts: {
                "src/c.go": { "go-no-comments": 2 },
                "src/d.rs": { "rs-no-comments": 2 },
              },
            },
            all: {
              packs: ["typescript", "python", "go", "rust"],
              counts: {
                "src/a.ts": { "no-comments": 2 },
                "src/b.py": { "py-no-comments": 2 },
                "src/c.go": { "go-no-comments": 2 },
                "src/d.rs": { "rs-no-comments": 2 },
              },
            },
          };
          for (const { packs, counts } of Object.values(expectations)) {
            repo.write({
              "mimeograph.json": JSON.stringify({
                version: 1,
                sourceRoot: "src",
                packs,
              }),
            });
            const init = await runCli(repo, "init");
            expect(init.status).toBe(0);
            expect(repo.baseline()).toEqual(counts);
            rmSync(join(repo.dir, baselineFile), { force: true });
          }
        },
      ));

    test("pack isolation holds with and without git and strict scan reports one parse diagnostic", async () =>
      withRepo(mixedCleanFiles, async (repo) => {
        for (const withGit of [true, false]) {
          if (!withGit) {
            rmSync(join(repo.dir, ".git"), { recursive: true, force: true });
          }
          repo.write(mixedCleanFiles);
          rmSync(join(repo.dir, "mimeograph.json"), { force: true });
          const defaults = await runCli(repo, "scan");
          expect(defaults.status, `defaults git=${withGit}`).toBe(0);
          expect(defaults.text).not.toContain("rs-");
          repo.write({
            "mimeograph.json": JSON.stringify({
              version: 1,
              sourceRoot: "src",
              packs: ["typescript", "python", "go"],
            }),
          });
          const others = await runCli(repo, "scan");
          expect(others.status, `others git=${withGit}`).toBe(0);
          expect(others.text).not.toContain("rs-");
          repo.write({
            "mimeograph.json": JSON.stringify({
              version: 1,
              sourceRoot: "src",
              packs: ["rust"],
            }),
          });
          repo.write(mixedViolatingFiles);
          const rustOnly = await runCli(repo, "scan");
          expect(rustOnly.status, `rust git=${withGit}`).toBe(1);
          const stderrLines = rustOnly.stderr
            .split("\n")
            .filter((line) => line !== "");
          expect(stderrLines, `rust stderr git=${withGit}`).toHaveLength(1);
          expect(stderrLines[0]).toMatch(
            /^src\/broken\.rs:1: rs-parse-error: /,
          );
          expect(rustOnly.stderr).toContain(parseReason);
          expect(rustOnly.text).not.toContain("src/a.ts");
          expect(rustOnly.text).not.toContain("src/b.py");
          expect(rustOnly.text).not.toContain("src/c.go");
          expect(rustOnly.text).not.toContain("no-comments");
        }
      }));
  },
);
