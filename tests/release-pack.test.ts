import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { extractReleaseNotes } from "../tools/release/notes.mts";

const root = fileURLToPath(new URL("../", import.meta.url));

interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

const pnpmEnv = {
  npm_config_manage_package_manager_versions: "false",
  npm_config_update_notifier: "false",
};

function run(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): CommandResult {
  const env = options.env ?? {};
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1", ...env },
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

function isAllowedAdoptionEntry(entry: string): boolean {
  return (
    entry === "sgconfig.yml" ||
    entry === "INSTALL.md" ||
    entry === "LICENSE" ||
    entry === "docs" ||
    entry === "docs/adoption.md" ||
    entry === "docs/limits.md" ||
    entry === "rules" ||
    entry.startsWith("rules/") ||
    entry === "tools" ||
    entry === "tools/adoption" ||
    entry.startsWith("tools/adoption/")
  );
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

describe("release packaging", { timeout: 60_000 }, () => {
  test("package.json declares version 0.1.0, stays private and exposes release:pack", () => {
    const manifest = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as {
      version?: unknown;
      private?: unknown;
      scripts?: Record<string, string>;
    };
    expect(manifest.version).toBe("0.1.0");
    expect(manifest.private).toBe(true);
    expect(manifest.scripts?.["release:pack"]).toBe(
      "node --disable-warning=ExperimentalWarning tools/release/pack.mts",
    );
  });

  test("pnpm release:pack builds deterministic archives with valid checksums", () => {
    withTempDir((dir) => {
      const outOne = join(dir, "one");
      const outTwo = join(dir, "two");
      const first = runPnpmPack("0.1.0", outOne);
      expect(first.status).toBe(0);
      const sourceName = "mimeograph-0.1.0-source.tar.gz";
      const adoptionName = "mimeograph-0.1.0-adoption.tar.gz";
      const sourcePath = join(outOne, sourceName);
      const adoptionPath = join(outOne, adoptionName);
      const sumsPath = join(outOne, "SHA256SUMS.txt");
      expect(existsSync(sourcePath)).toBe(true);
      expect(existsSync(adoptionPath)).toBe(true);
      expect(existsSync(sumsPath)).toBe(true);
      const adoptionHash = sha256(adoptionPath);
      const sourceHash = sha256(sourcePath);
      const sums = readFileSync(sumsPath, "utf8");
      expect(sums).toBe(
        `${adoptionHash}  ${adoptionName}\n${sourceHash}  ${sourceName}\n`,
      );
      const checksum = run("sha256sum", ["-c", "SHA256SUMS.txt"], {
        cwd: outOne,
      });
      expect(checksum.status).toBe(0);
      expect(checksum.stdout).toContain(`${adoptionName}: OK`);
      expect(checksum.stdout).toContain(`${sourceName}: OK`);
      const sourceEntries = tarEntries(sourcePath, outOne);
      const adoptionEntries = tarEntries(adoptionPath, outOne);
      expect(hasForbiddenSegment(sourceEntries, ".git")).toBe(false);
      expect(hasForbiddenSegment(sourceEntries, "node_modules")).toBe(false);
      expect(hasForbiddenSegment(adoptionEntries, ".git")).toBe(false);
      expect(hasForbiddenSegment(adoptionEntries, "node_modules")).toBe(false);
      const tracked = new Set(trackedFiles());
      for (const entry of sourceEntries) {
        expect(isTrackedOrDirectory(entry, tracked)).toBe(true);
      }
      for (const expected of [
        "package.json",
        "CHANGELOG.md",
        "templates/rust/Cargo.toml",
        "tools/release/pack.mts",
        "tests/release-pack.test.ts",
        ".github/workflows/release.yml",
      ]) {
        expect(sourceEntries).toContain(expected);
      }
      expect(adoptionEntries).toContain("sgconfig.yml");
      expect(adoptionEntries).toContain("INSTALL.md");
      expect(adoptionEntries).toContain("docs/adoption.md");
      expect(adoptionEntries).toContain("docs/limits.md");
      expect(adoptionEntries).toContain("LICENSE");
      expect(adoptionEntries).toContain("rules/core/no-comments.yml");
      expect(adoptionEntries).toContain("tools/adoption/cli.mts");
      expect(
        adoptionEntries.filter((entry) => !isAllowedAdoptionEntry(entry)),
      ).toEqual([]);
      const second = runPnpmPack("0.1.0", outTwo);
      expect(second.status).toBe(0);
      expect(readFileSync(join(outTwo, "SHA256SUMS.txt"), "utf8")).toBe(sums);
      expect(sha256(join(outTwo, sourceName))).toBe(sourceHash);
      expect(sha256(join(outTwo, adoptionName))).toBe(adoptionHash);
    });
  });

  test("pack script rejects invalid, mismatched and missing arguments", () => {
    withTempDir((dir) => {
      const invalid = runDirectPack(["--version", "0.1", "--out", dir]);
      expect(invalid.status).not.toBe(0);
      expect(invalid.stderr).toContain("invalid version");
      const prefixed = runDirectPack(["--version", "v0.1.0", "--out", dir]);
      expect(prefixed.status).not.toBe(0);
      expect(prefixed.stderr).toContain("invalid version");
      const mismatch = runDirectPack(["--version", "9.9.9", "--out", dir]);
      expect(mismatch.status).not.toBe(0);
      expect(mismatch.stderr).toContain("does not match package.json");
      const noVersion = runDirectPack(["--out", dir]);
      expect(noVersion.status).not.toBe(0);
      expect(noVersion.stderr).toContain("usage:");
      const noOut = runDirectPack(["--version", "0.1.0"]);
      expect(noOut.status).not.toBe(0);
      expect(noOut.stderr).toContain("usage:");
      const unknown = runDirectPack([
        "--version",
        "0.1.0",
        "--out",
        dir,
        "--bogus",
      ]);
      expect(unknown.status).not.toBe(0);
      expect(unknown.stderr).toContain("unknown argument");
    });
  });

  test("pack script rejects blank output and version arguments without writing files", () => {
    withTempDir((dir) => {
      const blankOutCases: readonly (readonly string[])[] = [
        ["--version", "0.1.0", "--out="],
        ["--version", "0.1.0", "--out", ""],
        ["--version", "0.1.0", "--out", "   "],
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
    });
  });

  test("extractReleaseNotes extracts the exact version section from CHANGELOG.md", () => {
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    const notes = extractReleaseNotes(changelog, "0.1.0");
    expect(notes.startsWith("Initial release of Mimeograph.")).toBe(true);
    expect(notes.startsWith("- ")).toBe(false);
    expect(notes.startsWith("## [")).toBe(false);
    expect(notes).not.toContain("- 2026-12-21");
    expect(notes).not.toContain("## [0.1.0]");
    expect(notes).toContain("### Added");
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

  test("release workflow is tag-gated, pinned, checks checksums and publishes only tags", () => {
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
    const verify = workflowJob(workflow, "verify");
    const publish = workflowJob(workflow, "publish");
    expect(verify).not.toBe("");
    expect(publish).not.toBe("");
    expect(verify).not.toContain("contents: write");
    const publishIf = /if:.*startsWith\(github\.ref,.*refs\/tags\/v/;
    expect(publish).toMatch(publishIf);
    expect(publish).toMatch(/permissions:\n      contents: write/);
    expect((workflow.match(/contents: write/g) ?? []).length).toBe(1);
    const usesLines = workflow
      .split("\n")
      .filter((line) => /^\s*(?:-\s+)?uses:/.test(line));
    expect(usesLines.length).toBeGreaterThan(0);
    for (const line of usesLines) {
      expect(line).toMatch(/uses:\s+\S+@[0-9a-f]{40}(?:\s+#.*)?$/);
    }
    const packageExpression = "require('./package.json').version";
    const versionCommand = `VERSION="$(node -p "${packageExpression}")"`;
    for (const job of [verify, publish]) {
      expect(job).toContain(versionCommand);
      expect(job).toContain('if [ "$GITHUB_REF_NAME" != "v$VERSION" ]');
      const checkAt = job.indexOf("pnpm check");
      const packAt = job.indexOf("pnpm release:pack");
      const checksumAt = job.indexOf("sha256sum -c SHA256SUMS.txt");
      expect(checkAt).toBeGreaterThan(-1);
      expect(packAt).toBeGreaterThan(checkAt);
      expect(checksumAt).toBeGreaterThan(packAt);
      expect(job).toContain("CHANGELOG.md");
      expect(job).toContain("tools/release/notes.mts");
    }
    expect(publish).toContain("gh release create");
    expect(publish).toContain("--notes-file");
    expect(publish).toContain("GH_TOKEN: ${{ github.token }}");
    expect(publish).toContain("mimeograph-$VERSION-source.tar.gz");
    expect(publish).toContain("mimeograph-$VERSION-adoption.tar.gz");
    expect(publish).toContain("SHA256SUMS.txt");
    expect(publish).toContain("refs/tags/v");
  });
});
