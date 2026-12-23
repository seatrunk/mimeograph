import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));

function section(title: string, hashes = "###"): string {
  const text = readFileSync(join(root, "INSTALL.md"), "utf8");
  const start = text.indexOf(`\n${hashes} ${title}`);
  if (start === -1) {
    throw new Error(`INSTALL.md has no section ${title}`);
  }
  const rest = text.slice(start + 1 + hashes.length + 1);
  const end = rest.search(/\n##+ /);
  return end === -1 ? rest : rest.slice(0, end);
}

function shBlocks(body: string): string[] {
  return [...body.matchAll(/```sh\n([\s\S]*?)```/g)].map(
    (match) => match[1] ?? "",
  );
}

function blockAfter(body: string, marker: string): string {
  const at = body.indexOf(marker);
  if (at === -1) {
    throw new Error(`no ${marker} in section`);
  }
  const block = shBlocks(body.slice(at))[0];
  if (block === undefined) {
    throw new Error(`no sh block after ${marker}`);
  }
  return block;
}

function mimeographBin(): string {
  return process.env.MIMEOGRAPH_BIN ?? "mimeograph";
}

function plainDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "install-doc-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

function repoWith(files: Record<string, string>, commit = true): string {
  const dir = plainDir(files);
  const env = {
    ...process.env,
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_AUTHOR_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "commit.gpgsign",
    GIT_CONFIG_VALUE_0: "false",
  };
  const git = (...args: string[]): void => {
    const result = spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env,
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    }
  };
  git("init", "-q", "-b", "main");
  if (commit) {
    git("add", "-A", "-f");
    git("commit", "-q", "-m", "base");
  }
  return dir;
}

function scriptEnv(extra: Record<string, string> = {}): Record<string, string> {
  const configured = process.env.MIMEOGRAPH_BIN;
  const binaryDir =
    configured !== undefined && configured !== ""
      ? dirname(configured)
      : undefined;
  const nodeBin = join(root, "node_modules", ".bin");
  const basePath = `${nodeBin}:${process.env.PATH ?? ""}`;
  return {
    PATH: binaryDir === undefined ? basePath : `${binaryDir}:${basePath}`,
    NO_COLOR: "1",
    ADOPTION_BASE: "",
    GITHUB_BASE_REF: "",
    ...extra,
  };
}

function toolPath(name: string): string {
  if (name === "node") {
    return process.execPath;
  }
  const result = spawnSync("sh", ["-c", `command -v ${name}`], {
    encoding: "utf8",
  });
  const found = result.stdout.trim();
  if (result.status !== 0 || found === "") {
    throw new Error(`tool not found: ${name}`);
  }
  return found;
}

function pathWith(
  tools: string[],
  baseDir: string = tmpdir(),
): { bin: string; cleanup: () => void } {
  const bin = mkdtempSync(join(baseDir, "install-doc-path-"));
  try {
    for (const name of new Set(["sh", "cat", ...tools])) {
      symlinkSync(toolPath(name), join(bin, name));
    }
  } catch (error) {
    rmSync(bin, { recursive: true, force: true });
    throw error;
  }
  return {
    bin,
    cleanup: () => rmSync(bin, { recursive: true, force: true }),
  };
}

function runBlock(
  block: string,
  target: string,
  extraEnv: Record<string, string> = {},
): { status: number; out: string; err: string } {
  const result = spawnSync("sh", ["-c", block], {
    cwd: tmpdir(),
    encoding: "utf8",
    env: {
      ...process.env,
      TARGET: target,
      NAME: "demo-app",
      ...scriptEnv(),
      ...extraEnv,
    },
  });
  return {
    status: result.status ?? -1,
    out: result.stdout,
    err: result.stderr,
  };
}

function localGitEnv(): { env: Record<string, string>; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "install-doc-git-"));
  const config = join(dir, "gitconfig");
  const url = new URL("../", import.meta.url).href;
  writeFileSync(
    config,
    `[url "${url}"]\n\tinsteadOf = https://github.com/seatrunk/mimeograph.git\n`,
  );
  return {
    env: { GIT_CONFIG_GLOBAL: config },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function firstJson(body: string): Record<string, unknown> {
  const match = /```json\n([\s\S]*?)```/.exec(body);
  if (match === null) {
    throw new Error("missing json block");
  }
  const parsed: unknown = JSON.parse(match[1] ?? "{}");
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("json block is not an object");
  }
  return parsed as Record<string, unknown>;
}

function runScan(dir: string): { status: number; text: string } {
  const result = spawnSync(mimeographBin(), ["scan"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      NO_COLOR: "1",
      ADOPTION_BASE: "",
      GITHUB_BASE_REF: "",
    },
  });
  return {
    status: result.status ?? -1,
    text: `${result.stdout}${result.stderr}`,
  };
}

describe("INSTALL.md release downloads and routing", () => {
  test("verifies the four prebuilt binaries, source archive and SHA256SUMS.txt", () => {
    const body = section("Verifying release downloads", "##");
    for (const name of [
      "mimeograph-<version>-x86_64-unknown-linux-gnu.tar.gz",
      "mimeograph-<version>-aarch64-unknown-linux-gnu.tar.gz",
      "mimeograph-<version>-aarch64-apple-darwin.tar.gz",
      "mimeograph-<version>-x86_64-pc-windows-msvc.zip",
      "mimeograph-<version>-source.tar.gz",
      "SHA256SUMS.txt",
    ]) {
      expect(body).toContain(name);
    }
    expect(body).toContain("sha256sum -c SHA256SUMS.txt");
    expect(body).toContain("mimeograph --version");
    expect(body).not.toContain("adoption.tar.gz");
  });

  test("routes Node and pnpm only to Path A and TypeScript Path B", () => {
    const step1 = section("Step 1.", "##");
    expect(step1).toContain("**A. New TypeScript project**");
    expect(step1).toContain("**C. New Python project**");
    expect(step1).toContain("it does not need Node or `pnpm`");
    const step2 = section("Step 2.", "##");
    expect(step2).toContain("git --version");
    expect(step2).toContain("mimeograph --version");
    expect(step2).toContain(
      "Path A, and Path B when the target repository is a TypeScript project",
    );
    expect(step2).toContain(
      "Paths C (Python), D (Go), E (Rust) and Path B in a Python, Go or Rust repository do not need Node or `pnpm`",
    );
    const cStart = step2.indexOf("Path C also requires");
    const dStart = step2.indexOf("Path D also requires");
    const eStart = step2.indexOf("Path E also requires");
    expect(cStart).toBeGreaterThanOrEqual(0);
    expect(dStart).toBeGreaterThan(cStart);
    expect(eStart).toBeGreaterThan(dStart);
    const cText = step2.slice(cStart, dStart);
    const dText = step2.slice(dStart, eStart);
    const eText = step2.slice(eStart);
    expect(cText).not.toMatch(/\bnode\b|\bpnpm\b/i);
    expect(dText).not.toMatch(/\bnode\b|\bpnpm\b/i);
    expect(eText).not.toMatch(/\bnode\b|\bpnpm\b/i);
    expect(cText).toContain("uv --version");
    expect(dText).toContain("go version");
    expect(eText).toContain("python3 --version");
    expect(eText).toContain("rustc --version");
  });

  test("has no legacy adoption tooling references", () => {
    const text = readFileSync(join(root, "INSTALL.md"), "utf8");
    for (const term of [
      "@ast-grep/cli",
      "sgconfig",
      "ast:test",
      "ast-grep test",
      "tools/adoption",
      "CI_RUNS_ON",
    ]) {
      expect(text, term).not.toContain(term);
    }
  });
});

