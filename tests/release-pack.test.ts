import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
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
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { extractReleaseNotes } from "../tools/release/notes.mts";

const root = fileURLToPath(new URL("../", import.meta.url));

interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

interface PathAFixture {
  readonly cwd: string;
  readonly target: string;
}

const pnpmEnv = {
  npm_config_manage_package_manager_versions: "false",
  npm_config_update_notifier: "false",
};

function run(
  command: string,
  args: readonly string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    unsetEnv?: readonly string[];
  } = {},
): CommandResult {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NO_COLOR: "1",
    ...options.env,
  };
  for (const key of options.unsetEnv ?? []) {
    delete env[key];
  }
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env,
  });
  if (result.error !== undefined) {
    throw new Error(`could not run ${command}: ${result.error.message}`, {
      cause: result.error,
    });
  }
  return {
    status: result.status ?? -1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function withTempDir<T>(body: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "release-pack-"));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runPnpmPack(version: string, outDir: string): CommandResult {
  const args = ["release:pack", "--", "--version", version, "--out", outDir];
  return run("pnpm", args, { env: pnpmEnv });
}

function runDirectPack(args: readonly string[], cwd?: string): CommandResult {
  const commandArgs = [
    "--disable-warning=ExperimentalWarning",
    join(root, "tools/release/pack.mts"),
    ...args,
  ];
  return run("node", commandArgs, { cwd: cwd ?? root, env: pnpmEnv });
}

function runDirectNotes(args: readonly string[], cwd?: string): CommandResult {
  const commandArgs = [
    "--disable-warning=ExperimentalWarning",
    join(root, "tools/release/notes.mts"),
    ...args,
  ];
  return run("node", commandArgs, { cwd: cwd ?? root, env: pnpmEnv });
}

function runPathAScript(cwd: string, target: string): CommandResult {
  return run("node", [join(root, "tools/install/path-a.mts")], {
    cwd,
    env: { TARGET: target, NAME: "demo-app" },
  });
}

function writePathAFixture(dir: string, install: string): PathAFixture {
  const cwd = join(dir, "repo");
  const target = join(dir, "target");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "INSTALL.md"), install);
  const templateWorkflow = readFileSync(
    join(root, "templates/typescript/.github/workflows/ci.yml"),
    "utf8",
  );
  const targetFiles: Record<string, string> = {
    "package.json": '{\n  "name": "mimeograph"\n}\n',
    "AGENTS.md": "# AGENTS.md (Mimeograph)\n\nRules.\n",
    "README.md": "# Mimeograph\n",
    ".github/workflows/ci.yml": "name: ci\n",
    "templates/typescript/.github/workflows/ci.yml": templateWorkflow,
  };
  for (const [path, content] of Object.entries(targetFiles)) {
    mkdirSync(join(target, path, ".."), { recursive: true });
    writeFileSync(join(target, path), content);
  }
  return { cwd, target };
}

function tarEntries(archive: string, cwd: string): string[] {
  const result = run("tar", ["-tzf", archive], { cwd });
  expect(result.status).toBe(0);
  return result.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.replace(/\/$/, ""));
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function trackedFiles(): string[] {
  const result = run("git", ["ls-tree", "-r", "--name-only", "HEAD"]);
  expect(result.status).toBe(0);
  return result.stdout.split("\n").filter((line) => line !== "");
}

function isTrackedOrDirectory(
  entry: string,
  tracked: ReadonlySet<string>,
): boolean {
  if (tracked.has(entry)) {
    return true;
  }
  const prefix = `${entry}/`;
  for (const file of tracked) {
    if (file.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

function hasForbiddenSegment(
  entries: readonly string[],
  segment: string,
): boolean {
  return entries.some((entry) => entry.split("/").includes(segment));
}

function workflowJob(workflow: string, name: string): string {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  if (start === -1) {
    return "";
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}[A-Za-z0-9_-]+:$/.test(line));
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join("\n");
}

function namedStepNames(job: string): string[] {
  const names: string[] = [];
  for (const line of job.split("\n")) {
    const match = /^\s+-\s+name:\s+(.+?)\s*$/.exec(line);
    const value = match?.[1];
    if (value !== undefined) {
      names.push(value);
    }
  }
  return names;
}

function workflowStep(job: string, name: string): string {
  const lines = job.split("\n");
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  if (start === -1) {
    return "";
  }
  const startMatch = /^(\s*)-\s+/.exec(lines[start] ?? "");
  const indent = (startMatch?.[1] ?? "").length;
  const block: string[] = [lines[start] ?? ""];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() !== "") {
      const leading = (/^(\s*)/.exec(line)?.[1] ?? "").length;
      if (leading <= indent) {
        break;
      }
    }
    block.push(line);
  }
  return block.join("\n");
}

function repositoryWorkflowFiles(): string[] {
  const files: string[] = [];
  const collect = (dir: string) => {
    if (!existsSync(dir)) {
      return;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && /\.ya?ml$/.test(entry.name)) {
        files.push(join(dir, entry.name));
      }
    }
  };
  collect(join(root, ".github/workflows"));
  const walkTemplates = (dir: string, insideWorkflows: boolean) => {
    if (!existsSync(dir)) {
      return;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        const workflowsDir =
          entry.name === "workflows" && basename(dir) === ".github";
        walkTemplates(full, insideWorkflows || workflowsDir);
      } else if (
        entry.isFile() &&
        insideWorkflows &&
        /\.ya?ml$/.test(entry.name)
      ) {
        files.push(full);
      }
    }
  };
  walkTemplates(join(root, "templates"), false);
  return files.sort();
}

function checkoutBlocks(lines: readonly string[]): string[] {
  const blocks: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const start = /^(\s*)-\s+/.exec(lines[index] ?? "");
    if (start === null) {
      continue;
    }
    const indent = (start[1] ?? "").length;
    let end = index + 1;
    while (end < lines.length) {
      const candidate = lines[end] ?? "";
      if (candidate.trim() !== "") {
        const leading = (/^(\s*)/.exec(candidate)?.[1] ?? "").length;
        if (leading <= indent) {
          break;
        }
      }
      end += 1;
    }
    const block = lines.slice(index, end).join("\n");
    if (/^\s*(?:-\s+)?uses:\s+actions\/checkout@/m.test(block)) {
      blocks.push(block);
    }
  }
  return blocks;
}

