import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../../", import.meta.url));
const semverPattern = /^\d+\.\d+\.\d+$/;
const adoptionPaths = [
  "sgconfig.yml",
  "rules",
  "tools/adoption",
  "INSTALL.md",
  "docs/adoption.md",
  "docs/limits.md",
  "LICENSE",
];

interface Options {
  readonly version: string;
  readonly out: string;
}

interface PackageManifest {
  readonly version?: unknown;
}

function parseArgs(argv: readonly string[]): Options {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  let version: string | undefined;
  let out: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--version" || arg === "--out") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`missing value for ${arg}`);
      }
      index += 1;
      if (arg === "--version") {
        if (version !== undefined) {
          throw new Error("duplicate argument: --version");
        }
        version = value;
      } else {
        if (out !== undefined) {
          throw new Error("duplicate argument: --out");
        }
        if (value.trim().length === 0) {
          throw new Error("missing value for --out");
        }
        out = value;
      }
      continue;
    }
    if (arg.startsWith("--version=")) {
      if (version !== undefined) {
        throw new Error("duplicate argument: --version");
      }
      version = arg.slice("--version=".length);
      continue;
    }
    if (arg.startsWith("--out=")) {
      if (out !== undefined) {
        throw new Error("duplicate argument: --out");
      }
      const value = arg.slice("--out=".length);
      if (value.trim().length === 0) {
        throw new Error("missing value for --out");
      }
      out = value;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (version === undefined || out === undefined) {
    throw new Error("usage: pack.mts --version <X.Y.Z> --out <dir>");
  }
  return { version, out };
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

function runGitArchive(paths: readonly string[]): Buffer {
  const args = ["archive", "--format=tar", "HEAD"];
  if (paths.length > 0) {
    args.push("--", ...paths);
  }
  const result = spawnSync("git", args, {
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
  const outDir = resolve(process.cwd(), options.out);
  mkdirSync(outDir, { recursive: true });
  const sourceName = `mimeograph-${options.version}-source.tar.gz`;
  const adoptionName = `mimeograph-${options.version}-adoption.tar.gz`;
  const sourceData = gzipSync(runGitArchive([]));
  const adoptionData = gzipSync(runGitArchive(adoptionPaths));
  writeFileSync(join(outDir, sourceName), sourceData);
  writeFileSync(join(outDir, adoptionName), adoptionData);
  const artifacts = [
    { name: adoptionName, data: adoptionData },
    { name: sourceName, data: sourceData },
  ];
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