describe("INSTALL.md Path A", () => {
  test("documents native steps and strips repository tooling without copying the cage", () => {
    const text = readFileSync(join(root, "INSTALL.md"), "utf8");
    const step3 = section("Step 3.", "##");
    expect(step3).toContain("$TARGET/package.json");
    expect(step3).not.toContain("sgconfig");
    const step4Check = blockAfter(section("Step 4.", "##"), "Check:");
    expect(step4Check).toContain('test -f "$TARGET/package.json"');
    expect(step4Check).toContain('test -f "$TARGET/AGENTS.md"');
    expect(step4Check).toContain('test -d "$TARGET/src"');
    const step5 = section("Step 5.", "##");
    const strip = blockAfter(step5, "The chain below");
    expect(strip).toContain("rm -rf cli templates rules tools");
    expect(strip).toContain(
      "cp templates/typescript/.github/workflows/ci.yml .github/workflows/ci.yml",
    );
    expect(strip).toContain(".github/workflows/release.yml");
    expect(strip).toContain("CHANGELOG.md");
    expect(strip).toContain("CONTRIBUTING.md");
    expect(strip).toContain("SECURITY.md");
    expect(strip).toContain(".github/PULL_REQUEST_TEMPLATE.md");
    const copyCiAt = strip.indexOf(
      "cp templates/typescript/.github/workflows/ci.yml .github/workflows/ci.yml",
    );
    const removeTemplatesAt = strip.indexOf("rm -rf cli templates rules tools");
    expect(copyCiAt).toBeGreaterThan(-1);
    expect(removeTemplatesAt).toBeGreaterThan(copyCiAt);
    expect(strip).toContain("tests/docs-consistency.test.ts");
    expect(strip).not.toContain("tools/adoption");
    expect(strip).not.toContain("sgconfig");
    const step5Check = blockAfter(step5, "Check:");
    expect(step5Check).toContain("test ! -e rules");
    expect(step5Check).toContain("test ! -e tools");
    expect(step5Check).toContain("test ! -e cli");
    expect(step5Check).toContain("test ! -e .github/workflows/release.yml");
    expect(step5Check).toContain("test ! -e CHANGELOG.md");
    expect(step5Check).toContain("test ! -e CONTRIBUTING.md");
    expect(step5Check).toContain("test ! -e SECURITY.md");
    expect(step5Check).toContain("test ! -e .github/PULL_REQUEST_TEMPLATE.md");
    expect(step5Check).toContain("test -f .github/workflows/ci.yml");
    expect(text).not.toContain("ci.yml copied unchanged");
    expect(text).not.toContain(
      "copies the template's `.github/workflows/ci.yml` unchanged",
    );
    const step6 = section("Step 6.", "##");
    expect(step6).toContain('grep -q \'"name": "mimeograph"\'');
    const step7 = section("Step 7.", "##");
    expect(step7).toContain("pnpm install --frozen-lockfile");
    expect(step7).toContain("does not install Mimeograph itself");
    const step8 = section("Step 8.", "##");
    expect(step8).toContain("pnpm check");
    expect(step8).toContain("`pnpm ast` runs `mimeograph scan`");
    expect(text).not.toContain("tools/adoption");
  });

  test("step 5 refuses a committed target and strips repository tooling from a fresh template", () => {
    const templateFiles: Record<string, string> = {
      "package.json": '{ "name": "mimeograph", "private": true }\n',
      "AGENTS.md": "# AGENTS.md (Mimeograph)\n",
      "README.md": "# Mimeograph\n",
      "INSTALL.md": "# INSTALL.md\n",
      LICENSE: "MIT\n",
      "docs/assets/logo-mark.svg": "<svg/>\n",
      "docs/assets/logo-wordmark.svg": "<svg/>\n",
      "docs/assets/orchestration-stack.svg": "<svg/>\n",
      "docs/assets/gate-pipeline.svg": "<svg/>\n",
      "docs/assets/adoption-ratchet.svg": "<svg/>\n",
      "docs/adoption.md": "# Adoption\n",
      "docs/limits.md": "# Limits\n",
      "docs/features/README.md": "# Feature Map\n",
      ".github/CODEOWNERS": "* @mar-galho\n",
      ".github/PULL_REQUEST_TEMPLATE.md": "## Summary\n",
      ".github/workflows/ci.yml": "name: ci\n",
      ".github/workflows/release.yml": "name: release\n",
      ".github/workflows/prova-vermelho.yml": "name: prova\n",
      "CHANGELOG.md": "# Changelog\n",
      "CONTRIBUTING.md": "# Contributing\n",
      "SECURITY.md": "# Security\n",
      "cli/Cargo.toml": "[package]\n",
      "rules/core/no-comments.yml": "id: no-comments\n",
      "tools/seed.mts": "export {};\n",
      "sgconfig.yml": "ruleDirs: []\n",
      "templates/rust/Cargo.toml": "[package]\n",
      "templates/typescript/.github/workflows/ci.yml": "name: project-ci\n",
      "tests/gate.test.ts": "export {};\n",
      "tests/adoption-unit.test.ts": "export {};\n",
      "tests/docs-consistency.test.ts": "export {};\n",
    };
    const step5 = (): string =>
      blockAfter(section("Step 5.", "##"), "The chain below");
    const committed = repoWith(templateFiles);
    try {
      const result = runBlock(step5(), committed);
      expect(result.status).not.toBe(0);
      expect(result.out).not.toContain("step5-ok");
      expect(result.err).toContain("already has commits");
      expect(existsSync(join(committed, "INSTALL.md"))).toBe(true);
      expect(existsSync(join(committed, "cli/Cargo.toml"))).toBe(true);
      expect(existsSync(join(committed, "rules/core/no-comments.yml"))).toBe(
        true,
      );
    } finally {
      rmSync(committed, { recursive: true, force: true });
    }
    const fresh = repoWith(templateFiles, false);
    try {
      const result = runBlock(step5(), fresh);
      expect(result.status).toBe(0);
      expect(result.out).toBe("step5-ok\n");
      for (const path of [
        "INSTALL.md",
        "docs/assets",
        ".github/CODEOWNERS",
        ".github/PULL_REQUEST_TEMPLATE.md",
        ".github/workflows/release.yml",
        "CHANGELOG.md",
        "CONTRIBUTING.md",
        "SECURITY.md",
        "cli",
        "templates",
        "rules",
        "tools",
        "sgconfig.yml",
        "tests/docs-consistency.test.ts",
        "tests/adoption-unit.test.ts",
      ]) {
        expect(existsSync(join(fresh, path)), path).toBe(false);
      }
      for (const path of [
        "README.md",
        "AGENTS.md",
        "LICENSE",
        "docs/adoption.md",
        "docs/features/README.md",
        ".github/workflows/ci.yml",
        ".github/workflows/prova-vermelho.yml",
        "tests/gate.test.ts",
      ]) {
        expect(existsSync(join(fresh, path)), path).toBe(true);
      }
      expect(
        readFileSync(join(fresh, ".github/workflows/ci.yml"), "utf8"),
      ).toBe("name: project-ci\n");
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  test("step 5 leaves the template untouched when the replacement workflow is missing", () => {
    const templateFiles: Record<string, string> = {
      "package.json": '{ "name": "mimeograph", "private": true }\n',
      "AGENTS.md": "# AGENTS.md (Mimeograph)\n",
      "README.md": "# Mimeograph\n",
      "INSTALL.md": "# INSTALL.md\n",
      LICENSE: "MIT\n",
      "docs/assets/logo-mark.svg": "<svg/>\n",
      "docs/adoption.md": "# Adoption\n",
      ".github/CODEOWNERS": "* @mar-galho\n",
      ".github/PULL_REQUEST_TEMPLATE.md": "## Summary\n",
      ".github/workflows/ci.yml": "name: ci\n",
      ".github/workflows/release.yml": "name: release\n",
      "CHANGELOG.md": "# Changelog\n",
      "cli/Cargo.toml": "[package]\n",
      "rules/core/no-comments.yml": "id: no-comments\n",
      "tools/seed.mts": "export {};\n",
      "templates/rust/Cargo.toml": "[package]\n",
      "tests/docs-consistency.test.ts": "export {};\n",
    };
    const fresh = repoWith(templateFiles, false);
    try {
      const result = runBlock(
        blockAfter(section("Step 5.", "##"), "The chain below"),
        fresh,
      );
      expect(result.status).not.toBe(0);
      expect(result.out).not.toContain("step5-ok");
      for (const [path, content] of Object.entries(templateFiles)) {
        expect(existsSync(join(fresh, path)), path).toBe(true);
        expect(readFileSync(join(fresh, path), "utf8"), path).toBe(content);
      }
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  test("step 5 fails on a non-empty docs/assets after partial changes and succeeds after moving the extra file", () => {
    const templateFiles: Record<string, string> = {
      "package.json": '{ "name": "mimeograph", "private": true }\n',
      "AGENTS.md": "# AGENTS.md (Mimeograph)\n",
      "README.md": "# Mimeograph\n",
      "INSTALL.md": "# INSTALL.md\n",
      LICENSE: "MIT\n",
      "docs/assets/logo-mark.svg": "<svg/>\n",
      "docs/assets/logo-wordmark.svg": "<svg/>\n",
      "docs/assets/orchestration-stack.svg": "<svg/>\n",
      "docs/assets/gate-pipeline.svg": "<svg/>\n",
      "docs/assets/adoption-ratchet.svg": "<svg/>\n",
      "docs/adoption.md": "# Adoption\n",
      "docs/limits.md": "# Limits\n",
      "docs/features/README.md": "# Feature Map\n",
      ".github/CODEOWNERS": "* @mar-galho\n",
      ".github/PULL_REQUEST_TEMPLATE.md": "## Summary\n",
      ".github/workflows/ci.yml": "name: ci\n",
      ".github/workflows/release.yml": "name: release\n",
      ".github/workflows/prova-vermelho.yml": "name: prova\n",
      "CHANGELOG.md": "# Changelog\n",
      "CONTRIBUTING.md": "# Contributing\n",
      "SECURITY.md": "# Security\n",
      "cli/Cargo.toml": "[package]\n",
      "rules/core/no-comments.yml": "id: no-comments\n",
      "tools/seed.mts": "export {};\n",
      "sgconfig.yml": "ruleDirs: []\n",
      "templates/rust/Cargo.toml": "[package]\n",
      "templates/typescript/.github/workflows/ci.yml": "name: project-ci\n",
      "tests/gate.test.ts": "export {};\n",
      "tests/docs-consistency.test.ts": "export {};\n",
    };
    const fresh = repoWith(templateFiles, false);
    const extra = join(fresh, "docs/assets/keep-me.txt");
    const ci = join(fresh, ".github/workflows/ci.yml");
    try {
      writeFileSync(extra, "keep\n");
      const strip = blockAfter(section("Step 5.", "##"), "The chain below");
      const failed = runBlock(strip, fresh);
      expect(failed.status).not.toBe(0);
      expect(failed.out).not.toContain("step5-ok");
      expect(failed.err).toContain("rmdir");
      expect(failed.err).toContain("docs/assets");
      expect(readFileSync(ci, "utf8")).toBe("name: project-ci\n");
      expect(existsSync(join(fresh, "INSTALL.md"))).toBe(false);
      expect(existsSync(join(fresh, "docs/assets/logo-mark.svg"))).toBe(false);
      expect(existsSync(join(fresh, ".github/CODEOWNERS"))).toBe(false);
      expect(readFileSync(extra, "utf8")).toBe("keep\n");
      for (const path of [
        ".github/workflows/release.yml",
        "CHANGELOG.md",
        "CONTRIBUTING.md",
        "SECURITY.md",
        ".github/PULL_REQUEST_TEMPLATE.md",
        "cli",
        "templates",
        "rules",
        "tools",
        "tests/docs-consistency.test.ts",
      ]) {
        expect(existsSync(join(fresh, path)), path).toBe(true);
      }
      const moved = join(fresh, "keep-me.txt");
      renameSync(extra, moved);
      const retried = runBlock(strip, fresh);
      expect(retried.status).toBe(0);
      expect(retried.err).toBe("");
      expect(retried.out).toBe("step5-ok\n");
      expect(readFileSync(moved, "utf8")).toBe("keep\n");
      for (const path of [
        "docs/assets",
        ".github/workflows/release.yml",
        "CHANGELOG.md",
        "CONTRIBUTING.md",
        "SECURITY.md",
        ".github/PULL_REQUEST_TEMPLATE.md",
        "cli",
        "templates",
        "rules",
        "tools",
        "sgconfig.yml",
        "tests/docs-consistency.test.ts",
      ]) {
        expect(existsSync(join(fresh, path)), path).toBe(false);
      }
      expect(readFileSync(ci, "utf8")).toBe("name: project-ci\n");
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  test("step 6 guard refuses a committed target and passes on a fresh copy", () => {
    const files: Record<string, string> = {
      "package.json": '{ "name": "mimeograph" }\n',
      "AGENTS.md": "# AGENTS.md (Mimeograph)\n",
    };
    const step6 = (): string =>
      blockAfter(section("Step 6.", "##"), "Run the guard first:");
    const committed = repoWith(files);
    try {
      const result = runBlock(step6(), committed);
      expect(result.status).not.toBe(0);
      expect(result.out).not.toContain("guard-ok");
      expect(result.err).toContain("already has commits");
    } finally {
      rmSync(committed, { recursive: true, force: true });
    }
    const fresh = repoWith(files, false);
    try {
      const result = runBlock(step6(), fresh);
      expect(result.status).toBe(0);
      expect(result.out).toBe("guard-ok\n");
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});

describe("INSTALL.md path B", () => {
  test("B1 prints only b1-done on a clean TypeScript repository", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
    });
    try {
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.out).toBe("b1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B1 flags a dirty tree", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
    });
    try {
      writeFileSync(join(dir, "stray.txt"), "x\n");
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.out).toBe("dirty-tree\nb1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B1 prints no-src-root when src is not a directory at the root", () => {
    const body = section("Step B1.");
    expect(body).toContain(
      "If the human moves the code into `src/` and commits, run step B1 again; do not move files for them.",
    );
    expect(body).toContain("do not move files and continue to B3");
    const dir = repoWith({ "package.json": "{}\n" });
    try {
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.out).toBe("no-src-root\nb1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B1 prints no-src-root when src is a regular file", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      src: "not a directory\n",
    });
    try {
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.status).toBe(0);
      expect(result.out).toBe("no-src-root\nb1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B1 detects Python, Go and Rust repositories without package.json", () => {
    const python = repoWith({
      "pyproject.toml": '[project]\nname = "app"\n',
      "src/app.py": "x = 1\n",
    });
    const go = repoWith({
      "go.mod": "module demo\n\ngo 1.27\n",
      "src/main.go": "package main\n",
    });
    const rust = repoWith({
      "Cargo.toml": '[package]\nname = "app"\n',
      "src/lib.rs": "pub fn probe() -> u8 { 42 }\n",
    });
    try {
      const pythonResult = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        python,
      );
      expect(pythonResult.out).toBe("no-package-json\npython-repo\nb1-done\n");
      const goResult = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        go,
      );
      expect(goResult.out).toBe("no-package-json\ngo-repo\nb1-done\n");
      const rustResult = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        rust,
      );
      expect(rustResult.out).toBe("no-package-json\nrust-repo\nb1-done\n");
    } finally {
      rmSync(python, { recursive: true, force: true });
      rmSync(go, { recursive: true, force: true });
      rmSync(rust, { recursive: true, force: true });
    }
  });

  test("B1 ignores tracked Python, Go and Rust files inside excluded directories", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
      "node_modules/lib/tool.py": "x = 1\n",
      "node_modules/pkg/x.go": "package pkg\n",
      "node_modules/lib/tool.rs": "pub fn tool() {}\n",
      ".venv/lib/tool.py": "x = 1\n",
      "target/debug/generated.rs": "pub fn generated() {}\n",
    });
    try {
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.status).toBe(0);
      expect(result.out).toBe("b1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B1 flags a repository with only a tracked .pyi file", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
      "src/pkg/__init__.pyi": "x: int\n",
    });
    try {
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.out).toBe("python-repo\nb1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B2 refuses an existing mimeograph.json", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
      "mimeograph.json": JSON.stringify({
        version: 1,
        sourceRoot: "src",
        packs: ["typescript"],
      }),
    });
    try {
      const result = runBlock(
        blockAfter(section("Step B2."), "**Skip if**"),
        dir,
      );
      expect(result.status).not.toBe(0);
      expect(result.err).toContain("already exists");
      const branch = spawnSync("git", ["branch", "--show-current"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(branch.stdout.trim()).toBe("main");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B3 documents native mimeograph.json without creating package.json", () => {
    const body = section("Step B3.");
    expect(body).toContain("mimeograph.json");
    expect(body).toContain("Em que pasta fica o código-fonte?");
    expect(body).toContain('"version": 1');
    expect(body).toContain('"sourceRoot"');
    expect(body).toContain('"packs"');
    expect(body).toContain("lib");
    expect(body).toContain('"packs": ["python"]');
    expect(body).toContain('"packs": ["go"]');
    expect(body).toContain('"packs": ["rust"]');
    expect(body).toContain("must not skip");
    expect(body).toContain("go-repo");
    expect(body).toContain("features/");
    expect(body).toContain("shared/");
    expect(body).toContain("cmd/");
    expect(body).toContain("limits only the boundary and symlink checks");
    expect(body).toContain("remain subject to the ratchet");
    expect(body).toContain(
      "Without `node` or `python3` the check prints the raw `mimeograph.json`; confirm that `version` is `1`, `sourceRoot` is the configured folder and `packs` includes the required pack.",
    );
    expect(body).toContain("go.mod");
    expect(body).toContain(
      "even when the code lives in `src/` and `package.json` already exists",
    );
    expect(body).toContain('"packs": ["typescript", "python"]');
    expect(body).toContain('"packs": ["typescript", "rust"]');
    expect(body).toContain("node_modules/");
    expect(body).toContain("target/");
    expect(body).toContain("git ls-files -co --exclude-standard");
    expect(body).not.toContain("B3b");
    const json = firstJson(body);
    expect(json.version).toBe(1);
    expect(json.sourceRoot).toBe("lib");
    expect(json.packs).toEqual(["typescript"]);
  });

  test("B3 Check block runs with node, with python3 only and with neither", () => {
    const block = blockAfter(section("Step B3."), "Check:");
    const missing = plainDir({});
    const missingPath = pathWith([]);
    try {
      const result = runBlock(block, missing, { PATH: missingPath.bin });
      expect(result.status).toBe(0);
      expect(result.out).toBe("defaults\n");
    } finally {
      missingPath.cleanup();
      rmSync(missing, { recursive: true, force: true });
    }
    const json = '{"version":1,"sourceRoot":"src","packs":["python"]}\n';
    const dir = plainDir({ "mimeograph.json": json });
    try {
      for (const tool of ["node", "python3"]) {
        const isolated = pathWith([tool]);
        try {
          const result = runBlock(block, dir, { PATH: isolated.bin });
          expect(result.status).toBe(0);
          expect(result.out).toBe("1\nsrc\npython\n");
        } finally {
          isolated.cleanup();
        }
      }
      const bare = pathWith([]);
      try {
        const result = runBlock(block, dir, { PATH: bare.bin });
        expect(result.status).toBe(0);
        expect(result.out).toBe(json);
      } finally {
        bare.cleanup();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pathWith removes its temporary directory, rethrows on a missing tool and detects a leaked directory", () => {
    const base = mkdtempSync(join(tmpdir(), "install-doc-path-test-"));
    const isPathDir = (name: string): boolean =>
      /^install-doc-path-[A-Za-z0-9]{6}$/.test(name);
    const pathDirs = (): Set<string> =>
      new Set(readdirSync(base).filter(isPathDir));
    try {
      const before = pathDirs();
      expect(before).toEqual(new Set());
      const missing = `missing-tool-${process.pid}`;
      expect(() => pathWith(["node", missing], base)).toThrow(
        `tool not found: ${missing}`,
      );
      expect(pathDirs()).toEqual(before);
      const leaked = mkdtempSync(join(base, "install-doc-path-"));
      try {
        expect(pathDirs()).not.toEqual(before);
      } finally {
        rmSync(leaked, { recursive: true, force: true });
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("B4 adds mimeograph scripts only to an existing package.json", () => {
    const body = section("Step B4.");
    expect(body).toContain(
      "Do not create or edit `package.json` in a Python, Go or Rust repository",
    );
    expect(body).toContain("No dependency is added");
    expect(body).toContain('"ast": "mimeograph scan"');
    expect(body).toContain('"adoption:init": "mimeograph init"');
    expect(body).toContain('"adoption:update": "mimeograph update"');
    expect(body).toContain('"check": "pnpm ast"');
    expect(body).not.toContain("@ast-grep/cli");
    expect(body).not.toContain("allowBuilds");
    expect(body).not.toContain("pnpm add");
    expect(body).not.toContain("pnpm install");
    expect(body).not.toContain("ast-grep test");
    expect(body).toContain("no-package-json");
    const nonTs = repoWith({
      "pyproject.toml": '[project]\nname = "app"\n',
      "src/app.py": "x = 1\n",
    });
    try {
      const check = runBlock(blockAfter(body, "Check:"), nonTs);
      expect(check.status).toBe(0);
      expect(check.out).toBe("no-package-json\n");
    } finally {
      rmSync(nonTs, { recursive: true, force: true });
    }
    const ts = repoWith({
      "package.json": JSON.stringify(
        {
          name: "demo",
          scripts: {
            ast: "mimeograph scan",
            "adoption:init": "mimeograph init",
            "adoption:update": "mimeograph update",
            check: "pnpm ast",
          },
        },
        null,
        2,
      ),
      "src/index.ts": "export {};\n",
    });
    try {
      const check = runBlock(blockAfter(body, "Check:"), ts);
      expect(check.status).toBe(0);
      expect(check.out).toBe(
        "ast = mimeograph scan\nadoption:init = mimeograph init\nadoption:update = mimeograph update\ncheck = pnpm ast\n",
      );
    } finally {
      rmSync(ts, { recursive: true, force: true });
    }
  });

  test("B4 skip rule and Path B text carry the native commands", () => {
    const b4 = section("Step B4.");
    const skip = b4.split("\n").find((line) => line.startsWith("**Skip if**"));
    expect(skip).toContain("no `$TARGET/package.json`");
    expect(skip).toContain("`pnpm ast`");
    expect(skip).not.toContain("@ast-grep/cli");
    const pathB = section("Path B. Existing repository", "##");
    expect(pathB).toContain("mimeograph scan");
    expect(pathB).toContain("mimeograph init");
    expect(pathB).toContain("mimeograph update");
    expect(pathB).toContain("# ty: ignore");
    expect(pathB).not.toContain("tools/adoption");
    expect(pathB).not.toContain("sgconfig");
    expect(pathB).not.toContain("@ast-grep/cli");
  });

  test("B5, B6 and B7 carry the base branch forward with mimeograph", () => {
    const b5 = section("Step B5.");
    expect(b5).toContain("remember the branch");
    expect(b5).toContain('cd "$TARGET" && mimeograph init');
    expect(b5).toContain("ast-grep-ignore");
    expect(b5).toContain("# ty: ignore");
    expect(b5).toContain("refuses");
    expect(b5).toContain("suppressions are never recorded in the baseline");
    expect(b5).toContain("mimeograph scan");
    expect(b5).not.toContain("pnpm ast");
    const b6 = section("Step B6.");
    expect(b6).toContain("ADOPTION_BASE=<branch>");
    expect(b6).toContain("mimeograph-probe.py");
    expect(b6).toContain("mimeograph-probe.go");
    expect(b6).toContain("mimeograph-probe.rs");
    expect(b6).toContain("mimeograph-probe.ts");
    expect(b6).toContain("STRICT mimeograph-probe.rs: rs-no-comments x1");
    expect(b6).toContain("git check-ignore");
    expect(b6).not.toContain("pnpm ast");
    const b7 = section("Step B7.");
    expect(b7).toContain("ADOPTION_BASE=<branch> pnpm check");
    expect(b7).toContain("do not create a `package.json`");
    expect(b7).toContain("mimeograph.json");
    expect(b7).toContain("adoption/baseline.json");
    expect(b7).not.toContain("tools/adoption");
    expect(b7).not.toContain("sgconfig");
  });

  test("B5 refuses preexisting Rust suppressions without writing a baseline", () => {
    const original = "#[allow(dead_code)]\npub fn allowed() {}\n";
    const dir = repoWith({
      "Cargo.toml":
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2024"\nrust-version = "1.99.1"\n',
      "mimeograph.json": '{"version":1,"sourceRoot":"src","packs":["rust"]}\n',
      "src/allow.rs": original,
      "src/expect.rs": "#[expect(dead_code)]\npub fn expected() {}\n",
    });
    try {
      const result = runBlock(
        shBlocks(section("Step B5."))[0] ?? "",
        dir,
        scriptEnv(),
      );
      expect(result.status).not.toBe(0);
      expect(result.err).toContain(
        "src/allow.rs: suppression is prohibited: remove the ast-grep-ignore comment",
      );
      expect(result.err).toContain(
        "src/expect.rs: suppression is prohibited: remove the ast-grep-ignore comment",
      );
      expect(existsSync(join(dir, "adoption/baseline.json"))).toBe(false);
      expect(readFileSync(join(dir, "src/allow.rs"), "utf8")).toBe(original);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B6 Rust probe fails as STRICT and returns to green after removal", () => {
    const blocks = shBlocks(section("Step B6."));
    const guard = blocks.find((block) => block.includes("git check-ignore"));
    const probe = blocks.find(
      (block) =>
        block.includes("mimeograph-probe.rs") &&
        block.includes("printf 'pub fn probe()") &&
        block.includes("mimeograph scan; echo"),
    );
    const remove = blocks.find((block) =>
      block.includes("rm -f mimeograph-probe.rs"),
    );
    if (guard === undefined || probe === undefined || remove === undefined) {
      throw new Error("missing Rust probe blocks in B6");
    }
    const dir = repoWith({
      "Cargo.toml":
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2024"\nrust-version = "1.99.1"\n',
      "mimeograph.json": '{"version":1,"sourceRoot":"src","packs":["rust"]}\n',
      "src/lib.rs": "pub fn answer() -> u8 { 42 }\n",
      "adoption/baseline.json": '{"version":1,"violations":{}}\n',
    });
    try {
      const pathCheck = runBlock(guard, dir, scriptEnv());
      expect(pathCheck.status).toBe(0);
      expect(pathCheck.out).toContain("probe-path-ok");
      const failed = runBlock(probe, dir, scriptEnv());
      expect(failed.out).toContain(
        "STRICT mimeograph-probe.rs: rs-no-comments x1",
      );
      expect(failed.out).toContain("exit=1");
      expect(existsSync(join(dir, "mimeograph-probe.rs"))).toBe(true);
      const green = runBlock(remove, dir, scriptEnv());
      expect(green.status).toBe(0);
      expect(green.out).toContain("adoption: ok");
      expect(existsSync(join(dir, "mimeograph-probe.rs"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B6 refuses an existing or gitignored Rust probe", () => {
    const guard = shBlocks(section("Step B6.")).find((block) =>
      block.includes("git check-ignore"),
    );
    if (guard === undefined) {
      throw new Error("B6 has no Rust probe path guard");
    }
    const existing = plainDir({
      "mimeograph-probe.rs": "pub fn keep() {}\n",
    });
    try {
      const result = runBlock(guard, existing, scriptEnv());
      expect(result.status).not.toBe(0);
      expect(result.err).toContain("already exists");
      expect(readFileSync(join(existing, "mimeograph-probe.rs"), "utf8")).toBe(
        "pub fn keep() {}\n",
      );
    } finally {
      rmSync(existing, { recursive: true, force: true });
    }
    const ignored = repoWith({
      ".gitignore": "mimeograph-probe.rs\n",
      "README.md": "base\n",
    });
    try {
      const result = runBlock(guard, ignored, scriptEnv());
      expect(result.status).not.toBe(0);
      expect(result.err).toContain("ignored");
      expect(existsSync(join(ignored, "mimeograph-probe.rs"))).toBe(false);
    } finally {
      rmSync(ignored, { recursive: true, force: true });
    }
  });
});

describe("INSTALL.md path C", () => {
  test("documents native prerequisites and no Node, pnpm, package.json or cage copy", () => {
    const body = section("Path C.", "##");
    expect(body).toContain("does not need Node, `pnpm` or `package.json`");
    expect(body).toContain("ty 1.5.0");
    expect(body).toContain("templates/python/");
    expect(body).toContain("mimeograph");
    expect(body).toContain("uv");
    expect(body).toContain("rules/");
    expect(body).toContain("tools/");
    expect(body).toContain("overwrite");
    expect(body).toContain("May I touch CI?");
    expect(body).toContain("May I push?");
    expect(body).toContain("ask the human");
    expect(body).not.toContain("tools/adoption");
    expect(body).not.toContain("sgconfig");
    expect(body).not.toContain("Pyright strict");
    expect(body).not.toContain("pyright --warnings");
  });

  test("does not duplicate rules, pack or Node files inside templates/python", () => {
    for (const path of [
      "rules",
      "tools",
      "package.json",
      "pnpm-workspace.yaml",
      "sgconfig.yml",
    ]) {
      expect(existsSync(join(root, "templates/python", path)), path).toBe(
        false,
      );
    }
  });

  test("C1 checks native tools and accepts a previous run", () => {
    const c1 = section("Step C1.");
    for (const block of shBlocks(c1)) {
      expect(block).not.toMatch(/\bnode\b|\bpnpm\b|package\.json/);
    }
    expect(c1).toContain("uv --version");
    expect(c1).toContain("previous run");
    expect(c1).toContain("$TARGET/pyproject.toml");
    expect(c1).toContain("$TARGET/mimeograph.json");
    expect(c1).toContain("then step C3");
  });

  test("C2 copies only templates/python and the native scan passes", () => {
    const body = section("Step C2.");
    const copy = blockAfter(body, "This copies only");
    expect(copy).toContain(
      'git -C "$TARGET" archive FETCH_HEAD templates/python | tar -x -C "$STAGE"',
    );
    expect(copy).toContain('cp -R "$STAGE/templates/python/." "$TARGET/"');
    expect(copy).toContain('git init -b main "$TARGET"');
    expect(copy).toContain("already has commits");
    expect(copy).toContain("mimeograph.json");
    expect(copy).toContain("pyproject.toml");
    expect(copy).toContain("not empty");
    expect(copy).not.toMatch(/\bnode\b|\bpnpm\b|package\.json|sgconfig/);
    expect(copy).not.toContain("tools");
    expect(copy).not.toContain("rules");
    const check = blockAfter(body, "Check:");
    expect(check).toContain('test -f "$TARGET/pyproject.toml"');
    expect(check).toContain('test -f "$TARGET/mimeograph.json"');
    expect(check).toContain('test ! -e "$TARGET/package.json"');
    expect(check).toContain('test ! -e "$TARGET/pnpm-workspace.yaml"');
    expect(check).toContain('test ! -e "$TARGET/templates"');
    expect(check).toContain('test ! -e "$TARGET/rules"');
    expect(check).toContain('test ! -e "$TARGET/tools"');
    const parent = mkdtempSync(join(tmpdir(), "install-doc-path-c-"));
    const target = join(parent, "demo-app");
    const local = localGitEnv();
    try {
      const result = runBlock(copy, target, local.env);
      expect(result.status).toBe(0);
      expect(result.out).toContain("copy-ok");
      expect(existsSync(join(target, "pyproject.toml"))).toBe(true);
      const manifest = JSON.parse(
        readFileSync(join(target, "mimeograph.json"), "utf8"),
      ) as { packs?: string[] };
      expect(manifest.packs).toEqual(["python"]);
      for (const path of [
        "package.json",
        "pnpm-workspace.yaml",
        "sgconfig.yml",
        "rules",
        "tools",
        "templates",
      ]) {
        expect(existsSync(join(target, path)), path).toBe(false);
      }
      const checkResult = runBlock(check, target, local.env);
      expect(checkResult.status).toBe(0);
      expect(checkResult.out).toBe("ok\n");
      expect(runScan(target).status).toBe(0);
    } finally {
      local.cleanup();
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test("C3 installs with uv and runs the native ty gate", () => {
    const body = section("Step C3.");
    const gate =
      "uv run ruff check && uv run ruff format --check && mimeograph scan && uv run ty check --error-on-warning && uv run pytest";
    expect(body).toContain("uv sync --frozen");
    expect(body).toContain(gate);
    expect(body).toContain("ty 1.5.0");
    expect(body).not.toContain("pnpm check");
    expect(body).not.toContain("pnpm install");
    for (const block of shBlocks(body)) {
      expect(block).not.toMatch(/\bnode\b|\bpnpm\b/);
    }
    const c4 = section("Step C4.");
    expect(c4).toContain("Mimeograph Python project installed in <TARGET>.");
    expect(c4).toContain("native gate: green (exit 0)");
    expect(c4).not.toContain("pnpm");
  });
});

describe("INSTALL.md path D", () => {
  test("documents native Go prerequisites and no Node, pnpm, package.json or cage copy", () => {
    const body = section("Path D.", "##");
    expect(body).toContain("does not need Node, `pnpm` or `package.json`");
    expect(body).toContain("Go 1.27");
    expect(body).toContain("templates/go/");
    expect(body).toContain("mimeograph");
    expect(body).toContain("rules/");
    expect(body).toContain("tools/");
    expect(body).toContain("overwrite");
    expect(body).toContain("May I touch CI?");
    expect(body).toContain("May I push?");
    expect(body).toContain("ask the human");
    expect(body).not.toContain("tools/adoption");
    expect(body).not.toContain("sgconfig");
  });

  test("does not duplicate rules, pack or Node files inside templates/go", () => {
    for (const path of [
      "rules",
      "tools",
      "package.json",
      "pnpm-workspace.yaml",
      "sgconfig.yml",
    ]) {
      expect(existsSync(join(root, "templates/go", path)), path).toBe(false);
    }
  });

  test("D1 checks native tools and accepts a previous run", () => {
    const d1 = section("Step D1.");
    for (const block of shBlocks(d1)) {
      expect(block).not.toMatch(/\bnode\b|\bpnpm\b|package\.json/);
    }
    expect(d1).toContain("go version");
    expect(d1).toContain("previous run");
    expect(d1).toContain("$TARGET/go.mod");
    expect(d1).toContain("$TARGET/mimeograph.json");
    expect(d1).toContain("then step D3");
  });

  test("D2 copies only templates/go and the native scan passes", () => {
    const body = section("Step D2.");
    const copy = blockAfter(body, "This copies only");
    expect(copy).toContain(
      'git -C "$TARGET" archive FETCH_HEAD templates/go | tar -x -C "$STAGE"',
    );
    expect(copy).toContain('cp -R "$STAGE/templates/go/." "$TARGET/"');
    expect(copy).toContain('git init -b main "$TARGET"');
    expect(copy).toContain("already has commits");
    expect(copy).toContain("mimeograph.json");
    expect(copy).toContain("go.mod");
    expect(copy).toContain("not empty");
    expect(copy).not.toMatch(/\bnode\b|\bpnpm\b|package\.json|sgconfig/);
    expect(copy).not.toContain("tools");
    expect(copy).not.toContain("rules");
    const check = blockAfter(body, "Check:");
    expect(check).toContain('test -f "$TARGET/go.mod"');
    expect(check).toContain('test -f "$TARGET/mimeograph.json"');
    expect(check).toContain('test ! -e "$TARGET/package.json"');
    expect(check).toContain('test ! -e "$TARGET/pnpm-workspace.yaml"');
    expect(check).toContain('test ! -e "$TARGET/templates"');
    expect(check).toContain('test ! -e "$TARGET/rules"');
    expect(check).toContain('test ! -e "$TARGET/tools"');
    const parent = mkdtempSync(join(tmpdir(), "install-doc-path-d-"));
    const target = join(parent, "demo-app");
    const local = localGitEnv();
    try {
      const result = runBlock(copy, target, local.env);
      expect(result.status).toBe(0);
      expect(result.out).toContain("copy-ok");
      expect(existsSync(join(target, "go.mod"))).toBe(true);
      const manifest = JSON.parse(
        readFileSync(join(target, "mimeograph.json"), "utf8"),
      ) as { packs?: string[] };
      expect(manifest.packs).toEqual(["go"]);
      for (const path of [
        "package.json",
        "pnpm-workspace.yaml",
        "sgconfig.yml",
        "rules",
        "tools",
        "templates",
      ]) {
        expect(existsSync(join(target, path)), path).toBe(false);
      }
      const checkResult = runBlock(check, target, local.env);
      expect(checkResult.status).toBe(0);
      expect(checkResult.out).toBe("ok\n");
      expect(runScan(target).status).toBe(0);
    } finally {
      local.cleanup();
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test("D3 installs Go modules and runs the native gate", () => {
    const body = section("Step D3.");
    const gate =
      'test -z "$(gofmt -l .)" && go vet ./... && go tool golangci-lint run && mimeograph scan && go test -race ./...';
    expect(body).toContain("go mod download");
    expect(body).toContain(gate);
    expect(body).not.toContain("pnpm check");
    expect(body).not.toContain("pnpm install");
    for (const block of shBlocks(body)) {
      expect(block).not.toMatch(/\bnode\b|\bpnpm\b/);
    }
    const d4 = section("Step D4.");
    expect(d4).toContain("Mimeograph Go project installed in <TARGET>.");
    expect(d4).toContain("internal/features/examplea");
    expect(d4).toContain("native gate: green (exit 0)");
    expect(d4).not.toContain("pnpm");
  });

  test("step 1 and step 2 check Go 1.27 for path D", () => {
    const step1 = section("Step 1.", "##");
    expect(step1).toContain("**D. New Go project**");
    const dLines = step1
      .split("\n")
      .filter((line) => line.includes("If the answer is **D**"));
    expect(dLines.join("\n")).toContain("go version");
    expect(dLines.join("\n")).toContain("Path D");
    expect(dLines.join("\n")).toContain("Do not use steps 4 to 9");
    const step2 = section("Step 2.", "##");
    expect(step2).toContain("When the answer to step 1 was **D**");
    expect(step2).toContain("go version");
    expect(step2).toContain("Go 1.27");
  });
});

describe("INSTALL.md path E", { timeout: 60_000 }, () => {
  test("documents native prerequisites, full target check and toolchain gate", () => {
    const step1 = section("Step 1.", "##");
    expect(step1).toContain("**E. New Rust project**");
    const eLines = step1
      .split("\n")
      .filter((line) => line.includes("If the answer is **E**"));
    expect(eLines.join("\n")).toContain("rustup");
    expect(eLines.join("\n")).toContain("1.99.1");
    expect(eLines.join("\n")).toContain("Path E");
    expect(eLines.join("\n")).toContain("Do not use steps 4 to 9");
    const step2 = section("Step 2.", "##");
    expect(step2).toContain("When the answer to step 1 was **E**");
    expect(step2).toContain("rustup --version");
    expect(step2).toContain("rustc --version");
    expect(step2).toContain("python3 --version");
    expect(step2).toContain("1.99.1");
    expect(step2).toContain("rustfmt");
    expect(step2).toContain("clippy");
    const body = section("Path E.", "##");
    expect(body).toContain("does not need Node, `pnpm` or `package.json`");
    expect(body).toContain("mimeograph");
    expect(body).toContain("mimeograph.json");
    expect(body).toContain("python3");
    expect(body).toContain("rustup");
    expect(body).toContain("1.99.1");
    expect(body).toContain("templates/rust/");
    expect(body).toContain("Cargo.toml");
    expect(body).toContain("rules/");
    expect(body).toContain("tools/");
    expect(body).toContain("overwrite");
    expect(body).toContain("May I touch CI?");
    expect(body).toContain("May I push?");
    expect(body).toContain("ask the human");
    expect(body).not.toContain("Node 24");
    expect(body).not.toContain("pnpm check");
    expect(body).not.toContain("pnpm install");
    expect(body).not.toContain("tools/adoption");
    expect(body).not.toContain("sgconfig");
    const doc = readFileSync(join(root, "INSTALL.md"), "utf8");
    const pathEAt = doc.indexOf("## Path E. New Rust project");
    const e1At = doc.indexOf("### Step E1.");
    const e2At = doc.indexOf("### Step E2.");
    const e3At = doc.indexOf("### Step E3.");
    const e4At = doc.indexOf("### Step E4.");
    expect(pathEAt).toBeGreaterThanOrEqual(0);
    expect(pathEAt).toBeLessThan(e1At);
    expect(e1At).toBeLessThan(e2At);
    expect(e2At).toBeLessThan(e3At);
    expect(e3At).toBeLessThan(e4At);
    const e1 = section("Step E1.");
    const e1Blocks = shBlocks(e1);
    const tools = e1Blocks[0] ?? "";
    expect(tools).toContain("git --version");
    expect(tools).toContain("mimeograph --version");
    expect(tools).toContain("python3 --version");
    expect(tools).toContain("rustup --version");
    expect(tools).toContain("rustc --version");
    expect(tools).toContain("cargo fmt --version");
    expect(tools).toContain("cargo clippy --version");
    expect(tools).not.toContain("node");
    expect(tools).not.toContain("pnpm");
    expect(tools).not.toContain("package.json");
    const targetCheck = e1Blocks[1] ?? "";
    for (const marker of [
      "dotgit-not-a-directory",
      "dotgit-empty",
      "ok-git-only",
      "rev-parse --show-toplevel",
      "rev-parse --verify -q HEAD",
    ]) {
      expect(targetCheck).toContain(marker);
    }
    expect(targetCheck).not.toContain("node");
    expect(targetCheck).not.toContain("pnpm");
    expect(targetCheck).not.toContain("package.json");
    expect(e1).toContain("$TARGET/Cargo.toml");
    expect(e1).toContain("$TARGET/mimeograph.json");
    const e2 = section("Step E2.");
    const copy = blockAfter(e2, "This copies only");
    expect(copy).toContain(
      'git -C "$TARGET" archive FETCH_HEAD templates/rust | tar -x -C "$STAGE"',
    );
    expect(copy).toContain('cp -R "$STAGE/templates/rust/." "$TARGET/"');
    expect(copy).toContain('git init -b main "$TARGET"');
    expect(copy).toContain("already has commits");
    expect(copy).toContain("mimeograph.json");
    expect(copy).toContain("Cargo.toml");
    expect(copy).toContain("not empty");
    expect(copy).not.toContain("node");
    expect(copy).not.toContain("pnpm");
    expect(copy).not.toContain("package.json");
    expect(copy).not.toContain("tools");
    expect(copy).not.toContain("rules");
    expect(copy).not.toContain("sgconfig");
    expect(e2).toContain('name = "app"');
    expect(e2).toContain("Cargo.lock");
    expect(e2).toContain("src/main.rs");
    expect(e2).toContain("tests/app.rs");
    expect(e2).toContain("cargo generate-lockfile");
    const check = blockAfter(e2, "Check:");
    expect(check).toContain('test -f "$TARGET/Cargo.toml"');
    expect(check).toContain('test -f "$TARGET/mimeograph.json"');
    expect(check).toContain('test ! -e "$TARGET/package.json"');
    expect(check).toContain('test ! -e "$TARGET/pnpm-workspace.yaml"');
    expect(check).toContain('test ! -e "$TARGET/templates"');
    expect(check).toContain('test ! -e "$TARGET/rules"');
    expect(check).toContain('test ! -e "$TARGET/tools"');
    expect(check).toContain('git -C "$TARGET" diff --cached --name-only');
    const e3 = section("Step E3.");
    const blocks = shBlocks(e3);
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toContain("rustc --version");
    expect(blocks[0]).toContain("1.99.1");
    const metadata = "cargo metadata --offline --locked --format-version 1";
    expect(blocks[1]).toContain(metadata);
    expect(blocks[1]).toContain("python3 -c");
    expect(blocks[1]).toContain('pkg["name"] != "app"');
    expect(blocks[1]).toContain('pkg["edition"] != "2024"');
    expect(blocks[1]).toContain('pkg["rust_version"] != "1.99.1"');
    expect(blocks[1]).toContain('len(pkg["dependencies"]) != 0');
    expect(blocks[1]).not.toContain("node");
    const gate =
      "cargo fmt --all -- --check && cargo clippy --all-targets --all-features --locked -- -D warnings && mimeograph scan && cargo test --all-targets --locked";
    expect(blocks[2]).toContain(gate);
    expect(blocks[2]).not.toContain("pnpm");
    const order = blocks.join("\n");
    const versionAt = order.indexOf("rustc --version");
    const metadataAt = order.indexOf(metadata);
    const gateAt = order.indexOf(gate);
    expect(versionAt).toBeGreaterThanOrEqual(0);
    expect(metadataAt).toBeGreaterThanOrEqual(0);
    expect(gateAt).toBeGreaterThanOrEqual(0);
    expect(versionAt).toBeLessThan(metadataAt);
    expect(metadataAt).toBeLessThan(gateAt);
    const e4 = section("Step E4.");
    expect(e4).toContain("Mimeograph Rust project installed in <TARGET>.");
    expect(e4).toContain("src/features/example_a");
    expect(e4).toContain("tests/app.rs");
    expect(e4).toContain("native gate: green (exit 0)");
    expect(e4).not.toContain("pnpm");
  });

  test("E1 tool version block runs with simulated tools on PATH", () => {
    const block = shBlocks(section("Step E1."))[0] ?? "";
    const bin = mkdtempSync(join(tmpdir(), "install-doc-e1-tools-"));
    const writeTool = (name: string, body: string): void => {
      const path = join(bin, name);
      writeFileSync(path, `#!/bin/sh\n${body}\n`);
      chmodSync(path, 0o755);
    };
    try {
      symlinkSync(toolPath("sh"), join(bin, "sh"));
      writeTool(
        "git",
        'if [ "$1" = "--version" ]; then echo "git version 2.55.0"; else exit 2; fi',
      );
      writeTool(
        "mimeograph",
        'if [ "$1" = "--version" ]; then echo "mimeograph 0.2.0"; else exit 2; fi',
      );
      writeTool(
        "python3",
        'if [ "$1" = "--version" ]; then echo "Python 3.13.0"; else exit 2; fi',
      );
      writeTool(
        "rustup",
        'if [ "$1" = "--version" ]; then echo "rustup 1.28.0"; else exit 2; fi',
      );
      writeTool(
        "rustc",
        'if [ "$1" = "--version" ]; then echo "rustc 1.99.1 (test 2026-01-01)"; else exit 2; fi',
      );
      writeTool(
        "cargo",
        'if [ "$1" = "fmt" ] && [ "$2" = "--version" ]; then echo "rustfmt 1.9.0"; elif [ "$1" = "clippy" ] && [ "$2" = "--version" ]; then echo "clippy 0.1.99"; else exit 2; fi',
      );
      const result = runBlock(block, bin, { PATH: bin });
      expect(result.status).toBe(0);
      expect(result.err).toBe("");
      expect(result.out).toBe(
        [
          "git version 2.55.0",
          "mimeograph 0.2.0",
          "Python 3.13.0",
          "rustup 1.28.0",
          "rustc 1.99.1 (test 2026-01-01)",
          "rustfmt 1.9.0",
          "clippy 0.1.99",
        ].join("\n") + "\n",
      );
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  test("E1 target check handles .git robustness branches without Node", () => {
    const targetCheck = shBlocks(section("Step E1."))[1] ?? "";
    const parent = mkdtempSync(join(tmpdir(), "install-doc-path-e-e1-"));
    try {
      const missing = join(parent, "missing");
      expect(runBlock(targetCheck, missing).out).toBe("ok-empty\n");
      const fileDotGit = join(parent, "file-dotgit");
      mkdirSync(fileDotGit, { recursive: true });
      writeFileSync(join(fileDotGit, ".git"), "gitdir: elsewhere\n");
      expect(runBlock(targetCheck, fileDotGit).out).toBe(
        "dotgit-not-a-directory\n",
      );
      const linkDotGit = join(parent, "link-dotgit");
      mkdirSync(linkDotGit, { recursive: true });
      symlinkSync(join(parent, "elsewhere"), join(linkDotGit, ".git"));
      expect(runBlock(targetCheck, linkDotGit).out).toBe(
        "dotgit-not-a-directory\n",
      );
      const emptyDotGit = join(parent, "empty-dotgit");
      mkdirSync(join(emptyDotGit, ".git"), { recursive: true });
      expect(runBlock(targetCheck, emptyDotGit).out).toBe("dotgit-empty\n");
      const gitOnly = repoWith({}, false);
      try {
        expect(runBlock(targetCheck, gitOnly).out).toBe("ok-git-only\n");
      } finally {
        rmSync(gitOnly, { recursive: true, force: true });
      }
      const committed = repoWith({ "README.md": "base\n" });
      try {
        expect(runBlock(targetCheck, committed).out).toBe("not-empty\n");
      } finally {
        rmSync(committed, { recursive: true, force: true });
      }
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test("E2 assembles the native Rust project locally and passes mimeograph scan", () => {
    const parent = mkdtempSync(join(tmpdir(), "install-doc-path-e-"));
    const target = join(parent, "demo-app");
    const local = localGitEnv();
    try {
      const result = runBlock(
        blockAfter(section("Step E2."), "This copies only"),
        target,
        local.env,
      );
      expect(result.status).toBe(0);
      expect(result.out).toContain("copy-ok");
      expect(readFileSync(join(target, "Cargo.toml"), "utf8")).toContain(
        'name = "app"',
      );
      expect(readFileSync(join(target, "Cargo.lock"), "utf8")).toContain(
        'name = "app"',
      );
      expect(readFileSync(join(target, "src/main.rs"), "utf8")).toContain(
        "app::run()",
      );
      expect(readFileSync(join(target, "tests/app.rs"), "utf8")).toContain(
        "app::run()",
      );
      const manifest = JSON.parse(
        readFileSync(join(target, "mimeograph.json"), "utf8"),
      ) as { packs?: string[] };
      expect(manifest.packs).toEqual(["rust"]);
      for (const path of [
        "package.json",
        "pnpm-workspace.yaml",
        "sgconfig.yml",
        "rules",
        "tools",
        "templates",
      ]) {
        expect(existsSync(join(target, path))).toBe(false);
      }
      const check = runBlock(
        blockAfter(section("Step E2."), "Check:"),
        target,
        local.env,
      );
      expect(check.status).toBe(0);
      expect(check.out).toBe("ok\n");
      expect(runScan(target).status).toBe(0);
    } finally {
      local.cleanup();
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test("E2 refuses existing markers and a target with commits without modifying files", () => {
    const parent = mkdtempSync(join(tmpdir(), "install-doc-path-e-refuse-"));
    const copyBlock = blockAfter(section("Step E2."), "This copies only");
    try {
      const withCargo = join(parent, "cargo");
      mkdirSync(withCargo, { recursive: true });
      writeFileSync(join(withCargo, "Cargo.toml"), "[package]\n");
      const cargoResult = runBlock(copyBlock, withCargo);
      expect(cargoResult.status).not.toBe(0);
      expect(cargoResult.err).toContain("Cargo.toml");
      expect(cargoResult.err).toContain("refused");
      expect(readFileSync(join(withCargo, "Cargo.toml"), "utf8")).toBe(
        "[package]\n",
      );
      expect(existsSync(join(withCargo, "mimeograph.json"))).toBe(false);
      const withMarkers = join(parent, "markers");
      mkdirSync(withMarkers, { recursive: true });
      writeFileSync(
        join(withMarkers, "mimeograph.json"),
        '{"version":1,"packs":["rust"]}\n',
      );
      const markersResult = runBlock(copyBlock, withMarkers);
      expect(markersResult.status).not.toBe(0);
      expect(markersResult.err).toContain("mimeograph.json");
      expect(markersResult.err).toContain("refused");
      expect(readFileSync(join(withMarkers, "mimeograph.json"), "utf8")).toBe(
        '{"version":1,"packs":["rust"]}\n',
      );
      expect(existsSync(join(withMarkers, "Cargo.toml"))).toBe(false);
      const committed = repoWith({ "README.md": "base\n" });
      try {
        const commitResult = runBlock(copyBlock, committed);
        expect(commitResult.status).not.toBe(0);
        expect(commitResult.err).toContain("already has commits");
        expect(existsSync(join(committed, "Cargo.toml"))).toBe(false);
        expect(existsSync(join(committed, "mimeograph.json"))).toBe(false);
        expect(readFileSync(join(committed, "README.md"), "utf8")).toBe(
          "base\n",
        );
      } finally {
        rmSync(committed, { recursive: true, force: true });
      }
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe("native documentation content", () => {
  test("README, adoption docs and limits describe the native binary and pack layout", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    expect(readme).toContain("cli/src/packs/");
    expect(readme).toContain("cli/src/core/");
    expect(readme).toContain("ast-grep-core 0.51.4");
    expect(readme).toContain("ty 1.5.0");
    expect(readme).toContain("# ty: ignore");
    expect(readme).toContain("mimeograph init");
    expect(readme).toContain("mimeograph update");
    expect(readme).toContain("mimeograph scan");
    expect(readme).not.toContain("@ast-grep/cli");
    expect(readme).not.toContain("sgconfig");
    expect(readme).not.toContain("tools/adoption");
    const adoption = readFileSync(join(root, "docs/adoption.md"), "utf8");
    expect(adoption).toContain("\n## Configuration\n");
    expect(adoption).toContain("\n## Language packs\n");
    expect(adoption).toContain("sourceRoot");
    expect(adoption).toContain("rule_ids");
    expect(adoption).toContain("extensions");
    expect(adoption).toContain("cli/src/packs/");
    expect(adoption).toContain("ast-grep-core 0.51.4");
    expect(adoption).toContain("# ty: ignore");
    expect(adoption).toContain("ty:");
    expect(adoption).not.toContain("@ast-grep/cli");
    expect(adoption).not.toContain("sgconfig");
    expect(adoption).not.toContain("tools/adoption");
    const limits = readFileSync(join(root, "docs/limits.md"), "utf8");
    expect(limits).toContain("cli/src/packs/python/");
    expect(limits).toContain("cli/src/packs/go/");
    expect(limits).toContain("cli/src/packs/rust/");
    expect(limits).toContain("ast-grep-core 0.51.4");
    expect(limits).toContain("cli/src/core/git.rs");
    expect(limits).toContain("ty:");
    expect(limits).not.toContain("@ast-grep/cli");
    expect(limits).not.toContain("sgconfig");
    expect(limits).not.toContain("tools/adoption");
  });

  test("AGENTS.md documents native commands, suppressions and ty 1.5.0", () => {
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(agents).toContain("pnpm check");
    expect(agents).toContain("mimeograph scan");
    expect(agents).toContain("mimeograph init");
    expect(agents).toContain("mimeograph update");
    expect(agents).toContain("pnpm ast");
    expect(agents).toContain("pnpm adoption:init");
    expect(agents).toContain("pnpm adoption:update");
    expect(agents).toContain("pnpm release:pack");
    expect(agents).toContain("ast-grep-core 0.51.4");
    expect(agents).toContain("ty 1.5.0");
    expect(agents).toContain("# ty:");
    expect(agents).not.toContain("ast:test");
    expect(agents).not.toContain("sgconfig");
    expect(agents).not.toContain("tools/adoption");
  });

  test("INSTALL.md and README.md mention mimeograph.json and native packs", () => {
    const install = readFileSync(join(root, "INSTALL.md"), "utf8");
    expect(install).toContain("mimeograph.json");
    expect(install).toContain("mimeograph scan");
    expect(install).toContain("mimeograph init");
    expect(install).toContain("mimeograph update");
    const readme = readFileSync(join(root, "README.md"), "utf8");
    expect(readme).toContain("mimeograph.json");
    expect(readme).toContain("cli/src/packs/");
  });
});
