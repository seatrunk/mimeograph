import { fork, spawnSync, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { readManifest } from "../tools/adoption/packs/rust/manifest.mts";
import { copyTree } from "./adoption-repo.ts";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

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

const boundaryRule = "rs-feature-boundaries";
const panicRule = "rs-no-panic-or-swallowed-err";
const shadowRule = "rs-no-shadow-prelude";
const parseRule = "rs-parse-error";
const symlinkRule = "rs-symlink-in-src";

interface ShadowScanEntry {
  readonly ruleId: string;
  readonly range: {
    readonly byteOffset: { readonly start: number; readonly end: number };
  };
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function withTree(
  files: Record<string, string>,
  links: Record<string, string>,
  body: (dir: string) => void,
): void {
  const parent = mkdtempSync(join(tmpdir(), "rust-pack-tree-"));
  const dir = join(parent, "repo");
  try {
    mkdirSync(dir);
    symlinkSync(join(repoRoot, "rules"), join(dir, "rules"));
    writeFiles(dir, files);
    for (const [path, target] of Object.entries(links)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      symlinkSync(target, join(dir, path));
    }
    body(dir);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

function context(dir: string, mode: "strict" | "adoption", sourceRoot = "src") {
  return {
    root: dir,
    sourceRoot,
    files: null,
    paths: null,
    mode,
  };
}

function removeEmptyParents(root: string, start: string): void {
  let current = start;
  while (current !== root && current.startsWith(`${root}/`)) {
    if (!existsSync(current) || readdirSync(current).length > 0) {
      return;
    }
    rmSync(current, { recursive: true, force: true });
    current = dirname(current);
  }
}

function scanContext(ctx: ReturnType<typeof context>) {
  const result = rustPack.scan(ctx);
  if (result instanceof Promise) {
    throw new Error("rust pack scan must be synchronous");
  }
  return result;
}

function suppressionsContext(ctx: ReturnType<typeof context>) {
  const result = rustPack.suppressions(ctx);
  if (result instanceof Promise) {
    throw new Error("rust pack suppressions must be synchronous");
  }
  return result;
}

function scanRepo(
  dir: string,
  mode: "strict" | "adoption" = "strict",
  sourceRoot = "src",
) {
  return scanContext(context(dir, mode, sourceRoot));
}

const ruleGuardFiles: Record<string, string> = {
  "src/typed_call.rs": [
    "fn fallible() -> Result<(), ()> {",
    "    Ok(())",
    "}",
    "",
    "pub fn f() {",
    "    let _: Result<(), ()> = fallible();",
    "}",
    "",
  ].join("\n"),
  "src/typed_macro.rs": [
    "pub fn f() {",
    '    let _: String = format!("x");',
    "}",
    "",
  ].join("\n"),
  "src/typed_await.rs": [
    "async fn fetch() -> u32 {",
    "    1",
    "}",
    "",
    "pub async fn f() {",
    "    let _: u32 = fetch().await;",
    "}",
    "",
  ].join("\n"),
  "src/typed_tuple.rs": [
    "fn fallible() -> Result<(), ()> {",
    "    Ok(())",
    "}",
    "",
    "pub fn f() {",
    "    let (_): Result<(), ()> = fallible();",
    "}",
    "",
  ].join("\n"),
  "src/typed_valid.rs": [
    "fn fallible() -> Result<(), ()> {",
    "    Ok(())",
    "}",
    "",
    "pub fn f() -> Result<(), ()> {",
    "    let value = 1;",
    "    let _: u32 = value;",
    "    let (_): u32 = value;",
    "    let _: Result<(), ()> = fallible()?;",
    "    Ok(())",
    "}",
    "",
  ].join("\n"),
  "src/qualified_unwrap.rs": [
    "pub fn f(r: Result<u8, ()>) -> u8 {",
    "    Result::unwrap(r)",
    "}",
    "",
  ].join("\n"),
  "src/import_qualified.rs": "use other::Result;\n",
  "src/import_none.rs": "use other::{Bar as None};\n",
  "src/import_valid.rs": [
    "use std::result::Result::Ok as MyOk;",
    "use other::{Bar as MyBar};",
    "",
  ].join("\n"),
  "src/generic_list.rs": [
    "pub fn g<A, Result>(x: A) -> A {",
    "    x",
    "}",
    "",
  ].join("\n"),
  "src/tuple_list.rs": [
    "fn pair() -> (u8, u8) {",
    "    (1, 2)",
    "}",
    "",
    "pub fn h() {",
    "    let (a, Result) = pair();",
    "}",
    "",
  ].join("\n"),
  "src/list_valid.rs": [
    "macro_rules! lists {",
    "    () => {",
    "        call::<u8, Result, u8>();",
    "        trait Foo: Bar<A, Result, B> {}",
    "        type Pair = (u8, Option, u8);",
    "    };",
    "}",
    "",
    "type Tuple = (u8, Option, u8);",
    "pub fn f(r: Result<u8, ()>) -> (Option<u8>, Result<u8, ()>) {",
    "    let Ok(v) = r else {",
    "        return (None, Ok(()));",
    "    };",
    "    (Some(v), Ok(()))",
    "}",
    "",
  ].join("\n"),
};

const ruleGuardCounts: Record<string, Record<string, number>> = {
  "src/typed_call.rs": { [panicRule]: 1 },
  "src/typed_macro.rs": { [panicRule]: 1 },
  "src/typed_await.rs": { [panicRule]: 1 },
  "src/typed_tuple.rs": { [panicRule]: 1 },
  "src/qualified_unwrap.rs": { [panicRule]: 1 },
  "src/import_qualified.rs": { [shadowRule]: 1 },
  "src/import_none.rs": { [shadowRule]: 1 },
  "src/generic_list.rs": { [shadowRule]: 1 },
  "src/tuple_list.rs": { [shadowRule]: 1 },
};

const invalidCargoManifests: Record<string, string | null> = {
  missing: null,
  virtualWorkspace: "[workspace]\nmembers = []\n",
  workspaceWithPackage: '[workspace]\n[package]\nname = "app"\n',
  dottedWorkspace: "workspace.members = []\n",
  missingPackageName: '[package]\nversion = "0.1.0"\n',
  emptyPackageName: '[package]\nname = ""\n',
  nonStringPackageName: "[package]\nname = 123\n",
  metadataOnlyName: '[package.metadata]\nname = "x"\n',
  emptyLibName: '[package]\nname = "app"\n[lib]\nname = ""\n',
  inlineEmptyLibName: 'package = { name = "app" }\nlib = { name = "" }\n',
  duplicatePackageName: '[package]\nname = "app"\nname = "other"\n',
};

interface CliResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly text: string;
}

interface PendingRequest {
  readonly resolve: (result: CliResult) => void;
  readonly reject: (error: Error) => void;
}

const baseTemplates = new Map<string, string>();
const templateDirs = new Set<string>();
const pending = new Map<number, PendingRequest>();
const cliPath = join(repoRoot, "tools/adoption/cli.mts");
let cliWorker: ChildProcess | null = null;
let workerDirectory: string | null = null;
let cliRequestId = 0;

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

function templateKey(files: Record<string, string>, branch: string): string {
  const entries = Object.entries(files).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `${branch}\0${JSON.stringify(entries)}`;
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

  constructor(files: Record<string, string>, branch = "main") {
    this.templateKey = templateKey(files, branch);
    this.parent = mkdtempSync(join(tmpdir(), "adoption-"));
    this.dir = join(this.parent, "repo");
    this.bin = join(repoRoot, "node_modules", ".bin");
    const cached = baseTemplates.get(this.templateKey);
    if (cached !== undefined) {
      copyTree(cached, this.dir);
      return;
    }
    mkdirSync(this.dir);
    for (const entry of ["rules", "sgconfig.yml"]) {
      cpSync(join(repoRoot, entry), join(this.dir, entry), { recursive: true });
    }
    symlinkSync(join(repoRoot, "tools"), join(this.dir, "tools"));
    symlinkSync(join(repoRoot, "node_modules"), join(this.dir, "node_modules"));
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

  adoption(
    command: string,
    extra: Record<string, string> = {},
    cwd: string = this.dir,
  ): Promise<CliResult> {
    return runCliWorker(cwd, command, this.env(extra));
  }

  baseline(): Record<string, Record<string, number>> {
    const parsed: { violations: Record<string, Record<string, number>> } =
      JSON.parse(this.read("adoption/baseline.json"));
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

describe.concurrent(
  "rust manifest, parse errors and suppressions",
  { timeout: 120_000 },
  () => {
    test("rejects every invalid Cargo.toml in scan and suppressions even without .rs files", () => {
      for (const content of Object.values(invalidCargoManifests)) {
        const files: Record<string, string> = {};
        if (content !== null) {
          files["Cargo.toml"] = content;
        }
        withTree(files, {}, (dir) => {
          for (const mode of ["strict", "adoption"] as const) {
            const ctx = context(dir, mode);
            expect(() => scanContext(ctx)).toThrow(/Cargo\.toml/);
            expect(() => suppressionsContext(ctx)).toThrow(/Cargo\.toml/);
          }
        });
      }
    });

    test("accepts valid Cargo.toml forms including comments, quotes, dotted keys, metadata and lib name", () => {
      const cleanManifest = '[package]\nname = "my-app"\nversion = "0.1.0"\n';
      const validManifests = [
        cleanManifest,
        '# leading comment\n[package]\nname = "app" # inline comment\nversion = "0.1.0"\n',
        "[package]\nname = 'app'\nversion = '0.1.0'\n",
        'package.name = "app"\n[package]\nversion = "0.1.0"\n',
        '[package]\nname = "app"\ndescription = "[workspace]\\n[workspace.members]"\n',
        '[package]\nname = "app"\n[package.metadata]\nname = "metadata-name"\n',
        '[package]\nname = "app"\n[lib]\nname = "aliaslib"\n',
        '[package]\nname = "app"\ndescription = """foo\\\\"""\n',
        '[package]\nname = "app"\ndescription = """foo\\"bar"""\n',
        '[package]\nname = "app"\ndescription = """line one\\\nline two"""\n',
        '[package]\nname = "app"\ndescription = """line one\\\r\nline two"""\n',
        '[package]\nname = "app"\ndescription = """line one\\  \t\nline two"""\n',
        '[package]\nname = "app"\ndescription = """line one\\ \t\r\n  \n\t line two"""\n',
        '[package]\nname = "app"\ndescription = """line one\\\n\n\n   line two"""\n',
      ];
      withTree({}, {}, (dir) => {
        for (const manifest of validManifests) {
          writeFiles(dir, { "Cargo.toml": manifest });
          for (const mode of ["strict", "adoption"] as const) {
            const ctx = context(dir, mode);
            expect(scanContext(ctx).counts.size).toBe(0);
            expect(suppressionsContext(ctx)).toEqual([]);
          }
        }
      });
      withTree(
        {
          "Cargo.toml": cleanManifest,
          "src/clean.rs": "pub fn clean() {}\n",
        },
        {},
        (dir) => {
          const ctx = context(dir, "strict");
          for (const mode of ["strict", "adoption"] as const) {
            ctx.mode = mode;
            const result = scanContext(ctx);
            expect(result.counts.size).toBe(0);
            expect(suppressionsContext(ctx)).toEqual([]);
          }
        },
      );
    });

    test("decodes multiline line-continuation escapes in Cargo.toml lib names", () => {
      const manifests = [
        '[package]\nname = "app"\n[lib]\nname = """alias\\\nlib"""\n',
        '[package]\nname = "app"\n[lib]\nname = """alias\\\r\nlib"""\n',
        '[package]\nname = "app"\n[lib]\nname = """alias\\  \t\nlib"""\n',
        '[package]\nname = "app"\n[lib]\nname = """alias\\ \t\r\n  \n\t lib"""\n',
        '[package]\nname = "app"\n[lib]\nname = """alias\\\n\n\n   lib"""\n',
        '[package]\nname = "app"\n[lib]\nname = """alias\\\r\n\r\n\t  lib"""\n',
      ];
      for (const manifest of manifests) {
        withTree({ "Cargo.toml": manifest }, {}, (dir) => {
          expect(readManifest(dir).libName).toBe("aliaslib");
        });
      }
      for (const manifest of [
        '[package]\nname = "app"\n[lib]\nname = """alias\\\r\n\rlib"""\n',
        '[package]\nname = "app"\n[lib]\nname = """alias\\\n\rlib"""\n',
      ]) {
        withTree({ "Cargo.toml": manifest }, {}, (dir) => {
          expect(() => readManifest(dir)).toThrow(/Cargo\.toml/);
        });
      }
    });

    test("reports both Result and None for a mixed import", () => {
      const source = "use other::{Result, Bar as None};\n";
      withTree(
        {
          "Cargo.toml":
            '[package]\nname = "app"\n[lib]\nname = """alias\\\r\nlib"""\n',
          "src/mixed_import.rs": source,
        },
        {},
        (dir) => {
          const scan = scanRepo(dir);
          expect(scan.counts.get("src/mixed_import.rs")?.get(shadowRule)).toBe(
            2,
          );
          expect(scan.diagnostics).toHaveLength(2);
          const result = spawnSync(
            join(repoRoot, "node_modules", ".bin", "ast-grep"),
            [
              "scan",
              "--json=stream",
              "--config",
              join(dir, "rules/rust/sgconfig.yml"),
              "./src/mixed_import.rs",
            ],
            { cwd: dir, encoding: "utf8" },
          );
          expect(result.status).toBe(1);
          const entries = result.stdout
            .split("\n")
            .filter((line) => line.trim() !== "")
            .map((line) => JSON.parse(line) as ShadowScanEntry);
          expect(entries).toHaveLength(2);
          expect(entries.map((entry) => entry.ruleId)).toEqual([
            shadowRule,
            shadowRule,
          ]);
          const ordered = [...entries].sort(
            (left, right) =>
              left.range.byteOffset.start - right.range.byteOffset.start,
          );
          expect(ordered.map((entry) => entry.range.byteOffset)).toEqual([
            { start: 12, end: 18 },
            { start: 27, end: 31 },
          ]);
          expect(
            ordered.map((entry) =>
              source.slice(
                entry.range.byteOffset.start,
                entry.range.byteOffset.end,
              ),
            ),
          ).toEqual(["Result", "None"]);
        },
      );
    });

    test("recognizes inline package and lib tables in Cargo.toml", () => {
      withTree(
        {
          "Cargo.toml":
            'package = { name = "app" }\nlib = { name = "aliaslib" }\n',
          "src/features/example_b/mod.rs": "pub fn f() {}\n",
          "src/features/case_aliaslib/mod.rs":
            "use aliaslib::features::example_b::core::format_greeting;\n",
        },
        {},
        (dir) => {
          const result = scanRepo(dir);
          expect(
            result.counts
              .get("src/features/case_aliaslib/mod.rs")
              ?.get(boundaryRule),
          ).toBe(1);
          expect(result.counts.size).toBe(1);
        },
      );
    });

    test("manifest errors exit 2 through the CLI without creating or changing the baseline", async () =>
      withRepo(
        {
          "mimeograph.json": rustConfig,
          "src/readme.txt": "no rust files yet\n",
        },
        async (repo) => {
          for (const command of ["scan", "init", "update"]) {
            const result = await repo.adoption(command);
            expect(result.status).toBe(2);
            expect(result.text).toContain("Cargo.toml");
            expect(repo.exists("adoption/baseline.json")).toBe(false);
          }
          for (const content of Object.values(invalidCargoManifests)) {
            if (content === null) {
              continue;
            }
            repo.write({ "Cargo.toml": content });
            for (const command of ["scan", "init", "update"]) {
              const result = await repo.adoption(command);
              expect(result.status).toBe(2);
              expect(result.text).toContain("Cargo.toml");
              expect(repo.exists("adoption/baseline.json")).toBe(false);
            }
          }
          repo.write({ "Cargo.toml": cargoToml });
          expect((await repo.adoption("init")).status).toBe(0);
          const before = repo.read("adoption/baseline.json");
          repo.write({
            "Cargo.toml": '[package]\nname = "app"\n[workspace]\n',
          });
          for (const command of ["scan", "init", "update"]) {
            const result = await repo.adoption(command);
            expect(result.status).toBe(2);
            expect(result.text).toContain("Cargo.toml");
            expect(repo.read("adoption/baseline.json")).toBe(before);
          }
        },
      ));

    test("reports parse errors in strict scan and throws with recognized diagnostics in adoption", () => {
      withTree(
        {
          "Cargo.toml": cargoToml,
          ...ruleGuardFiles,
          "src/ffi.rs": 'unsafe extern "C" {\n    safe fn f2();\n}\n',
          "src/broken.rs": "fn broken() {\n",
          "src/allow_broken.rs": "#[allow(dead_code)] fn broken() {\n",
          "src/comment.rs": "// ast-grep-ignore\n// outro\npub fn f() {}\n",
          "src/allow.rs":
            "#[allow(dead_code)]\n#[cfg_attr(all(), r#expect(unused))]\npub fn f() {}\n",
        },
        {},
        (dir) => {
          const strictCtx = context(dir, "strict");
          const strict = scanContext(strictCtx);
          expect(strict.counts.get("src/ffi.rs")?.get("rs-no-unsafe")).toBe(1);
          expect(
            strict.counts.get("src/ffi.rs")?.get(parseRule),
          ).toBeGreaterThanOrEqual(1);
          expect(
            strict.counts.get("src/broken.rs")?.get(parseRule),
          ).toBeGreaterThanOrEqual(1);
          expect(
            strict.counts
              .get("src/allow_broken.rs")
              ?.get("rs-no-suppression-attr"),
          ).toBe(1);
          expect(
            strict.counts.get("src/allow_broken.rs")?.get(parseRule),
          ).toBeGreaterThanOrEqual(1);
          expect(
            strict.counts.get("src/comment.rs")?.get("rs-no-comments"),
          ).toBe(2);
          expect(
            strict.counts.get("src/allow.rs")?.get("rs-no-suppression-attr"),
          ).toBe(2);
          for (const [file, rules] of Object.entries(ruleGuardCounts)) {
            for (const [rule, count] of Object.entries(rules)) {
              expect(strict.counts.get(file)?.get(rule)).toBe(count);
            }
          }
          for (const file of [
            "src/typed_valid.rs",
            "src/import_valid.rs",
            "src/list_valid.rs",
          ]) {
            expect(strict.counts.has(file)).toBe(false);
          }
          expect(
            strict.diagnostics.some((line) =>
              line.startsWith("src/ffi.rs:1: rs-no-unsafe: "),
            ),
          ).toBe(true);
          expect(
            strict.diagnostics.some((line) =>
              /^src\/ffi\.rs:\d+: rs-parse-error: /.test(line),
            ),
          ).toBe(true);
          expect(
            strict.diagnostics.some((line) =>
              line.startsWith("src/broken.rs:1: rs-parse-error: "),
            ),
          ).toBe(true);
          expect(
            strict.diagnostics.some((line) =>
              line.startsWith(
                "src/allow_broken.rs:1: rs-no-suppression-attr: ",
              ),
            ),
          ).toBe(true);
          expect(
            strict.diagnostics.some((line) =>
              line.startsWith("src/allow_broken.rs:1: rs-parse-error: "),
            ),
          ).toBe(true);
          expect(
            strict.diagnostics.some((line) =>
              line.startsWith("src/comment.rs:1: rs-no-comments: "),
            ),
          ).toBe(true);
          expect(
            strict.diagnostics.some((line) =>
              line.startsWith("src/comment.rs:2: rs-no-comments: "),
            ),
          ).toBe(true);
          expect(suppressionsContext(strictCtx)).toEqual([
            "src/allow.rs",
            "src/allow_broken.rs",
            "src/comment.rs",
          ]);
          strictCtx.mode = "adoption";
          let adoptionMessage = "";
          try {
            scanContext(strictCtx);
          } catch (error) {
            adoptionMessage = error instanceof Error ? error.message : "";
          }
          expect(adoptionMessage).toContain("rs-parse-error");
          expect(adoptionMessage).toContain("src/broken.rs:1: rs-parse-error");
          expect(adoptionMessage).toContain("src/ffi.rs:1: rs-no-unsafe");
          expect(adoptionMessage).toContain(
            "src/allow_broken.rs:1: rs-parse-error",
          );
          expect(adoptionMessage).toContain(
            "src/allow_broken.rs:1: rs-no-suppression-attr",
          );
          expect(adoptionMessage).toMatch(/src\/ffi\.rs:\d+: rs-parse-error/);
          expect(() => suppressionsContext(strictCtx)).toThrow(
            /rs-parse-error/,
          );
        },
      );
    });

    test("strict scan reports one suppression and one parse error for a broken attributed item", () => {
      withTree(
        {
          "Cargo.toml": cargoToml,
          "src/broken.rs": "#[allow(dead_code)] fn broken() {\n",
        },
        {},
        (dir) => {
          const strictCtx = context(dir, "strict");
          const strict = scanContext(strictCtx);
          expect(
            strict.counts.get("src/broken.rs")?.get("rs-no-suppression-attr"),
          ).toBe(1);
          expect(strict.counts.get("src/broken.rs")?.get(parseRule)).toBe(1);
          expect(suppressionsContext(strictCtx)).toEqual(["src/broken.rs"]);
          strictCtx.mode = "adoption";
          expect(() => scanContext(strictCtx)).toThrow(
            /src\/broken\.rs:1: rs-parse-error[\s\S]*src\/broken\.rs:1: rs-no-suppression-attr/,
          );
          expect(() => suppressionsContext(strictCtx)).toThrow(
            /src\/broken\.rs:1: rs-parse-error/,
          );
        },
      );
    });

    test("suppressions count each file once and ignore string literals", () => {
      withTree(
        {
          "Cargo.toml": cargoToml,
          "src/comment.rs": "// ast-grep-ignore\n// outro\npub fn f() {}\n",
          "src/allow.rs":
            "#[allow(dead_code)]\n#[cfg_attr(all(), r#expect(unused))]\npub fn f() {}\n",
          "src/strings.rs":
            '#[my_attr("allow(x) ast-grep-ignore")]\nconst A: &str = "ast-grep-ignore";\nconst B: &str = r"#[allow(dead_code)]";\n',
        },
        {},
        (dir) => {
          const ctx = context(dir, "strict");
          for (const mode of ["strict", "adoption"] as const) {
            ctx.mode = mode;
            const result = scanContext(ctx);
            expect(
              result.counts.get("src/comment.rs")?.get("rs-no-comments"),
            ).toBe(2);
            expect(
              result.counts.get("src/allow.rs")?.get("rs-no-suppression-attr"),
            ).toBe(2);
            expect(result.counts.has("src/strings.rs")).toBe(false);
            expect(suppressionsContext(ctx)).toEqual([
              "src/allow.rs",
              "src/comment.rs",
            ]);
          }
        },
      );
    });
  },
);

function boundaryLayout(layout: "directory" | "flat"): Record<string, string> {
  const cargo = cargoToml;
  const main =
    "fn main() {\n    app::run();\n    app::features::example_b::greet();\n}\n";
  const lib = "pub mod features;\npub mod shared;\npub fn run() {}\n";
  const exampleA = [
    "use crate::features::example_b;",
    "use crate::features::example_b::greet;",
    "pub fn use_b() -> &'static str {",
    '    let greeting = example_b::Greeting::new("x");',
    "    let _ = greeting;",
    "    greet()",
    "}",
    "",
  ].join("\n");
  const exampleB = [
    "mod core;",
    "pub use core::format_greeting;",
    "pub struct Greeting;",
    "impl Greeting {",
    "    pub fn new(_: &str) -> Self {",
    "        Self",
    "    }",
    "}",
    "fn private_fn() {}",
    "pub fn greet() -> &'static str {",
    '    core::format_greeting("x")',
    "}",
    "#[cfg(test)]",
    "mod tests {",
    "    #[test]",
    "    fn works() {}",
    "}",
    "",
  ].join("\n");
  const core = [
    "use crate::shared::text::normalize;",
    "pub fn format_greeting(name: &str) -> &'static str {",
    "    normalize(name)",
    "}",
    "",
  ].join("\n");
  const sharedText = "pub fn normalize(s: &str) -> &'static str {\n    s\n}\n";
  if (layout === "directory") {
    return {
      "Cargo.toml": cargo,
      "src/main.rs": main,
      "src/lib.rs": lib,
      "src/features/mod.rs": "pub mod example_a;\npub mod example_b;\n",
      "src/features/example_a/mod.rs": exampleA,
      "src/features/example_b/mod.rs": exampleB,
      "src/features/example_b/core.rs": core,
      "src/shared/mod.rs": "pub mod text;\n",
      "src/shared/text.rs": sharedText,
    };
  }
  return {
    "Cargo.toml": cargo,
    "src/main.rs": main,
    "src/lib.rs": lib,
    "src/features.rs": "pub mod example_a;\npub mod example_b;\n",
    "src/features/example_a.rs": exampleA,
    "src/features/example_b.rs": exampleB,
    "src/features/example_b/core.rs": core,
    "src/shared.rs": "pub mod text;\n",
    "src/shared/text.rs": sharedText,
  };
}

describe("rust feature boundaries", { timeout: 120_000 }, () => {
  const parents = new Map<"directory" | "flat", string>();
  const dirs = new Map<"directory" | "flat", string>();

  beforeAll(() => {
    for (const layout of ["directory", "flat"] as const) {
      const parent = mkdtempSync(join(tmpdir(), "rust-pack-boundaries-"));
      const dir = join(parent, "repo");
      mkdirSync(dir);
      symlinkSync(join(repoRoot, "rules"), join(dir, "rules"));
      writeFiles(dir, boundaryLayout(layout));
      parents.set(layout, parent);
      dirs.set(layout, dir);
    }
  });

  afterAll(() => {
    for (const parent of parents.values()) {
      rmSync(parent, { recursive: true, force: true });
    }
    parents.clear();
    dirs.clear();
  });

  function boundaryDir(layout: "directory" | "flat"): string {
    const dir = dirs.get(layout);
    if (dir === undefined) {
      throw new Error("boundary tree is not initialized");
    }
    return dir;
  }

  function withBoundaryChanges(
    layout: "directory" | "flat",
    changes: Record<string, string>,
    body: (dir: string) => void,
  ): void {
    const dir = boundaryDir(layout);
    const base = boundaryLayout(layout);
    const added = Object.keys(changes).filter((path) => !(path in base));
    const restore: Record<string, string> = {};
    for (const path of Object.keys(changes)) {
      if (!(path in base)) {
        continue;
      }
      const content = base[path];
      if (content === undefined) {
        throw new Error(`missing boundary base file ${path}`);
      }
      restore[path] = content;
    }
    let failure: Error | null = null;
    try {
      writeFiles(dir, changes);
      body(dir);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    if (Object.keys(restore).length > 0) {
      writeFiles(dir, restore);
    }
    for (const path of added) {
      const target = join(dir, path);
      rmSync(target, { force: true });
      removeEmptyParents(dir, dirname(target));
    }
    for (const path of added) {
      if (existsSync(join(dir, path))) {
        throw new Error(`failed to restore boundary tree at ${path}`);
      }
    }
    for (const [path, content] of Object.entries(restore)) {
      if (readFileSync(join(dir, path), "utf8") !== content) {
        throw new Error(`failed to restore boundary file ${path}`);
      }
    }
    if (failure !== null) {
      throw failure;
    }
  }

  test.each(["directory", "flat"] as const)(
    "accepts the complete positive %s layout in strict and adoption modes",
    (layout) => {
      const dir = boundaryDir(layout);
      const ctx = context(dir, "strict");
      for (const mode of ["strict", "adoption"] as const) {
        ctx.mode = mode;
        const result = scanContext(ctx);
        expect(result.counts.size).toBe(0);
        expect(result.diagnostics).toEqual([]);
      }
    },
  );

  test.each(["directory", "flat"] as const)(
    "reports every negative %s boundary case with exact counts",
    (layout) => {
      const caseModPath = (name: string) =>
        layout === "flat"
          ? `src/features/${name}.rs`
          : `src/features/${name}/mod.rs`;
      withBoundaryChanges(
        layout,
        {
          [caseModPath("case_pub")]: "pub mod core;\n",
          [caseModPath("case_pubcrate")]: "pub(crate) mod core;\n",
          [caseModPath("case_inline")]: "mod core {\n    pub fn f() {}\n}\n",
          "src/features/case_path/mod.rs":
            '#[path = "../example_b/core.rs"]\nmod cheat;\n',
          "src/features/case_cfg_path/mod.rs":
            '#[cfg_attr(all(), path = "../example_b/core.rs")]\nmod cheat;\n',
          "src/features/case_include/mod.rs":
            'include!("../example_b/core.rs");\n',
          "src/features/case_use/mod.rs":
            "use crate::features::example_b::core::format_greeting;\n",
          "src/features/case_call/mod.rs":
            'pub fn f() {\n    crate::features::example_b::core::format_greeting("x");\n}\n',
          "src/features/case_private/mod.rs":
            "pub fn f() {\n    crate::features::example_b::private_fn();\n}\n",
          "src/features/case_ghost/mod.rs":
            "pub fn f() {\n    crate::features::example_b::ghost();\n}\n",
          "src/features/case_alias/mod.rs":
            'use crate::features::example_b as b;\npub fn f() {\n    b::core::format_greeting("x");\n}\n',
          "src/features/case_nested/mod.rs":
            "use crate::{features::{example_b::{self as b, core as c}, *}, shared::text};\n",
          "src/features/case_pub_use/mod.rs":
            "pub use crate::features::example_b::core::format_greeting;\n",
          "src/features/case_ghost_feature/mod.rs":
            "use crate::features::ghost::x;\n",
          "src/features/case_glob_features/mod.rs": "use crate::features::*;\n",
          "src/features/case_glob_feature/mod.rs":
            "use crate::features::example_b::*;\n",
          "src/features/case_super/mod.rs":
            "use super::example_b::core::format_greeting;\n",
          "src/features/case_super_sub/mod.rs": "mod sub;\n",
          "src/features/case_super_sub/sub.rs":
            "use super::super::example_b::core::format_greeting;\n",
          "src/features/case_app/mod.rs":
            "use app::features::example_b::core::format_greeting;\n",
          "src/shared/neg_run.rs": "use crate::features::example_a::run;\n",
          "src/shared/neg_root.rs": "use crate::features::example_a;\n",
        },
        (dir) => {
          const expected: Record<string, string[]> = {
            [caseModPath("case_pub")]: [],
            [caseModPath("case_pubcrate")]: [],
            [caseModPath("case_inline")]: [],
            "src/features/case_path/mod.rs": [],
            "src/features/case_cfg_path/mod.rs": [],
            "src/features/case_include/mod.rs": [],
            "src/features/case_use/mod.rs": [],
            "src/features/case_call/mod.rs": [],
            "src/features/case_private/mod.rs": [],
            "src/features/case_ghost/mod.rs": [],
            "src/features/case_alias/mod.rs": [],
            "src/features/case_nested/mod.rs": [],
            "src/features/case_pub_use/mod.rs": [],
            "src/features/case_ghost_feature/mod.rs": [],
            "src/features/case_glob_features/mod.rs": [],
            "src/features/case_glob_feature/mod.rs": [],
            "src/features/case_super/mod.rs": [],
            "src/features/case_super_sub/mod.rs": [],
            "src/features/case_super_sub/sub.rs": [],
            "src/features/case_app/mod.rs": [],
            "src/shared/neg_run.rs": [],
            "src/shared/neg_root.rs": [],
          };
          const violatingFiles = Object.keys(expected).filter(
            (file) => file !== "src/features/case_super_sub/mod.rs",
          );
          const ctx = context(dir, "strict");
          for (const mode of ["strict", "adoption"] as const) {
            ctx.mode = mode;
            const result = scanContext(ctx);
            for (const file of violatingFiles) {
              expect(
                result.counts.get(file)?.get(boundaryRule),
                `${mode} ${file}`,
              ).toBe(1);
            }
            expect(
              result.counts
                .get("src/features/case_super_sub/mod.rs")
                ?.get(boundaryRule),
            ).toBeUndefined();
            expect(result.counts.has("src/features/example_b/mod.rs")).toBe(
              false,
            );
            expect(result.counts.has("src/features/example_a/mod.rs")).toBe(
              false,
            );
            expect(
              result.counts.get("src/features/example_b.rs"),
            ).toBeUndefined();
            expect(result.counts.has("src/features/example_a.rs")).toBe(false);
            expect(result.counts.size).toBe(violatingFiles.length);
            for (const file of violatingFiles) {
              expect(
                result.diagnostics.filter(
                  (line) =>
                    line.startsWith(`${file}:`) &&
                    line.includes(`: ${boundaryRule}: `),
                ).length,
              ).toBe(1);
            }
          }
        },
      );
    },
  );

  test.each(["directory", "flat"] as const)(
    "accepts the lib crate prefix from Cargo.toml in the %s layout",
    (layout) => {
      withBoundaryChanges(
        layout,
        {
          "Cargo.toml":
            '[package]\nname = "app"\n[lib]\nname = """alias\\\r\n    lib"""\n',
          "src/features/case_aliaslib/mod.rs":
            "use aliaslib::features::example_b::core::format_greeting;\n",
        },
        (dir) => {
          for (const mode of ["strict", "adoption"] as const) {
            const result = scanRepo(dir, mode);
            expect(
              result.counts
                .get("src/features/case_aliaslib/mod.rs")
                ?.get(boundaryRule),
            ).toBe(1);
            expect(result.counts.size).toBe(1);
          }
        },
      );
    },
  );

  test.each(["directory", "flat"] as const)(
    "reports shared boundary violations including shared.rs in the %s layout",
    (layout) => {
      const changes: Record<string, string> = {
        "src/shared/neg_run.rs": "use crate::features::example_a::run;\n",
        "src/shared/neg_root.rs": "use crate::features::example_a;\n",
      };
      if (layout === "flat") {
        changes["src/shared.rs"] =
          "pub mod text;\nuse crate::features::example_a;\n";
      }
      withBoundaryChanges(layout, changes, (dir) => {
        const result = scanRepo(dir, "strict");
        expect(
          result.counts.get("src/shared/neg_run.rs")?.get(boundaryRule),
        ).toBe(1);
        expect(
          result.counts.get("src/shared/neg_root.rs")?.get(boundaryRule),
        ).toBe(1);
        if (layout === "flat") {
          expect(result.counts.get("src/shared.rs")?.get(boundaryRule)).toBe(1);
        }
      });
    },
  );

  test.each(["directory", "flat"] as const)(
    "ignores pub use inside inner blocks when collecting feature exports in the %s layout",
    (layout) => {
      const base = boundaryLayout(layout);
      const exampleBRoot =
        layout === "flat"
          ? "src/features/example_b.rs"
          : "src/features/example_b/mod.rs";
      const leaker =
        layout === "flat"
          ? "src/features/case_leak.rs"
          : "src/features/case_leak/mod.rs";
      withBoundaryChanges(
        layout,
        {
          [exampleBRoot]: (base[exampleBRoot] ?? "").replace(
            "    fn works() {}",
            "    fn works() {}\n    pub use crate::features::example_b::core::format_greeting as leaked;",
          ),
          [leaker]: "use crate::features::example_b::leaked;\n",
        },
        (dir) => {
          const result = scanRepo(dir, "strict");
          expect(result.counts.get(leaker)?.get(boundaryRule)).toBe(1);
          expect(result.counts.size).toBe(1);
        },
      );
    },
  );
});

describe.concurrent(
  "rust symlinks and file scope",
  { timeout: 120_000 },
  () => {
    test("reports every symlink under src in strict scan and adoption init without reading targets", async () =>
      withRepo(
        {
          "mimeograph.json": rustConfig,
          "Cargo.toml": cargoToml,
          "src/main.rs": "fn main() {}\n",
          "src/features/target/mod.rs": "// nope\npub fn f() {}\n",
          "assets/target.txt": "// should not be read\nfn broken() {\n",
          "assets/dir/file.txt": "data\n",
        },
        async (repo) => {
          repo.link("src/link.rs", "../assets/target.txt");
          repo.link("src/linkdir", "../assets/dir");
          repo.link("src/broken.rs", "../missing.rs");
          repo.link("src/target", "../assets/dir");
          repo.link("lib/outside.rs", "../assets/target.txt");
          repo.link("lib/dirtarget", "../assets/dir");
          const strict = await repo.adoption("scan");
          expect(strict.status).toBe(1);
          expect(strict.text).toContain("src/link.rs:1: rs-symlink-in-src");
          expect(strict.text).toContain("src/linkdir:1: rs-symlink-in-src");
          expect(strict.text).toContain("src/broken.rs:1: rs-symlink-in-src");
          expect(strict.text).toContain("src/target:1: rs-symlink-in-src");
          expect(strict.text).toContain(
            "src/features/target/mod.rs:1: rs-no-comments",
          );
          expect(strict.text).not.toContain("lib/outside.rs");
          expect(strict.text).not.toContain("lib/dirtarget");
          expect(strict.text).not.toContain("rs-parse-error");
          const init = await repo.adoption("init");
          expect(init.status).toBe(0);
          const baseline = repo.baseline();
          for (const link of [
            "src/link.rs",
            "src/linkdir",
            "src/broken.rs",
            "src/target",
          ]) {
            expect(baseline[link]).toEqual({ [symlinkRule]: 1 });
          }
          expect(baseline["src/features/target/mod.rs"]).toEqual({
            "rs-no-comments": 1,
          });
          expect(baseline["lib/outside.rs"]).toBeUndefined();
          expect(baseline["lib/dirtarget"]).toBeUndefined();
        },
      ));

    test("ignored untracked files stay out of adoption while strict catches ignored links", async () =>
      withRepo(
        {
          ".gitignore":
            "node_modules\nsrc/ignored.rs\nsrc/ignored_link.rs\nsrc/linkdir_ignored\nsrc/tracked.rs\nsrc/tracked_link.rs\n",
          "mimeograph.json": rustConfig,
          "Cargo.toml": cargoToml,
          "src/main.rs": "fn main() {}\n",
          "tests/bad.rs": "// nope\npub fn f() {}\n",
          "assets/target.txt": "data\n",
          "assets/dir/file.txt": "data\n",
        },
        async (repo) => {
          repo.write({
            "src/ignored.rs": "// nope\npub fn f() {}\n",
            "src/tracked.rs": "// nope\npub fn f() {}\n",
          });
          repo.link("src/ignored_link.rs", "../assets/target.txt");
          repo.link("src/linkdir_ignored", "../assets/dir");
          repo.link("src/tracked_link.rs", "../assets/target.txt");
          repo.git("add", "-f", "src/tracked.rs", "src/tracked_link.rs");
          repo.commit("force add ignored files");
          const strict = await repo.adoption("scan");
          expect(strict.status).toBe(1);
          expect(strict.text).toContain("src/tracked.rs:1: rs-no-comments");
          expect(strict.text).toContain("tests/bad.rs:1: rs-no-comments");
          expect(strict.text).toContain(
            "src/tracked_link.rs:1: rs-symlink-in-src",
          );
          expect(strict.text).toContain(
            "src/ignored_link.rs:1: rs-symlink-in-src",
          );
          expect(strict.text).toContain(
            "src/linkdir_ignored:1: rs-symlink-in-src",
          );
          expect(strict.text).not.toContain("src/ignored.rs:1: rs-no-comments");
          const init = await repo.adoption("init");
          expect(init.status).toBe(0);
          expect(repo.baseline()).toEqual({
            "src/tracked.rs": { "rs-no-comments": 1 },
            "src/tracked_link.rs": { [symlinkRule]: 1 },
            "tests/bad.rs": { "rs-no-comments": 1 },
          });
        },
      ));

    test("a symlink at sourceRoot is a configuration error and Cargo.toml is required", async () =>
      withRepo(
        {
          "mimeograph.json": rustConfig,
          "Cargo.toml": cargoToml,
          "app_src/main.rs": "fn main() {}\n",
        },
        async (repo) => {
          repo.link("src", "app_src");
          const result = await repo.adoption("scan");
          expect(result.status).toBe(2);
          expect(result.text).toContain("symbolic link");
          withTree({}, {}, (dir) => {
            expect(() => scanRepo(dir)).toThrow(/Cargo\.toml/);
          });
        },
      ));

    test("a custom sourceRoot applies feature boundaries and symlink checks under it", async () =>
      withRepo(
        {
          "mimeograph.json": JSON.stringify({
            version: 1,
            sourceRoot: "app_src",
            packs: ["rust"],
          }),
          "Cargo.toml": cargoToml,
          "app_src/main.rs": "fn main() {}\n",
          "app_src/features/example_a/mod.rs": '#[path = "../x.rs"]\nmod x;\n',
          "assets/target.txt": "data\n",
        },
        async (repo) => {
          repo.link("app_src/link.rs", "../assets/target.txt");
          const strict = await repo.adoption("scan");
          expect(strict.status).toBe(1);
          expect(strict.text).toContain(
            "app_src/features/example_a/mod.rs:1: rs-feature-boundaries",
          );
          expect(strict.text).toContain("app_src/link.rs:1: rs-symlink-in-src");
          const init = await repo.adoption("init");
          expect(init.status).toBe(0);
          expect(repo.baseline()).toEqual({
            "app_src/features/example_a/mod.rs": { [boundaryRule]: 1 },
            "app_src/link.rs": { [symlinkRule]: 1 },
          });
        },
      ));
  },
);