function validateWorkflow(content: string): string[] {
  const violations: string[] = [];
  const lines = content.split("\n");
  const permissionsAt = lines.findIndex((line) =>
    /^permissions:\s*$/.test(line),
  );
  let permissionsValid = false;
  if (permissionsAt !== -1) {
    const directPermission =
      /^\s+[a-z][a-z0-9-]*:\s+(?:read|write|none)(?:\s+#.*)?\s*$/;
    let entryIndent: string | undefined;
    let entries = 0;
    let invalid = false;
    for (let index = permissionsAt + 1; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      if (line.trim() === "") {
        continue;
      }
      if (!/^\s/.test(line)) {
        break;
      }
      if (/^\s+#/.test(line)) {
        continue;
      }
      const indent = /^([ \t]+)/.exec(line)?.[1] ?? "";
      if (entryIndent === undefined) {
        entryIndent = indent;
      }
      if (!directPermission.test(line) || indent !== entryIndent) {
        invalid = true;
        continue;
      }
      entries += 1;
    }
    permissionsValid = entries > 0 && !invalid;
  }
  if (!permissionsValid) {
    violations.push("missing explicit top-level permissions");
  }
  if (/\bpull_request_target\b/.test(content)) {
    violations.push("pull_request_target is not allowed");
  }
  for (const line of lines) {
    if (
      /\buses\b/.test(line) &&
      !/^\s*(?:-\s+)?uses:\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}(?:\s+#.*)?\s*$/.test(
        line,
      )
    ) {
      violations.push(`unpinned action: ${line.trim()}`);
    }
  }
  for (const block of checkoutBlocks(lines)) {
    if (!/^\s+persist-credentials:\s*false(?:\s+#.*)?\s*$/m.test(block)) {
      violations.push("checkout without persist-credentials: false");
    }
  }
  return violations;
}

describe("release packaging", { timeout: 60_000 }, () => {
  test("package.json and cli/Cargo.toml declare 0.2.0, package stays private and exposes release:pack", () => {
    const manifest = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as {
      version?: unknown;
      private?: unknown;
      scripts?: Record<string, string>;
    };
    expect(manifest.version).toBe("0.2.0");
    expect(manifest.private).toBe(true);
    expect(manifest.scripts?.["release:pack"]).toBe(
      "node --disable-warning=ExperimentalWarning tools/release/pack.mts",
    );
    const cargo = readFileSync(join(root, "cli/Cargo.toml"), "utf8");
    expect(cargo).toMatch(
      /^\[package\][\s\S]*?^version\s*=\s*"0\.2\.0"(?:\s*#.*)?$/m,
    );
  });

  test("pnpm release:pack builds a deterministic source archive without binaries", () => {
    withTempDir((dir) => {
      const outOne = join(dir, "one");
      const outTwo = join(dir, "two");
      const first = runPnpmPack("0.2.0", outOne);
      expect(first.status).toBe(0);
      const sourceName = "mimeograph-0.2.0-source.tar.gz";
      const sourcePath = join(outOne, sourceName);
      const sumsPath = join(outOne, "SHA256SUMS.txt");
      expect(existsSync(sourcePath)).toBe(true);
      expect(existsSync(sumsPath)).toBe(true);
      expect(readdirSync(outOne).sort()).toEqual(
        ["SHA256SUMS.txt", sourceName].sort(),
      );
      expect(readdirSync(outOne)).not.toContain(
        "mimeograph-0.2.0-adoption.tar.gz",
      );
      const sourceHash = sha256(sourcePath);
      const sums = readFileSync(sumsPath, "utf8");
      expect(sums).toBe(`${sourceHash}  ${sourceName}\n`);
      const checksum = run("sha256sum", ["-c", "SHA256SUMS.txt"], {
        cwd: outOne,
      });
      expect(checksum.status).toBe(0);
      expect(checksum.stdout).toContain(`${sourceName}: OK`);
      const sourceEntries = tarEntries(sourcePath, outOne);
      expect(hasForbiddenSegment(sourceEntries, ".git")).toBe(false);
      expect(hasForbiddenSegment(sourceEntries, "node_modules")).toBe(false);
      const tracked = new Set(trackedFiles());
      for (const entry of sourceEntries) {
        expect(isTrackedOrDirectory(entry, tracked)).toBe(true);
      }
      for (const expected of [
        "package.json",
        "CHANGELOG.md",
        "cli/Cargo.toml",
        "templates/rust/Cargo.toml",
        "tools/release/pack.mts",
        "tests/release-pack.test.ts",
        ".github/workflows/release.yml",
      ]) {
        expect(sourceEntries).toContain(expected);
      }
      const second = runPnpmPack("0.2.0", outTwo);
      expect(second.status).toBe(0);
      expect(readFileSync(join(outTwo, "SHA256SUMS.txt"), "utf8")).toBe(sums);
      expect(sha256(join(outTwo, sourceName))).toBe(sourceHash);
    });
  });

  test("pack script copies binaries-dir files and writes sorted checksums", () => {
    withTempDir((dir) => {
      const binaries = join(dir, "binaries");
      mkdirSync(binaries);
      const files: Record<string, string> = {
        "mimeograph-0.2.0-x86_64-unknown-linux-gnu.tar.gz":
          "linux-binary-archive",
        "mimeograph-0.2.0-aarch64-apple-darwin.tar.gz": "macos-binary-archive",
        "mimeograph-0.2.0-x86_64-pc-windows-msvc.zip": "windows-binary-archive",
      };
      for (const [name, content] of Object.entries(files)) {
        writeFileSync(join(binaries, name), content);
      }
      const sourceName = "mimeograph-0.2.0-source.tar.gz";
      const expectedOrder = [
        "mimeograph-0.2.0-aarch64-apple-darwin.tar.gz",
        sourceName,
        "mimeograph-0.2.0-x86_64-pc-windows-msvc.zip",
        "mimeograph-0.2.0-x86_64-unknown-linux-gnu.tar.gz",
      ];
      const outDir = join(dir, "out");
      const result = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        outDir,
        "--binaries-dir",
        binaries,
      ]);
      expect(result.status).toBe(0);
      expect(
        readdirSync(outDir)
          .filter((name) => name !== "SHA256SUMS.txt")
          .sort(),
      ).toEqual([...expectedOrder].sort());
      for (const [name, content] of Object.entries(files)) {
        expect(readFileSync(join(outDir, name), "utf8")).toBe(content);
      }
      const lines = expectedOrder.map(
        (name) => `${sha256(join(outDir, name))}  ${name}`,
      );
      const sums = readFileSync(join(outDir, "SHA256SUMS.txt"), "utf8");
      expect(sums).toBe(`${lines.join("\n")}\n`);
      const checksum = run("sha256sum", ["-c", "SHA256SUMS.txt"], {
        cwd: outDir,
      });
      expect(checksum.status).toBe(0);
      for (const name of expectedOrder) {
        expect(checksum.stdout).toContain(`${name}: OK`);
      }
      const outEquals = join(dir, "equals");
      const second = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        outEquals,
        `--binaries-dir=${binaries}`,
      ]);
      expect(second.status).toBe(0);
      expect(readFileSync(join(outEquals, "SHA256SUMS.txt"), "utf8")).toBe(
        sums,
      );
      expect(sha256(join(outEquals, sourceName))).toBe(
        sha256(join(outDir, sourceName)),
      );
    });
  });

  test("pack script rejects invalid, mismatched and missing arguments", () => {
    withTempDir((dir) => {
      const valid = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        join(dir, "valid"),
      ]);
      expect(valid.status).toBe(0);
      const invalid = runDirectPack(["--version", "0.1", "--out", dir]);
      expect(invalid.status).not.toBe(0);
      expect(invalid.stderr).toContain("invalid version");
      const prefixed = runDirectPack(["--version", "v0.2.0", "--out", dir]);
      expect(prefixed.status).not.toBe(0);
      expect(prefixed.stderr).toContain("invalid version");
      const mismatch = runDirectPack(["--version", "9.9.9", "--out", dir]);
      expect(mismatch.status).not.toBe(0);
      expect(mismatch.stderr).toContain("does not match package.json");
      const noVersion = runDirectPack(["--out", dir]);
      expect(noVersion.status).not.toBe(0);
      expect(noVersion.stderr).toContain("usage:");
      const noOut = runDirectPack(["--version", "0.2.0"]);
      expect(noOut.status).not.toBe(0);
      expect(noOut.stderr).toContain("usage:");
      const unknown = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        dir,
        "--bogus",
      ]);
      expect(unknown.status).not.toBe(0);
      expect(unknown.stderr).toContain("unknown argument");
    });
  });

  test("pack script rejects version divergence from cli/Cargo.toml", () => {
    withTempDir((dir) => {
      const toolDir = join(dir, "tools/release");
      mkdirSync(toolDir, { recursive: true });
      writeFileSync(
        join(toolDir, "pack.mts"),
        readFileSync(join(root, "tools/release/pack.mts"), "utf8"),
      );
      writeFileSync(join(dir, "package.json"), '{"version":"0.2.0"}\n');
      mkdirSync(join(dir, "cli"), { recursive: true });
      writeFileSync(
        join(dir, "cli/Cargo.toml"),
        '[package]\nname = "mimeograph"\nversion = "0.1.0"\n',
      );
      const outDir = join(dir, "out");
      const result = run(
        "node",
        [
          "--disable-warning=ExperimentalWarning",
          join(toolDir, "pack.mts"),
          "--version",
          "0.2.0",
          "--out",
          outDir,
        ],
        { cwd: dir, env: pnpmEnv },
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("does not match cli/Cargo.toml");
      expect(existsSync(outDir)).toBe(false);
    });
  });

  test("pack script requires a single version in the [package] table", () => {
    withTempDir((dir) => {
      const cases: readonly (readonly [string, string])[] = [
        [
          "missing",
          '[package]\nname = "mimeograph"\n\n[dependencies]\nversion = "0.2.0"\n',
        ],
        [
          "duplicate",
          '[package]\nname = "mimeograph"\nversion = "0.2.0"\nversion = "0.2.0"\n',
        ],
      ];
      for (const [name, cargo] of cases) {
        const caseDir = join(dir, name);
        const toolDir = join(caseDir, "tools/release");
        mkdirSync(toolDir, { recursive: true });
        writeFileSync(
          join(toolDir, "pack.mts"),
          readFileSync(join(root, "tools/release/pack.mts"), "utf8"),
        );
        writeFileSync(join(caseDir, "package.json"), '{"version":"0.2.0"}\n');
        mkdirSync(join(caseDir, "cli"), { recursive: true });
        writeFileSync(join(caseDir, "cli/Cargo.toml"), cargo);
        const outDir = join(caseDir, "out");
        const result = run(
          "node",
          [
            "--disable-warning=ExperimentalWarning",
            join(toolDir, "pack.mts"),
            "--version",
            "0.2.0",
            "--out",
            outDir,
          ],
          { cwd: caseDir, env: pnpmEnv },
        );
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("single string version in [package]");
        expect(existsSync(outDir)).toBe(false);
      }
    });
  });

  test("pack script rejects blank output, version and binaries-dir arguments without writing files", () => {
    withTempDir((dir) => {
      const blankOutCases: readonly (readonly string[])[] = [
        ["--version", "0.2.0", "--out="],
        ["--version", "0.2.0", "--out", ""],
        ["--version", "0.2.0", "--out", "   "],
      ];
      for (const args of blankOutCases) {
        const result = runDirectPack(args, dir);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("missing value for --out");
        expect(readdirSync(dir)).toEqual([]);
      }
      const emptyVersion = runDirectPack(["--version=", "--out", "."], dir);
      expect(emptyVersion.status).not.toBe(0);
      expect(emptyVersion.stderr).toContain("invalid version");
      expect(readdirSync(dir)).toEqual([]);
      const blankBinaryCases: readonly (readonly string[])[] = [
        ["--version", "0.2.0", "--out", join(dir, "out1"), "--binaries-dir="],
        [
          "--version",
          "0.2.0",
          "--out",
          join(dir, "out2"),
          "--binaries-dir",
          "",
        ],
        [
          "--version",
          "0.2.0",
          "--out",
          join(dir, "out3"),
          "--binaries-dir",
          "   ",
        ],
        ["--version", "0.2.0", "--out", join(dir, "out4"), "--binaries-dir"],
      ];
      for (const args of blankBinaryCases) {
        const result = runDirectPack(args, dir);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("missing value for --binaries-dir");
        expect(readdirSync(dir)).toEqual([]);
      }
      const binaries = join(dir, "binaries");
      mkdirSync(binaries);
      writeFileSync(join(binaries, "extra.bin"), "extra");
      const duplicate = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        join(dir, "duplicate"),
        "--binaries-dir",
        binaries,
        "--binaries-dir",
        binaries,
      ]);
      expect(duplicate.status).not.toBe(0);
      expect(duplicate.stderr).toContain("duplicate argument: --binaries-dir");
      expect(existsSync(join(dir, "duplicate"))).toBe(false);
    });
  });

  test("pack script rejects invalid binaries directories and collisions", () => {
    withTempDir((dir) => {
      const missingOut = join(dir, "missing-out");
      const missing = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        missingOut,
        "--binaries-dir",
        join(dir, "missing"),
      ]);
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toContain("does not exist");
      expect(existsSync(missingOut)).toBe(false);
      const notDirPath = join(dir, "not-dir");
      writeFileSync(notDirPath, "not a directory");
      const notDirOut = join(dir, "not-dir-out");
      const notDir = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        notDirOut,
        "--binaries-dir",
        notDirPath,
      ]);
      expect(notDir.status).not.toBe(0);
      expect(notDir.stderr).toContain("not a directory");
      expect(existsSync(notDirOut)).toBe(false);
      const emptyDir = join(dir, "empty");
      mkdirSync(emptyDir);
      const emptyOut = join(dir, "empty-out");
      const empty = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        emptyOut,
        "--binaries-dir",
        emptyDir,
      ]);
      expect(empty.status).not.toBe(0);
      expect(empty.stderr).toContain("no regular files");
      expect(existsSync(emptyOut)).toBe(false);
      const subdir = join(dir, "subdir");
      mkdirSync(subdir);
      writeFileSync(join(subdir, "file.bin"), "file");
      mkdirSync(join(subdir, "nested"));
      const subdirOut = join(dir, "subdir-out");
      const withSubdir = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        subdirOut,
        "--binaries-dir",
        subdir,
      ]);
      expect(withSubdir.status).not.toBe(0);
      expect(withSubdir.stderr).toContain("subdirectories");
      expect(existsSync(subdirOut)).toBe(false);
      const symlinkDir = join(dir, "symlink");
      mkdirSync(symlinkDir);
      writeFileSync(join(symlinkDir, "target.bin"), "target");
      symlinkSync(join(symlinkDir, "target.bin"), join(symlinkDir, "link.bin"));
      const symlinkOut = join(dir, "symlink-out");
      const withSymlink = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        symlinkOut,
        "--binaries-dir",
        symlinkDir,
      ]);
      expect(withSymlink.status).not.toBe(0);
      expect(withSymlink.stderr).toContain("symlinks");
      expect(existsSync(symlinkOut)).toBe(false);
      const collisionSource = join(dir, "collision-source");
      mkdirSync(collisionSource);
      writeFileSync(
        join(collisionSource, "mimeograph-0.2.0-source.tar.gz"),
        "collision",
      );
      const collisionSourceOut = join(dir, "collision-source-out");
      const collidesWithSource = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        collisionSourceOut,
        "--binaries-dir",
        collisionSource,
      ]);
      expect(collidesWithSource.status).not.toBe(0);
      expect(collidesWithSource.stderr).toContain("collides");
      expect(existsSync(collisionSourceOut)).toBe(false);
      const collisionSums = join(dir, "collision-sums");
      mkdirSync(collisionSums);
      writeFileSync(join(collisionSums, "SHA256SUMS.txt"), "collision");
      const collisionSumsOut = join(dir, "collision-sums-out");
      const collidesWithSums = runDirectPack([
        "--version",
        "0.2.0",
        "--out",
        collisionSumsOut,
        "--binaries-dir",
        collisionSums,
      ]);
      expect(collidesWithSums.status).not.toBe(0);
      expect(collidesWithSums.stderr).toContain("collides");
      expect(existsSync(collisionSumsOut)).toBe(false);
    });
  });

  test("extractReleaseNotes extracts the exact version section from CHANGELOG.md", () => {
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    const notes = extractReleaseNotes(changelog, "0.2.0");
    expect(notes.startsWith("Mimeograph 0.2.0")).toBe(true);
    expect(notes.startsWith("- ")).toBe(false);
    expect(notes.startsWith("## [")).toBe(false);
    expect(notes).not.toContain("## [0.2.0]");
    expect(notes).not.toContain("2026-12-22");
    expect(notes).toContain("### Added");
    expect(notes).toContain("ty 1.5.0");
    expect(notes).toContain("x86_64-pc-windows-msvc");
    expect(notes).not.toContain("## [0.1.0]");
    expect(notes).not.toContain("Initial release of Mimeograph");
  });

  test("extractReleaseNotes handles CRLF, multiple sections and inline headings", () => {
    const fixture = [
      "# Changelog",
      "",
      "Mentions ## [0.2.0] - 2026-12-21 in prose.",
      "  ## [0.2.0] - 2026-12-21",
      "",
      "## [0.2.0] - 2026-12-21",
      "",
      "Second release body.",
      "",
      "## [0.1.0] - 2026-12-21",
      "",
      "- First bullet.",
      "- Second bullet.",
      "",
    ].join("\r\n");
    expect(extractReleaseNotes(fixture, "0.2.0")).toBe("Second release body.");
    expect(extractReleaseNotes(fixture, "0.1.0")).toBe(
      "- First bullet.\r\n- Second bullet.",
    );
  });

  test("extractReleaseNotes rejects missing, non-anchored and empty sections", () => {
    const inlineOnly = "Intro ## [0.1.0] - 2026-12-21\n\nBody\n";
    expect(() => extractReleaseNotes(inlineOnly, "0.1.0")).toThrow(
      "CHANGELOG.md has no section for 0.1.0",
    );
    const indentedOnly = "  ## [0.1.0] - 2026-12-21\n\nBody\n";
    expect(() => extractReleaseNotes(indentedOnly, "0.1.0")).toThrow(
      "CHANGELOG.md has no section for 0.1.0",
    );
    const missing = "## [0.2.0] - 2026-12-21\n\nBody\n";
    expect(() => extractReleaseNotes(missing, "0.1.0")).toThrow(
      "CHANGELOG.md has no section for 0.1.0",
    );
    const empty =
      "## [0.1.0] - 2026-12-21\n\n## [0.2.0] - 2026-12-21\n\nBody\n";
    expect(() => extractReleaseNotes(empty, "0.1.0")).toThrow(
      "CHANGELOG.md section for 0.1.0 is empty",
    );
  });

  test("extractReleaseNotes rejects adjacent headings and EOF headings without body", () => {
    const adjacentLf =
      "## [0.1.0] - 2026-12-21\n## [0.2.0] - 2026-12-21\n\nBody\n";
    expect(() => extractReleaseNotes(adjacentLf, "0.1.0")).toThrow(
      "CHANGELOG.md section for 0.1.0 is empty",
    );
    const adjacentCrlf =
      "## [0.1.0] - 2026-12-21\r\n## [0.2.0] - 2026-12-21\r\n\r\nBody\r\n";
    expect(() => extractReleaseNotes(adjacentCrlf, "0.1.0")).toThrow(
      "CHANGELOG.md section for 0.1.0 is empty",
    );
    const headingAtEof = "## [0.1.0] - 2026-12-21";
    expect(() => extractReleaseNotes(headingAtEof, "0.1.0")).toThrow(
      "CHANGELOG.md section for 0.1.0 is empty",
    );
  });

  test("notes CLI writes extracted notes and rejects invalid invocation", () => {
    withTempDir((dir) => {
      const changelogPath = join(dir, "CHANGELOG.md");
      const notesPath = join(dir, "notes.md");
      writeFileSync(
        changelogPath,
        "## [0.1.0] - 2026-12-21\r\n\r\nFirst line.\r\n- bullet.\r\n",
      );
      const ok = runDirectNotes(
        [
          "--version",
          "0.1.0",
          "--changelog",
          changelogPath,
          "--out",
          notesPath,
        ],
        dir,
      );
      expect(ok.status).toBe(0);
      expect(readFileSync(notesPath, "utf8")).toBe(
        "First line.\r\n- bullet.\n",
      );
      const missingVersion = runDirectNotes(
        ["--changelog", changelogPath, "--out", join(dir, "missing.md")],
        dir,
      );
      expect(missingVersion.status).not.toBe(0);
      expect(existsSync(join(dir, "missing.md"))).toBe(false);
      const blankOut = runDirectNotes(
        ["--version", "0.1.0", "--changelog", changelogPath, "--out="],
        dir,
      );
      expect(blankOut.status).not.toBe(0);
      expect(readdirSync(dir).sort()).toEqual(["CHANGELOG.md", "notes.md"]);
    });
  });

  test("release workflow builds four native targets, verifies checksums and publishes tags only", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/release.yml"),
      "utf8",
    );
    const jobsAt = workflow.indexOf("\njobs:");
    expect(jobsAt).toBeGreaterThan(-1);
    const header = workflow.slice(0, jobsAt);
    expect(header).toMatch(
      /push:\n\s+tags:\n\s+-\s+["']?v\[0-9\]\+\.\[0-9\]\+\.\[0-9\]\+["']?/,
    );
    expect(header).toContain("workflow_dispatch:");
    expect(header).toMatch(/permissions:\n  contents: read/);
    expect(header).not.toContain("contents: write");
    const build = workflowJob(workflow, "build-binaries");
    const verify = workflowJob(workflow, "verify");
    const publish = workflowJob(workflow, "publish");
    expect(build).not.toBe("");
    expect(verify).not.toBe("");
    expect(publish).not.toBe("");
    expect(build).not.toContain("contents: write");
    expect(verify).not.toContain("contents: write");
    expect(verify).toContain("needs: build-binaries");
    expect(publish).toMatch(/if:.*startsWith\(github\.ref,.*refs\/tags\/v/);
    expect(publish).toContain("github.event_name == 'push'");
    expect(publish).toContain("needs: [build-binaries, verify]");
    for (const job of [build, verify, publish]) {
      expect(job).toContain("bash tools/release/resolve-version.sh");
    }
    expect(
      (workflow.match(/bash tools\/release\/resolve-version\.sh/g) ?? [])
        .length,
    ).toBe(3);
    expect(workflow).not.toContain("CARGO_VERSION=");
    expect((workflow.match(/contents: write/g) ?? []).length).toBe(1);
    expect(publish).toMatch(/permissions:\n      contents: write/);
    const targets: readonly (readonly [string, string, string, string])[] = [
      ["x86_64-unknown-linux-gnu", "ubuntu-latest", "tar.gz", "mimeograph"],
      ["aarch64-unknown-linux-gnu", "ubuntu-24.04-arm", "tar.gz", "mimeograph"],
      ["aarch64-apple-darwin", "macos-15", "tar.gz", "mimeograph"],
      ["x86_64-pc-windows-msvc", "windows-latest", "zip", "mimeograph.exe"],
    ];
    for (const [target, os, ext, bin] of targets) {
      expect(build).toContain(`target: ${target}`);
      expect(build).toContain(`os: ${os}`);
      expect(build).toContain(`ext: ${ext}`);
      expect(build).toContain(`bin: ${bin}`);
      expect(publish).toContain(`mimeograph-$VERSION-${target}.${ext}`);
    }
    expect(build).toContain("rustc --version");
    expect(build).toContain("1.99.1");
    expect(build).toContain("cargo build --release --locked");
    expect(build).toContain("./cli/target/release/${{ matrix.bin }} --version");
    expect(build).toContain("mimeograph $VERSION");
    expect(build).toContain("unexpected version output");
    expect(build).toContain("tar -czf");
    expect(build).toContain("Compress-Archive");
    expect(build).toContain("shell: bash");
    expect(build).toContain("shell: pwsh");
    expect(build).toContain("if-no-files-found: error");
    const expectedPins = [
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
      "pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115",
      "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
      "actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0",
      "actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5",
      "actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8",
    ] as const;
    for (const pin of expectedPins) {
      expect(workflow).toContain(`uses: ${pin}`);
    }
    const usesLines = workflow
      .split("\n")
      .filter((line) => /^\s*(?:-\s+)?uses:/.test(line));
    expect(usesLines.length).toBeGreaterThan(0);
    for (const line of usesLines) {
      expect(line).toMatch(/uses:\s+\S+@[0-9a-f]{40}(?:\s+#.*)?$/);
    }
    expect(verify).toContain("pattern: mimeograph-binary-*");
    expect(verify).toContain("merge-multiple: true");
    expect(verify).toContain("pnpm install --frozen-lockfile");
    expect(verify).toContain("pnpm check");
    expect(verify).toContain("--binaries-dir");
    expect(verify).toContain("sha256sum -c SHA256SUMS.txt");
    expect(verify).toContain("release-notes.md");
    expect(verify).toContain("CHANGELOG.md");
    expect(verify).toContain("tools/release/notes.mts");
    const checkAt = verify.indexOf("pnpm check");
    const packAt = verify.indexOf("pnpm release:pack");
    const checksumAt = verify.indexOf("sha256sum -c SHA256SUMS.txt");
    expect(checkAt).toBeGreaterThan(-1);
    expect(packAt).toBeGreaterThan(checkAt);
    expect(checksumAt).toBeGreaterThan(packAt);
    expect(verify).toContain("name: release-bundle");
    expect(verify).toContain("if-no-files-found: error");
    expect(publish).toContain("release-bundle");
    expect(publish).toContain("sha256sum -c SHA256SUMS.txt");
    expect(publish).toContain(
      "permissions:\n      contents: write\n      id-token: write\n      attestations: write",
    );
    expect(publish).toContain(
      "actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8",
    );
    expect((workflow.match(/id-token: write/g) ?? []).length).toBe(1);
    expect((workflow.match(/attestations: write/g) ?? []).length).toBe(1);
    expect(build).not.toContain("id-token: write");
    expect(verify).not.toContain("id-token: write");
    expect(build).not.toContain("attestations: write");
    expect(verify).not.toContain("attestations: write");
    for (const file of [
      "mimeograph-${{ env.VERSION }}-source.tar.gz",
      "mimeograph-${{ env.VERSION }}-x86_64-unknown-linux-gnu.tar.gz",
      "mimeograph-${{ env.VERSION }}-aarch64-unknown-linux-gnu.tar.gz",
      "mimeograph-${{ env.VERSION }}-aarch64-apple-darwin.tar.gz",
      "mimeograph-${{ env.VERSION }}-x86_64-pc-windows-msvc.zip",
      "SHA256SUMS.txt",
    ]) {
      expect(publish).toContain(file);
    }
    const publishChecksumAt = publish.indexOf("sha256sum -c SHA256SUMS.txt");
    const attestAt = publish.indexOf("actions/attest-build-provenance@");
    const releaseAt = publish.indexOf("gh release create");
    expect(attestAt).toBeGreaterThan(publishChecksumAt);
    expect(attestAt).toBeLessThan(releaseAt);
    expect(publish).toContain("gh release create");
    expect(publish).toContain("--notes-file");
    expect(publish).toContain("GH_TOKEN: ${{ github.token }}");
    expect(publish).toContain("mimeograph-$VERSION-source.tar.gz");
    expect(publish).toContain("SHA256SUMS.txt");
    expect(workflow).not.toContain("adoption.tar.gz");
  });

  test("resolve-version script validates versions without tags and with matching tags", () => {
    withTempDir((dir) => {
      const script = join(root, "tools/release/resolve-version.sh");
      const cargoPath = join(dir, "cli/Cargo.toml");
      mkdirSync(join(dir, "cli"), { recursive: true });
      const runScript = (options: {
        packageManifest?: string;
        cargoToml?: string;
        ref?: string;
        refName?: string;
      }) => {
        writeFileSync(
          join(dir, "package.json"),
          options.packageManifest ?? '{"version":"0.2.0"}\n',
        );
        writeFileSync(
          cargoPath,
          options.cargoToml ??
            '[package]\nname = "mimeograph"\nversion = "0.2.0"\n',
        );
        const envFile = join(dir, "github-env");
        writeFileSync(envFile, "");
        const result = run("bash", [script], {
          cwd: dir,
          env: {
            GITHUB_ENV: envFile,
            GITHUB_REF: options.ref ?? "refs/heads/main",
            GITHUB_REF_NAME: options.refName ?? "main",
          },
        });
        return { ...result, envFile };
      };
      const branch = runScript({});
      expect(branch.status).toBe(0);
      expect(branch.stdout.trim()).toBe("0.2.0");
      expect(readFileSync(branch.envFile, "utf8")).toBe("VERSION=0.2.0\n");
      const tagged = runScript({
        ref: "refs/tags/v0.2.0",
        refName: "v0.2.0",
      });
      expect(tagged.status).toBe(0);
      expect(readFileSync(tagged.envFile, "utf8")).toBe("VERSION=0.2.0\n");
      expect(readFileSync(script, "utf8")).toContain("package.json");
      expect(readFileSync(script, "utf8")).toContain("cli/Cargo.toml");
    });
  });

  test("resolve-version script rejects non-SemVer, mismatched Cargo and mismatched tag", () => {
    withTempDir((dir) => {
      const script = join(root, "tools/release/resolve-version.sh");
      const cargoPath = join(dir, "cli/Cargo.toml");
      mkdirSync(join(dir, "cli"), { recursive: true });
      const runScript = (options: {
        packageManifest: string;
        cargoToml: string;
        ref: string;
        refName: string;
      }) => {
        writeFileSync(join(dir, "package.json"), options.packageManifest);
        writeFileSync(cargoPath, options.cargoToml);
        const envFile = join(dir, "github-env");
        writeFileSync(envFile, "");
        const result = run("bash", [script], {
          cwd: dir,
          env: {
            GITHUB_ENV: envFile,
            GITHUB_REF: options.ref,
            GITHUB_REF_NAME: options.refName,
          },
        });
        return { ...result, envFile };
      };
      const nonSemver = runScript({
        packageManifest: '{"version":"0.1"}\n',
        cargoToml: '[package]\nname = "mimeograph"\nversion = "0.1"\n',
        ref: "refs/heads/main",
        refName: "main",
      });
      expect(nonSemver.status).not.toBe(0);
      expect(nonSemver.stderr).toContain(
        "package.json version is not SemVer: 0.1",
      );
      expect(readFileSync(nonSemver.envFile, "utf8")).toBe("");
      const mismatch = runScript({
        packageManifest: '{"version":"0.2.0"}\n',
        cargoToml: '[package]\nname = "mimeograph"\nversion = "0.1.0"\n',
        ref: "refs/heads/main",
        refName: "main",
      });
      expect(mismatch.status).not.toBe(0);
      expect(mismatch.stderr).toContain(
        "package.json version 0.2.0 does not match cli/Cargo.toml version 0.1.0",
      );
      expect(readFileSync(mismatch.envFile, "utf8")).toBe("");
      const tag = runScript({
        packageManifest: '{"version":"0.2.0"}\n',
        cargoToml: '[package]\nname = "mimeograph"\nversion = "0.2.0"\n',
        ref: "refs/tags/v0.3.0",
        refName: "v0.3.0",
      });
      expect(tag.status).not.toBe(0);
      expect(tag.stderr).toContain(
        "tag v0.3.0 does not match v0.2.0 from package.json",
      );
      expect(readFileSync(tag.envFile, "utf8")).toBe("");
    });
  });

  test("resolve-version script rejects missing and empty GITHUB_ENV after version checks and writes VERSION when set", () => {
    withTempDir((dir) => {
      const script = join(root, "tools/release/resolve-version.sh");
      const cargoPath = join(dir, "cli/Cargo.toml");
      mkdirSync(join(dir, "cli"), { recursive: true });
      const envFile = join(dir, "github-env");
      writeFileSync(envFile, "");
      const runScript = (options: {
        packageManifest?: string;
        cargoToml?: string;
        ref?: string;
        refName?: string;
        githubEnv: string | null;
      }) => {
        writeFileSync(
          join(dir, "package.json"),
          options.packageManifest ?? '{"version":"0.2.0"}\n',
        );
        writeFileSync(
          cargoPath,
          options.cargoToml ??
            '[package]\nname = "mimeograph"\nversion = "0.2.0"\n',
        );
        const env: NodeJS.ProcessEnv = {
          GITHUB_REF: options.ref ?? "refs/heads/main",
          GITHUB_REF_NAME: options.refName ?? "main",
        };
        if (options.githubEnv !== null) {
          env.GITHUB_ENV = options.githubEnv;
        }
        return run("bash", [script], {
          cwd: dir,
          env,
          unsetEnv: options.githubEnv === null ? ["GITHUB_ENV"] : [],
        });
      };
      const missing = runScript({ githubEnv: null });
      expect(missing.status).toBe(1);
      expect(missing.stdout).toBe("");
      expect(missing.stderr).toContain("GITHUB_ENV");
      const empty = runScript({ githubEnv: "" });
      expect(empty.status).toBe(1);
      expect(empty.stdout).toBe("");
      expect(empty.stderr).toContain("GITHUB_ENV");
      expect(readFileSync(envFile, "utf8")).toBe("");
      const success = runScript({ githubEnv: envFile });
      expect(success.status).toBe(0);
      expect(success.stdout).toBe("0.2.0\n");
      expect(readFileSync(envFile, "utf8")).toBe("VERSION=0.2.0\n");
      const errors: readonly {
        options: {
          packageManifest: string;
          cargoToml: string;
          ref?: string;
          refName?: string;
        };
        message: string;
      }[] = [
        {
          options: {
            packageManifest: '{"version":"0.1"}\n',
            cargoToml: '[package]\nname = "mimeograph"\nversion = "0.1"\n',
          },
          message: "package.json version is not SemVer: 0.1",
        },
        {
          options: {
            packageManifest: '{"version":"0.2.0"}\n',
            cargoToml: '[package]\nname = "mimeograph"\nversion = "0.1.0"\n',
          },
          message:
            "package.json version 0.2.0 does not match cli/Cargo.toml version 0.1.0",
        },
        {
          options: {
            packageManifest: '{"version":"0.2.0"}\n',
            cargoToml: '[package]\nname = "mimeograph"\nversion = "0.2.0"\n',
            ref: "refs/tags/v0.3.0",
            refName: "v0.3.0",
          },
          message: "tag v0.3.0 does not match v0.2.0 from package.json",
        },
      ];
      for (const githubEnv of [null, ""] as const) {
        for (const error of errors) {
          const result = runScript({ ...error.options, githubEnv });
          expect(result.status).toBe(1);
          expect(result.stdout).toBe("");
          expect(result.stderr).toContain(error.message);
          expect(result.stderr).not.toContain("GITHUB_ENV");
        }
      }
    });
  });

  test("repository and template workflows pin actions, declare permissions, disable persisted credentials and avoid pull_request_target", () => {
    const files = repositoryWorkflowFiles();
    const relativePaths = files.map((file) =>
      relative(root, file).split(sep).join("/"),
    );
    expect(relativePaths).toContain(".github/workflows/ci.yml");
    expect(relativePaths).toContain(".github/workflows/release.yml");
    expect(relativePaths).toContain(".github/workflows/prova-vermelho.yml");
    expect(relativePaths).toContain(
      "templates/typescript/.github/workflows/ci.yml",
    );
    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const violation of validateWorkflow(content)) {
        violations.push(
          `${relative(root, file).split(sep).join("/")}: ${violation}`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  test("workflow lock rejects mutable action tags", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "actions/checkout@v7",
    );
    expect(mutated).not.toBe(workflow);
    expect(
      validateWorkflow(mutated).some((violation) =>
        violation.startsWith("unpinned action:"),
      ),
    ).toBe(true);
  });

  test("workflow lock rejects short action SHAs", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "actions/checkout@3d3c42e5aac5",
    );
    expect(mutated).not.toBe(workflow);
    expect(
      validateWorkflow(mutated).some((violation) =>
        violation.startsWith("unpinned action:"),
      ),
    ).toBe(true);
  });

  test("workflow lock rejects checkout steps without persist-credentials disabled", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "          persist-credentials: false\n",
      "",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toContain(
      "checkout without persist-credentials: false",
    );
  });

  test("workflow lock rejects pull_request_target", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/prova-vermelho.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "  pull_request:\n",
      "  pull_request_target:\n",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toContain(
      "pull_request_target is not allowed",
    );
  });

  test("workflow lock rejects flow-style uses maps", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7",
      "      - { uses: a/b@v1 }",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      "unpinned action: - { uses: a/b@v1 }",
    ]);
  });

  test("workflow lock rejects uses with a space before the colon", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
      "        uses : a/b@v1",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      "unpinned action: uses : a/b@v1",
    ]);
  });

  test("workflow lock rejects quoted uses keys", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
      '        "uses": a/b@v1',
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      'unpinned action: "uses": a/b@v1',
    ]);
  });

  test("workflow lock rejects the word uses in names", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "      - name: Check Rust toolchain",
      "      - name: uses Check Rust toolchain",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      "unpinned action: - name: uses Check Rust toolchain",
    ]);
  });

  test("workflow lock rejects the word uses in run commands", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "      - run: pnpm check",
      "      - run: echo uses",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      "unpinned action: - run: echo uses",
    ]);
  });

  test("workflow lock rejects the word uses in comments", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = `${workflow}\n# uses\n`;
    expect(validateWorkflow(mutated)).toEqual(["unpinned action: # uses"]);
  });

  test("workflow lock rejects empty top-level permissions before a blank line and another key", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "permissions:\n  contents: read\n",
      "permissions:\n",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      "missing explicit top-level permissions",
    ]);
  });

  test("workflow lock rejects flow-style empty permissions", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "permissions:\n  contents: read\n",
      "permissions: {}\n",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      "missing explicit top-level permissions",
    ]);
  });

  test("workflow lock rejects flow-style top-level permissions", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "permissions:\n  contents: read\n",
      "permissions: { contents: read }\n",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      "missing explicit top-level permissions",
    ]);
  });

  test("workflow lock rejects permissions write-all", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "permissions:\n  contents: read\n",
      "permissions: write-all\n",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      "missing explicit top-level permissions",
    ]);
  });

  test("workflow lock rejects permissions read-all", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(validateWorkflow(workflow)).toEqual([]);
    const mutated = workflow.replace(
      "permissions:\n  contents: read\n",
      "permissions: read-all\n",
    );
    expect(mutated).not.toBe(workflow);
    expect(validateWorkflow(mutated)).toEqual([
      "missing explicit top-level permissions",
    ]);
  });

  test("typescript template workflow downloads and verifies the release binary before pnpm check", () => {
    const workflow = readFileSync(
      join(root, "templates/typescript/.github/workflows/ci.yml"),
      "utf8",
    );
    expect(workflow).toMatch(
      /on:\n  push:\n    branches: \[main\]\n  pull_request:\n/,
    );
    expect(workflow).toContain("permissions:\n  contents: read\n");
    const check = workflowJob(workflow, "check");
    expect(check).not.toBe("");
    expect(check).toContain("runs-on: ubuntu-latest");
    expect(check).toContain(
      "https://github.com/seatrunk/mimeograph/releases/download/v0.2.0",
    );
    expect(check).toContain("mimeograph-0.2.0-x86_64-unknown-linux-gnu.tar.gz");
    expect(check).toContain("SHA256SUMS.txt");
    expect(check).toContain(
      'grep -Eq "^[0-9a-f]{64}  ${archive}\\$" SHA256SUMS.txt',
    );
    expect(check).toContain("missing checksum for $archive in SHA256SUMS.txt");
    expect(check).toContain("sha256sum -c SHA256SUMS.txt --ignore-missing");
    const checksumAt = check.indexOf("sha256sum -c SHA256SUMS.txt");
    const extractAt = check.indexOf('tar -xzf "$archive"');
    expect(checksumAt).toBeGreaterThan(-1);
    expect(extractAt).toBeGreaterThan(checksumAt);
    expect(check).toContain('echo "$bin" >> "$GITHUB_PATH"');
    expect(check).toContain(
      "uses: pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115",
    );
    expect(check).toContain(
      "uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
    );
    expect(check).toContain("node-version-file: .nvmrc");
    expect(check).toContain("pnpm install --frozen-lockfile");
    expect(check).toContain("pnpm check");
    expect(check).not.toContain("cli/");
  });

  test("ci typescript-template job runs Path A from INSTALL.md and the template download step", () => {
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );
    const job = workflowJob(workflow, "typescript-template");
    expect(job).not.toBe("");
    expect(job).toContain("needs: cli-rust");
    expect(job).toContain("git archive HEAD");
    expect(job).toContain("INSTALL.md");
    expect(job).toContain("templates/typescript/.github/workflows/ci.yml");
    expect(job).toContain("pnpm install --frozen-lockfile");
    expect(job).toContain("pnpm check");
    expect(job).not.toContain("releases/download/v0.2.0");
    expect(job).not.toContain("rm -rf cli templates rules tools");
    expect(job).toContain(
      'bash -eo pipefail "$RUNNER_TEMP/install-mimeograph.sh"',
    );
    expect(namedStepNames(job)).toEqual([
      "Assemble the TypeScript template project",
      "Run Path A from INSTALL.md",
      "Install dependencies",
      "Check",
      "Run the template CI download step",
    ]);
    const pathAStep = workflowStep(job, "Run Path A from INSTALL.md");
    expect(pathAStep).not.toBe("");
    expect(pathAStep).toMatch(
      /(?:^|\n)\s*node tools\/install\/path-a\.mts(?:\n|$)/,
    );
    expect(pathAStep).toContain('TARGET="$TYPESCRIPT_TEMPLATE_DIR"');
    expect(pathAStep).toContain('NAME="demo-app"');
    expect(pathAStep).toContain("export TARGET NAME");
    expect(pathAStep).not.toContain("guard-ok");
    expect(workflow).not.toContain("guard-ok");
  });

  test("Path A install script strips and renames a fresh template copy", async () => {
    await import("../tools/install/path-a.mts");
    withTempDir((dir) => {
      const install = readFileSync(join(root, "INSTALL.md"), "utf8");
      const { cwd, target } = writePathAFixture(dir, install);
      const result = runPathAScript(cwd, target);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(readFileSync(join(target, "README.md"), "utf8")).toBe(
        "# demo-app\n\nBuilt on the Mimeograph cage. Run `pnpm check` before every commit; CI runs the same command. Rules for agents are in [AGENTS.md](./AGENTS.md).\n",
      );
      expect(
        JSON.parse(readFileSync(join(target, "package.json"), "utf8")),
      ).toEqual({ name: "demo-app" });
      expect(readFileSync(join(target, "AGENTS.md"), "utf8")).toBe(
        "# AGENTS.md\n\nRules.\n",
      );
      expect(existsSync(join(cwd, "README.md"))).toBe(false);
    });
  });

  test("Path A install script fails when the Step 5 check output diverges", () => {
    withTempDir((dir) => {
      const install = readFileSync(join(root, "INSTALL.md"), "utf8").replace(
        "head -1 README.md",
        "printf '# wrong-name\\n'",
      );
      const { cwd, target } = writePathAFixture(dir, install);
      const result = runPathAScript(cwd, target);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("step 5 check");
      expect(result.stderr).toContain("unexpected output");
    });
  });

  test("Path A install script fails when the Step 6 check output diverges", () => {
    withTempDir((dir) => {
      const install = readFileSync(join(root, "INSTALL.md"), "utf8").replace(
        "head -1 AGENTS.md",
        "printf '# wrong-agents\\n'",
      );
      const { cwd, target } = writePathAFixture(dir, install);
      const result = runPathAScript(cwd, target);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("step 6 check");
      expect(result.stderr).toContain("unexpected output");
    });
  });

  test("Path A install script fails when a required INSTALL.md block is missing", () => {
    withTempDir((dir) => {
      const install = readFileSync(join(root, "INSTALL.md"), "utf8").replace(
        /```md\n[\s\S]*?```\n/,
        "",
      );
      const { cwd, target } = writePathAFixture(dir, install);
      const result = runPathAScript(cwd, target);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("step 5 readme");
      expect(result.stderr).toContain("missing md block");
    });
  });
});
