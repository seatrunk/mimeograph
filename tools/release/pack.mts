import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../../", import.meta.url));
const semverPattern = /^\d+\.\d+\.\d+$/;

interface Options {
  readonly version: string;
  readonly out: string;
  readonly binariesDir?: string;
}

interface PackageManifest {
  readonly version?: unknown;
}

interface Artifact {
  readonly name: string;
  readonly data: Buffer;
}

function compareNames(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function parseArgs(argv: readonly string[]): Options {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  let version: string | undefined;
  let out: string | undefined;
  let binariesDir: string | undefined;
  const accept = (
    flag: string,
    current: string | undefined,
    value: string,
    allowBlank: boolean,
  ): string => {
    if (current !== undefined) {
      throw new Error(`duplicate argument: ${flag}`);
    }
    if (!allowBlank && value.trim().length === 0) {
      throw new Error(`missing value for ${flag}`);
    }
    return value;
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--version" || arg === "--out" || arg === "--binaries-dir") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`missing value for ${arg}`);
      }
      index += 1;
      if (arg === "--version") {
        version = accept(arg, version, value, true);
      } else if (arg === "--out") {
        out = accept(arg, out, value, false);
      } else {
        binariesDir = accept(arg, binariesDir, value, false);
      }
      continue;
    }
    if (arg.startsWith("--version=")) {
      version = accept(
        "--version",
        version,
        arg.slice("--version=".length),
        true,
      );
      continue;
    }
    if (arg.startsWith("--out=")) {
      out = accept("--out", out, arg.slice("--out=".length), false);
      continue;
    }
    if (arg.startsWith("--binaries-dir=")) {
      binariesDir = accept(
        "--binaries-dir",
        binariesDir,
        arg.slice("--binaries-dir=".length),
        false,
      );
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (version === undefined || out === undefined) {
    throw new Error(
      "usage: pack.mts --version <X.Y.Z> --out <dir> [--binaries-dir <dir>]",
    );
  }
  if (binariesDir === undefined) {
    return { version, out };
  }
  return { version, out, binariesDir };
}

function readPackageVersion(): string {
  const parsed: unknown = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("package.json must be a JSON object");
  }
  const manifest = parsed as PackageManifest;
  if (typeof manifest.version !== "string") {
    throw new Error("package.json must declare a string version");
  }
  return manifest.version;
}

function readCargoVersion(): string {
  const content = readFileSync(join(root, "cli/Cargo.toml"), "utf8");
  let inPackage = false;
  const versions: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("[") && line.endsWith("]")) {
      inPackage = line === "[package]";
      continue;
    }
    if (!inPackage) {
      continue;
    }
    const match = /^version\s*=\s*"([^"]*)"(?:\s*#.*)?$/.exec(line);
    if (match !== null) {
      versions.push(match[1] ?? "");
    }
  }
  if (versions.length !== 1) {
    throw new Error(
      "cli/Cargo.toml must declare a single string version in [package]",
    );
  }
  return versions[0] ?? "";
}

function readBinariesDir(value: string, version: string): Artifact[] {
  const dir = resolve(process.cwd(), value);
  let info: ReturnType<typeof lstatSync>;
  try {
    info = lstatSync(dir);
  } catch (error) {
    throw new Error(`binaries directory does not exist: ${value}`, {
      cause: error,
    });
  }
  if (info.isSymbolicLink()) {
    throw new Error(`binaries directory must not be a symlink: ${value}`);
  }
  if (!info.isDirectory()) {
    throw new Error(`binaries path is not a directory: ${value}`);
  }
  const entries = readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => compareNames(a.name, b.name));
  if (entries.length === 0) {
    throw new Error(`binaries directory contains no regular files: ${value}`);
  }
  const sourceName = `mimeograph-${version}-source.tar.gz`;
  const artifacts: Artifact[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const entryInfo = lstatSync(full);
    if (entryInfo.isSymbolicLink()) {
      throw new Error(
        `binaries directory must not contain symlinks: ${entry.name}`,
      );
    }
    if (entryInfo.isDirectory()) {
      throw new Error(
        `binaries directory must not contain subdirectories: ${entry.name}`,
      );
    }
    if (!entryInfo.isFile()) {
      throw new Error(
        `binaries directory must contain only regular files: ${entry.name}`,
      );
    }
    if (entry.name === sourceName || entry.name === "SHA256SUMS.txt") {
      throw new Error(
        `binaries file collides with release artifact: ${entry.name}`,
      );
    }
    artifacts.push({ name: entry.name, data: readFileSync(full) });
  }
  return artifacts;
}

function runGitArchive(): Buffer {
  const result = spawnSync("git", ["archive", "--format=tar", "HEAD"], {
    cwd: root,
    encoding: "buffer",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error !== undefined) {
    throw new Error("could not run git archive", { cause: result.error });
  }
  if (result.status !== 0) {
    const detail = result.stderr.toString("utf8").trim();
    throw new Error(`git archive failed: ${detail}`);
  }
  return result.stdout;
}

function pack(options: Options): void {
  if (!semverPattern.test(options.version)) {
    throw new Error(`invalid version "${options.version}": expected X.Y.Z`);
  }
  const packageVersion = readPackageVersion();
  if (options.version !== packageVersion) {
    throw new Error(
      `version "${options.version}" does not match package.json version "${packageVersion}"`,
    );
  }
  const cargoVersion = readCargoVersion();
  if (options.version !== cargoVersion) {
    throw new Error(
      `version "${options.version}" does not match cli/Cargo.toml version "${cargoVersion}"`,
    );
  }
  const binaries =
    options.binariesDir === undefined
      ? []
      : readBinariesDir(options.binariesDir, options.version);
  const outDir = resolve(process.cwd(), options.out);
  mkdirSync(outDir, { recursive: true });
  const sourceName = `mimeograph-${options.version}-source.tar.gz`;
  const artifacts: Artifact[] = [
    { name: sourceName, data: gzipSync(runGitArchive()) },
    ...binaries,
  ];
  artifacts.sort((a, b) => compareNames(a.name, b.name));
  for (const artifact of artifacts) {
    writeFileSync(join(outDir, artifact.name), artifact.data);
  }
  const lines = artifacts.map((artifact) => {
    const digest = createHash("sha256").update(artifact.data).digest("hex");
    return `${digest}  ${artifact.name}`;
  });
  writeFileSync(join(outDir, "SHA256SUMS.txt"), `${lines.join("\n")}\n`);
}

function main(argv: readonly string[]): number {
  try {
    pack(parseArgs(argv));
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`release:pack: ${message}\n`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
