import { spawnSync } from "node:child_process";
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
import { afterAll, describe, expect, test } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));

interface PackageManifest {
  name?: string;
  private?: boolean;
  packageManager?: string;
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
}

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
      ...extraEnv,
    },
  });
  return {
    status: result.status ?? -1,
    out: result.stdout,
    err: result.stderr,
  };
}

function scriptEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: `${join(root, "node_modules", ".bin")}:${process.env.PATH ?? ""}`,
    NO_COLOR: "1",
    ADOPTION_BASE: "",
    GITHUB_BASE_REF: "",
    npm_config_manage_package_manager_versions: "false",
    npm_config_update_notifier: "false",
    ...extra,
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

function b3bPackage(): PackageManifest {
  return firstJson(section("Step B3b.")) as unknown as PackageManifest;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

function copyRustCage(dir: string): void {
  cpSync(join(root, "sgconfig.yml"), join(dir, "sgconfig.yml"));
  cpSync(join(root, "rules"), join(dir, "rules"), { recursive: true });
  cpSync(join(root, "tools/adoption"), join(dir, "tools/adoption"), {
    recursive: true,
  });
}

function linkNodeModules(dir: string): void {
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
}

function runPnpmScript(
  dir: string,
  script: string,
): { status: number; out: string; err: string } {
  const result = spawnSync("pnpm", ["--silent", script], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, ...scriptEnv() },
  });
  return {
    status: result.status ?? -1,
    out: result.stdout,
    err: result.stderr,
  };
}

function rustPackage(astTest: string): PackageManifest {
  const pkg = b3bPackage();
  return {
    ...pkg,
    scripts: {
      ...pkg.scripts,
      "ast:test": astTest,
    },
  };
}

let rustBaseDir: string | undefined;

afterAll(() => {
  if (rustBaseDir !== undefined) {
    rmSync(rustBaseDir, { recursive: true, force: true });
  }
});

function rustBaseRepo(): string {
  if (rustBaseDir === undefined) {
    rustBaseDir = repoWith({
      "Cargo.toml":
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2024"\nrust-version = "1.99.1"\n',
      ".gitignore": "node_modules/\ntarget/\n",
      "mimeograph.json": '{"version":1,"sourceRoot":"src","packs":["rust"]}\n',
      "package.json": JSON.stringify(b3bPackage(), null, 2) + "\n",
      "src/lib.rs": "pub fn answer() -> u8 { 42 }\n",
    });
  }
  return rustBaseDir;
}

function copyBaseRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "install-doc-copy-"));
  cpSync(rustBaseRepo(), dir, { recursive: true });
  return dir;
}

function rustAdoptionRepo(files: Record<string, string>): string {
  const dir = copyBaseRepo();
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  copyRustCage(dir);
  linkNodeModules(dir);
  return dir;
}

describe("INSTALL.md path B", () => {
  test("B1 prints only b1-done on a clean repository", () => {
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
    expect(body).not.toContain("whether to use path A instead");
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

  test("B3a documents the optional mimeograph.json step", () => {
    const body = section("Step B3a.");
    expect(body).toContain("mimeograph.json");
    expect(body).toContain("Em que pasta fica o código-fonte?");
    expect(body).toContain('"version": 1');
    expect(body).toContain('"sourceRoot"');
    expect(body).toContain('"packs"');
    expect(body).toContain("lib");
  });

  const copyCage = (dir: string): void => {
    for (const entry of ["sgconfig.yml", "rules"]) {
      cpSync(join(root, entry), join(dir, entry), { recursive: true });
    }
    cpSync(join(root, "tools/adoption"), join(dir, "tools/adoption"), {
      recursive: true,
    });
  };

  test("the B3 check exits 0 when only the cage paths are new", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "tools/seed.ts": "export {};\n",
    });
    try {
      copyCage(dir);
      const result = runBlock(blockAfter(section("Step B3."), "Check:"), dir);
      expect(result.status).toBe(0);
      expect(result.out).toBe("ok\nonly-new-paths\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the B3 check fails when something else changed", () => {
    const dir = repoWith({ "package.json": "{}\n" });
    try {
      copyCage(dir);
      writeFileSync(join(dir, "stray.txt"), "x\n");
      const result = runBlock(blockAfter(section("Step B3."), "Check:"), dir);
      expect(result.status).not.toBe(0);
      expect(result.out).toBe("ok\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the B4 skip rule names @ast-grep/cli and the check script", () => {
    const body = section("Step B4.");
    const skip = body
      .split("\n")
      .find((line) => line.startsWith("**Skip if**"));
    expect(skip).toContain("`@ast-grep/cli`");
    expect(skip).toContain("pnpm ast && pnpm ast:test");
    expect(skip).not.toContain("`ast-grep`");
  });

  test("B5, B6 and B7 carry the base branch forward", () => {
    expect(section("Step B5.")).toContain("remember the branch");
    expect(section("Step B6.")).toContain("ADOPTION_BASE=<branch>");
    expect(section("Step B7.")).toContain("ADOPTION_BASE=<branch> pnpm check");
  });

  test("B1 directs no-src-root to B3a without moving files", () => {
    const body = section("Step B1.");
    expect(body).toContain("do not move files and continue to B3a");
    expect(body).not.toContain("continue with the optional step B3a");
  });
});

describe("INSTALL.md path B Python", () => {
  test("B1 continues for a Python repository without package.json", () => {
    const body = section("Step B1.");
    expect(body).toContain("no-package-json");
    expect(body).toContain("Python repository");
    expect(body.toLowerCase()).toContain("step b3b");
  });

  test("B3a makes mimeograph.json mandatory with the python pack", () => {
    const body = section("Step B3a.");
    expect(body).toContain("mandatory");
    expect(body).toContain('"packs": ["python"]');
    expect(body).toContain("must not skip");
    expect(body).toContain("no-package-json");
  });

  test("B3b creates the minimal package.json after asking", () => {
    const body = section("Step B3b.");
    expect(body).toContain(
      '"Posso criar um package.json só para a gaiola (Node 24, sem mudar o projeto Python)?"',
    );
    const match = /```json\n([\s\S]*?)```/.exec(body);
    expect(match).not.toBeNull();
    const pkg = JSON.parse(match?.[1] ?? "{}") as {
      private?: boolean;
      packageManager?: string;
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.private).toBe(true);
    expect(pkg.packageManager).toBe("pnpm@12.23.0");
    expect(pkg.devDependencies?.["@ast-grep/cli"]).toMatch(/^\^?0\.51/);
    expect(pkg.scripts?.ast).toContain("tools/adoption/cli.mts scan");
    expect(pkg.scripts?.["adoption:init"]).toContain(
      "tools/adoption/cli.mts init",
    );
    expect(pkg.scripts?.["adoption:update"]).toContain(
      "tools/adoption/cli.mts update",
    );
  });

  test("B4 allows the @ast-grep/cli build", () => {
    const body = section("Step B4.");
    expect(body).toContain("allowBuilds:");
    expect(body).toContain('"@ast-grep/cli": true');
    expect(body).toContain("pnpm install");
  });

  test("B4 asks for .gitignore before installing on a Python or Go repository", () => {
    const b4 = section("Step B4.");
    expect(b4).toContain(
      "ask the human whether you may create `$TARGET/.gitignore` or add `node_modules/` to the existing one",
    );
    expect(b4).toContain(
      "`.gitignore` (if created or edited on a Python, Go or Rust repository)",
    );
    const b7 = section("Step B7.");
    expect(b7).toContain(".gitignore (if created or edited)");
  });

  test("B3a requires the python pack even when package.json exists", () => {
    const b3a = section("Step B3a.");
    expect(b3a).toContain(
      "even when the code lives in `src/` and `package.json` already exists",
    );
    expect(b3a).toContain('"packs": ["typescript", "python"]');
    const b6 = section("Step B6.");
    expect(b6).toContain(
      "any Python repository, with or without `package.json`",
    );
  });

  test("B6 uses a Python probe when the python pack is selected", () => {
    const body = section("Step B6.");
    expect(body).toContain("mimeograph-probe.py");
    expect(body).toContain("STRICT mimeograph-probe.py: py-no-comments x1");
  });

  test("B1 does not flag a TypeScript repository with Python files in node_modules", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
      ".gitignore": "node_modules/\n",
    });
    try {
      mkdirSync(join(dir, "node_modules/flatted"), { recursive: true });
      writeFileSync(join(dir, "node_modules/flatted/__init__.py"), "x = 1\n");
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.status).toBe(0);
      expect(result.out).not.toContain("python-repo");
      expect(result.out).toBe("b1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B1 flags a repository with tracked Python files", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
      "src/tool.py": "x = 1\n",
    });
    try {
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.status).toBe(0);
      expect(result.out).toBe("python-repo\nb1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B1 ignores tracked Python files inside node_modules and .venv at any level", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
      "node_modules/lib/tool.py": "x = 1\n",
      ".venv/lib/tool.py": "x = 1\n",
      "packages/app/node_modules/lib/tool.py": "x = 1\n",
      "nested/.venv/lib/tool.py": "x = 1\n",
    });
    try {
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.status).toBe(0);
      expect(result.out).not.toContain("python-repo");
      expect(result.out).toBe("b1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B1 flags a repository with only a tracked .pyi file and no root pyproject.toml", () => {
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
      expect(result.status).toBe(0);
      expect(result.out).toBe("python-repo\nb1-done\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("INSTALL.md path B Go", () => {
  test("B1 allows a Go repository without package.json and flags go-repo", () => {
    const dir = repoWith({
      "go.mod": "module demo\n\ngo 1.27\n",
      "cmd/app/main.go": "package main\n\nfunc main() {}\n",
    });
    try {
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.status).toBe(0);
      expect(result.out).toContain("no-package-json");
      expect(result.out).toContain("go-repo");
      expect(result.out).toContain("b1-done");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B1 ignores tracked Go files inside node_modules", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
      "node_modules/pkg/x.go": "package pkg\n",
    });
    try {
      const result = runBlock(
        blockAfter(section("Step B1."), "Ask the human"),
        dir,
      );
      expect(result.status).toBe(0);
      expect(result.out).not.toContain("go-repo");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B3a makes mimeograph.json mandatory with the go pack", () => {
    const body = section("Step B3a.");
    expect(body).toContain("go-repo");
    expect(body).toContain("mandatory");
    expect(body).toContain('"packs": ["go"]');
    expect(body).toContain("features/");
    expect(body).toContain("shared/");
    expect(body).toContain("cmd/");
    expect(body).toContain("limits only the boundary and symlink checks");
    expect(body).toContain("remain subject to the ratchet");
    expect(body).toContain("go.mod");
  });

  test("B3b asks the Go question and writes the minimal package.json", () => {
    const body = section("Step B3b.");
    expect(body).toContain(
      '"Posso criar um package.json só para a gaiola (Node 24, sem mudar o projeto Go)?"',
    );
    const match = /```json\n([\s\S]*?)```/.exec(body);
    expect(match).not.toBeNull();
    const pkg = JSON.parse(match?.[1] ?? "{}") as {
      private?: boolean;
      packageManager?: string;
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.private).toBe(true);
    expect(pkg.packageManager).toBe("pnpm@12.23.0");
    expect(pkg.devDependencies?.["@ast-grep/cli"]).toMatch(/^\^?0\.51/);
    expect(pkg.scripts?.ast).toContain("tools/adoption/cli.mts scan");
    expect(pkg.scripts?.["adoption:init"]).toContain(
      "tools/adoption/cli.mts init",
    );
    expect(pkg.scripts?.["adoption:update"]).toContain(
      "tools/adoption/cli.mts update",
    );
  });

  test("B4 asks for .gitignore before installing on a Go repository", () => {
    const b4 = section("Step B4.");
    expect(b4).toContain("On a Python or Go repository");
    expect(b4).toContain(
      "ask the human whether you may create `$TARGET/.gitignore` or add `node_modules/` to the existing one",
    );
    expect(b4).toContain(
      "`.gitignore` (if created or edited on a Python, Go or Rust repository)",
    );
  });

  test("B5 warns that suppressions make adoption:init refuse", () => {
    const b5 = section("Step B5.");
    expect(b5).toContain("ast-grep-ignore");
    expect(b5).toContain("refuses");
    expect(b5).toContain("suppressions are never recorded in the baseline");
    const pathB = section("Path B. Existing repository", "##");
    expect(pathB).toContain("Never add a suppression comment");
  });

  test("B6 uses a Go probe when the go pack is selected", () => {
    const body = section("Step B6.");
    expect(body).toContain("mimeograph-probe.go");
    expect(body).toContain("STRICT mimeograph-probe.go: go-no-comments x1");
    expect(body).toContain("mimeograph-probe.py");
    expect(body).toContain("mimeograph-probe.ts");
  });
});

describe("INSTALL.md path C", () => {
  test("documents prerequisites and assembly with the cage", () => {
    const body = section("Path C.", "##");
    expect(body).toContain("Node 24");
    expect(body).toContain("pnpm");
    expect(body).toContain("uv");
    expect(body).toContain("templates/python/");
    expect(body).toContain("tools/adoption/");
    expect(body).toContain("rules/python/");
  });

  test("asks before overwriting, touching CI or pushing", () => {
    const body = section("Path C.", "##");
    expect(body).toContain("overwrite");
    expect(body).toContain("May I touch CI?");
    expect(body).toContain("May I push?");
    expect(body).toContain("ask the human");
  });

  test("does not duplicate rules, pack or core inside templates/python", () => {
    expect(existsSync(join(root, "templates/python/rules"))).toBe(false);
    expect(existsSync(join(root, "templates/python/tools"))).toBe(false);
  });

  test("path C allows step 3 and resumes at step C2", () => {
    const step1 = section("Step 1.", "##");
    const cLines = step1
      .split("\n")
      .filter((line) => line.includes("If the answer is **C**"));
    expect(cLines.join("\n")).toContain("Do not use steps 4 to 9");
    expect(cLines.join("\n")).not.toContain("Do not use steps 3 to 9");
    const c1 = section("Step C1.");
    expect(c1).toContain("run only step 3");
    expect(c1).toContain("continue at step C2");
  });

  test("C2 writes NAME into package.json and renames no Python paths", () => {
    const c2 = section("Step C2.");
    expect(c2).toContain("pkg.name = process.argv[2]");
    expect(c2).toContain(
      "Do not rename `pyproject.toml`, `uv.lock` or `src/app`",
    );
    const c4 = section("Step C4.");
    expect(c4).not.toContain("renamed");
  });

  test("C1 accepts a previous run after a failed C3", () => {
    const c1 = section("Step C1.");
    expect(c1).toContain("previous run");
    expect(c1).toContain("with `not-empty` plus the project name");
    expect(c1).toContain("then step C3");
  });
});

describe("INSTALL.md path D", () => {
  test("documents prerequisites and assembly with the cage", () => {
    const body = section("Path D.", "##");
    expect(body).toContain("Node 24");
    expect(body).toContain("pnpm");
    expect(body).toContain("Go 1.27");
    expect(body).toContain("templates/go/");
    expect(body).toContain("tools/adoption/");
    expect(body).toContain("rules/go/");
  });

  test("asks before overwriting, touching CI or pushing", () => {
    const body = section("Path D.", "##");
    expect(body).toContain("overwrite");
    expect(body).toContain("May I touch CI?");
    expect(body).toContain("May I push?");
    expect(body).toContain("ask the human");
  });

  test("does not duplicate rules, pack or core inside templates/go", () => {
    expect(existsSync(join(root, "templates/go/rules"))).toBe(false);
    expect(existsSync(join(root, "templates/go/tools"))).toBe(false);
  });

  test("path D allows step 3 and resumes at step D2", () => {
    const step1 = section("Step 1.", "##");
    expect(step1).toContain("**D. New Go project**");
    const dLines = step1
      .split("\n")
      .filter((line) => line.includes("If the answer is **D**"));
    expect(dLines.join("\n")).toContain("go version");
    expect(dLines.join("\n")).toContain("Path D");
    expect(dLines.join("\n")).toContain("Do not use steps 4 to 9");
    const d1 = section("Step D1.");
    expect(d1).toContain("run only step 3");
    expect(d1).toContain("continue at step D2");
  });

  test("step 2 checks Go 1.27 for path D", () => {
    const body = section("Step 2.", "##");
    expect(body).toContain("When the answer to step 1 was **D**");
    expect(body).toContain("go version");
    expect(body).toContain("Go 1.27");
  });

  test("D2 copies the Go template, pack and core and refuses a non-empty target", () => {
    const body = section("Step D2.");
    expect(body).toContain("templates/go/");
    expect(body).toContain("tools/adoption/");
    expect(body).toContain("rules/go/");
    const block = blockAfter(body, "This copies only");
    expect(block).toContain(
      'git -C "$TARGET" archive FETCH_HEAD templates/go tools/adoption rules/go | tar -x -C "$STAGE"',
    );
    expect(block).toContain('cp -R "$STAGE/templates/go/." "$TARGET/"');
    expect(block).toContain(
      'cp -R "$STAGE/tools/adoption" "$TARGET/tools/adoption"',
    );
    expect(block).toContain('cp -R "$STAGE/rules/go" "$TARGET/rules/go"');
    expect(block).toContain('git init -b main "$TARGET"');
    const check = blockAfter(body, "Check:");
    expect(check).toContain("rules/go/go-no-comments.yml");
    expect(check).toContain("packs/go/index.mts");
    expect(check).toContain('test ! -e "$TARGET/rules/core"');
    const dir = repoWith({ "go.mod": "module demo\n" });
    try {
      const result = runBlock(block, dir);
      expect(result.status).not.toBe(0);
      expect(result.err).toContain("not empty");
      expect(existsSync(join(dir, "go.mod"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("D3 installs dependencies and runs the gate", () => {
    const body = section("Step D3.");
    expect(body).toContain("go mod download");
    expect(body).toContain("pnpm install");
    expect(body).toContain("pnpm check");
    expect(body).toContain("go test -race");
  });

  test("D4 reports the Go project", () => {
    const body = section("Step D4.");
    expect(body).toContain("Mimeograph Go project installed in <TARGET>.");
    expect(body).toContain("internal/features/examplea");
  });
});

describe("adoption documentation", () => {
  test("docs/adoption.md has Configuration and Language packs", () => {
    const text = readFileSync(join(root, "docs/adoption.md"), "utf8");
    expect(text).toContain("\n## Configuration\n");
    expect(text).toContain("\n## Language packs\n");
    expect(text).toContain("sourceRoot");
    expect(text).toContain("ruleIds()");
    expect(text).toContain("extensions");
  });

  test("INSTALL.md and README.md mention mimeograph.json and packs", () => {
    const install = readFileSync(join(root, "INSTALL.md"), "utf8");
    expect(install).toContain("mimeograph.json");
    const readme = readFileSync(join(root, "README.md"), "utf8");
    expect(readme).toContain("tools/adoption/packs/");
  });
});

describe("INSTALL.md steps 5 and 6 refuse a target that has commits", () => {
  const templateFiles: Record<string, string> = {
    "sgconfig.yml": "ruleDirs: []\n",
    "package.json": '{ "name": "mimeograph" }\n',
    "AGENTS.md": "# AGENTS.md (Mimeograph)\n",
    "README.md": "# Mimeograph\n",
    "INSTALL.md": "# INSTALL.md\n",
    "docs/assets/logo-mark.svg": "<svg/>\n",
    "docs/assets/logo-wordmark.svg": "<svg/>\n",
    "docs/assets/orchestration-stack.svg": "<svg/>\n",
    "docs/assets/gate-pipeline.svg": "<svg/>\n",
    "docs/assets/adoption-ratchet.svg": "<svg/>\n",
    ".github/CODEOWNERS": "* @mar-galho\n",
    ".github/workflows/ci.yml": "name: ci\n",
  };
  const templateKept = [
    "INSTALL.md",
    "README.md",
    "docs/assets/logo-mark.svg",
    "docs/assets/logo-wordmark.svg",
    "docs/assets/orchestration-stack.svg",
    "docs/assets/gate-pipeline.svg",
    "docs/assets/adoption-ratchet.svg",
    ".github/CODEOWNERS",
  ];
  const step5 = (): string =>
    blockAfter(section("Step 5.", "##"), "The chain below");
  const step6 = (): string =>
    blockAfter(section("Step 6.", "##"), "Run the guard first:");

  test("step 5 refuses a target with a commit and deletes nothing", () => {
    const dir = repoWith(templateFiles);
    try {
      const result = runBlock(step5(), dir);
      expect(result.status).not.toBe(0);
      expect(result.out).not.toContain("step5-ok");
      expect(result.err).toContain("already has commits");
      for (const path of templateKept) {
        expect(existsSync(join(dir, path))).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("step 5 still runs on a target with no commit", () => {
    const dir = repoWith(templateFiles, false);
    try {
      const result = runBlock(step5(), dir);
      expect(result.status).toBe(0);
      expect(result.out).toBe("step5-ok\n");
      expect(existsSync(join(dir, "INSTALL.md"))).toBe(false);
      expect(existsSync(join(dir, "docs/assets"))).toBe(false);
      expect(existsSync(join(dir, ".github/CODEOWNERS"))).toBe(false);
      expect(existsSync(join(dir, ".github/workflows/ci.yml"))).toBe(true);
      expect(existsSync(join(dir, "README.md"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("step 6 refuses a target with a commit", () => {
    const dir = repoWith(templateFiles);
    try {
      const result = runBlock(step6(), dir);
      expect(result.status).not.toBe(0);
      expect(result.out).not.toContain("guard-ok");
      expect(result.err).toContain("already has commits");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("step 6 guard still passes on a target with no commit", () => {
    const dir = repoWith(templateFiles, false);
    try {
      const result = runBlock(step6(), dir);
      expect(result.status).toBe(0);
      expect(result.out).toBe("guard-ok\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("INSTALL.md path B Rust", { timeout: 60_000 }, () => {
  test("documents Rust detection, mandatory rust pack, probe and scope", () => {
    const b1 = section("Step B1.");
    expect(b1).toContain("Cargo.toml");
    expect(b1).toContain("rust-repo");
    expect(b1).toContain("no-package-json");
    const b3 = section("Step B3.");
    expect(b3).toContain("rules/rust/sgconfig.yml");
    expect(b3).toContain("tools/adoption/");
    const b3a = section("Step B3a.");
    expect(b3a).toContain('"packs": ["rust"]');
    expect(b3a).toContain('"packs": ["typescript", "rust"]');
    expect(b3a).toContain(
      "even when the code lives in `src/` and `package.json` already exists",
    );
    expect(b3a).toContain("sourceRoot");
    expect(b3a).toContain("node_modules/");
    expect(b3a).toContain("target/");
    expect(b3a).toContain("git ls-files -co --exclude-standard");
    const b3b = section("Step B3b.");
    expect(b3b).toContain(
      '"Posso criar um package.json só para a gaiola (Node 24, sem mudar o projeto Rust)?"',
    );
    const b4 = section("Step B4.");
    expect(b4).toContain("0.51.3");
    expect(b4).toContain("divergence:");
    expect(b4).toContain("authorization");
    expect(b4).toContain(
      '"ast:test": "ast-grep test -c rules/rust/sgconfig.yml"',
    );
    expect(b4).toContain(
      '"ast:test": "ast-grep test && ast-grep test -c rules/rust/sgconfig.yml"',
    );
    expect(b4).toContain("node_modules/");
    expect(b4).toContain("target/");
    expect(b4).toContain("allowBuilds:");
    const b5 = section("Step B5.");
    expect(b5).toContain("ast-grep-ignore");
    expect(b5).toContain("#[allow(...)]");
    expect(b5).toContain("#[expect(...)]");
    expect(b5).toContain("writes no baseline");
    expect(b5).toContain("inherited");
    expect(b5).toContain("ask for authorization");
    const b6 = section("Step B6.");
    expect(b6).toContain("mimeograph-probe.rs");
    expect(b6).toContain("STRICT mimeograph-probe.rs: rs-no-comments x1");
    expect(b6).toContain("with or without `package.json`");
    expect(b6).toContain("git check-ignore");
    expect(b6).toContain("target/");
  });

  test("B1 detects pure and mixed Rust repositories and a dirty tree", () => {
    const block = blockAfter(section("Step B1."), "Ask the human");
    const pure = repoWith({
      "Cargo.toml":
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2024"\n',
      "src/lib.rs": "pub fn probe() -> u8 { 42 }\n",
      ".gitignore": "target/\n",
    });
    try {
      const clean = runBlock(block, pure);
      expect(clean.status).toBe(0);
      expect(clean.out).toBe("no-package-json\nrust-repo\nb1-done\n");
      writeFileSync(join(pure, "stray.txt"), "x\n");
      const dirty = runBlock(block, pure);
      expect(dirty.status).toBe(0);
      expect(dirty.out).toBe(
        "dirty-tree\nno-package-json\nrust-repo\nb1-done\n",
      );
    } finally {
      rmSync(pure, { recursive: true, force: true });
    }
    const mixed = repoWith({
      "package.json": "{}\n",
      "Cargo.toml": '[package]\nname = "app"\nversion = "0.1.0"\n',
      "src/index.ts": "export const x = 1;\n",
      "src/lib.rs": "pub fn probe() -> u8 { 42 }\n",
    });
    try {
      const result = runBlock(block, mixed);
      expect(result.status).toBe(0);
      expect(result.out).toBe("rust-repo\nb1-done\n");
    } finally {
      rmSync(mixed, { recursive: true, force: true });
    }
  });

  test("B1 ignores tracked Rust files inside node_modules and root target", () => {
    const dir = repoWith({
      "package.json": "{}\n",
      "src/index.ts": "export {};\n",
      "node_modules/lib/tool.rs": "pub fn tool() {}\n",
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

  test("B3 copies the complete rules tree and tooling from the local repository", () => {
    const dir = copyBaseRepo();
    const copyBlock = shBlocks(section("Step B3."))[0];
    if (copyBlock === undefined) {
      throw new Error("B3 has no copy block");
    }
    const local = localGitEnv();
    try {
      const copy = runBlock(copyBlock, dir, local.env);
      expect(copy.status).toBe(0);
      expect(existsSync(join(dir, "sgconfig.yml"))).toBe(true);
      expect(existsSync(join(dir, "rules/rust/sgconfig.yml"))).toBe(true);
      expect(existsSync(join(dir, "rules/rust/rs-no-comments.yml"))).toBe(true);
      expect(existsSync(join(dir, "rules/core/no-comments.yml"))).toBe(true);
      expect(existsSync(join(dir, "tools/adoption/packs/rust/index.mts"))).toBe(
        true,
      );
      const check = runBlock(blockAfter(section("Step B3."), "Check:"), dir);
      expect(check.status).toBe(0);
      expect(check.out).toBe("ok\nonly-new-paths\n");
    } finally {
      local.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B3a and B3b JSON materialize pure and mixed Rust targets and pnpm ast:test passes", () => {
    const b3a = firstJson(section("Step B3a."));
    const cargo =
      '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2024"\nrust-version = "1.99.1"\n';
    const cases: Array<{
      name: string;
      files: Record<string, string>;
      packs: string[];
      astTest: string;
    }> = [
      {
        name: "pure",
        files: {},
        packs: ["rust"],
        astTest: "ast-grep test -c rules/rust/sgconfig.yml",
      },
      {
        name: "mixed",
        files: { "src/index.ts": "export const x = 1;\n" },
        packs: ["typescript", "rust"],
        astTest: "ast-grep test && ast-grep test -c rules/rust/sgconfig.yml",
      },
    ];
    for (const item of cases) {
      const dir = plainDir({
        "Cargo.toml": cargo,
        "src/lib.rs": "pub fn probe() -> u8 { 42 }\n",
        ".gitignore": "node_modules/\ntarget/\n",
        ...item.files,
      });
      try {
        copyRustCage(dir);
        linkNodeModules(dir);
        writeJson(join(dir, "mimeograph.json"), {
          ...b3a,
          sourceRoot: "src",
          packs: item.packs,
        });
        writeJson(join(dir, "package.json"), rustPackage(item.astTest));
        if (item.name === "pure") {
          const check = runBlock(
            blockAfter(section("Step B3b."), "Check:"),
            dir,
          );
          expect(check.status).toBe(0);
          expect(check.out).toBe(
            "true\npnpm@12.23.0\n0.51.3\ntrue\ntrue\ntrue\n",
          );
        }
        const astTest = runPnpmScript(dir, "ast:test");
        if (astTest.status !== 0) {
          throw new Error(
            `pnpm ast:test failed for ${item.name}: ${astTest.out}${astTest.err}`,
          );
        }
        expect(astTest.status).toBe(0);
        expect(astTest.out).not.toContain("FAIL");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("B4 keeps @ast-grep/cli at 0.51.3 and reports a divergent existing version", () => {
    const guard = shBlocks(section("Step B4.")).find((block) =>
      block.includes("ast-grep-version-ok"),
    );
    if (guard === undefined) {
      throw new Error("B4 has no version guard block");
    }
    const declared = plainDir({
      "src/lib.rs": "pub fn probe() -> u8 { 42 }\n",
    });
    writeJson(join(declared, "package.json"), {
      name: "demo",
      devDependencies: { "@ast-grep/cli": "0.50.0" },
    });
    writeJson(join(declared, "mimeograph.json"), {
      version: 1,
      sourceRoot: "src",
      packs: ["rust"],
    });
    try {
      const before = readFileSync(join(declared, "package.json"), "utf8");
      const result = runBlock(guard, declared);
      expect(result.status).not.toBe(0);
      expect(result.err).toContain("divergence:");
      expect(result.err).toContain("0.50.0");
      expect(result.err).toContain("0.51.3");
      expect(result.err).toContain("ask authorization");
      expect(readFileSync(join(declared, "package.json"), "utf8")).toBe(before);
    } finally {
      rmSync(declared, { recursive: true, force: true });
    }
    const resolved = plainDir({
      "src/lib.rs": "pub fn probe() -> u8 { 42 }\n",
    });
    writeJson(join(resolved, "package.json"), {
      name: "demo",
      devDependencies: { "@ast-grep/cli": "0.51.3" },
    });
    writeJson(join(resolved, "mimeograph.json"), {
      version: 1,
      sourceRoot: "src",
      packs: ["rust"],
    });
    try {
      mkdirSync(join(resolved, "node_modules/@ast-grep/cli"), {
        recursive: true,
      });
      writeJson(join(resolved, "node_modules/@ast-grep/cli/package.json"), {
        name: "@ast-grep/cli",
        version: "0.50.0",
      });
      const result = runBlock(guard, resolved);
      expect(result.status).not.toBe(0);
      expect(result.err).toContain("divergence:");
      expect(result.err).toContain("0.50.0");
    } finally {
      rmSync(resolved, { recursive: true, force: true });
    }
    const accepted = plainDir({
      "src/lib.rs": "pub fn probe() -> u8 { 42 }\n",
    });
    writeJson(join(accepted, "package.json"), {
      name: "demo",
      devDependencies: { "@ast-grep/cli": "0.51.3" },
    });
    writeJson(join(accepted, "mimeograph.json"), {
      version: 1,
      sourceRoot: "src",
      packs: ["rust"],
    });
    try {
      const result = runBlock(guard, accepted);
      expect(result.status).toBe(0);
      expect(result.out).toContain("ast-grep-version-ok 0.51.3");
    } finally {
      rmSync(accepted, { recursive: true, force: true });
    }
  });

  test("B5 refuses preexisting Rust suppressions without writing a baseline", () => {
    const original = "#[allow(dead_code)]\npub fn allowed() {}\n";
    const dir = rustAdoptionRepo({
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
        block.includes("pnpm ast; echo"),
    );
    const remove = blocks.find((block) =>
      block.includes("rm -f mimeograph-probe.rs"),
    );
    if (guard === undefined || probe === undefined || remove === undefined) {
      throw new Error("missing Rust probe blocks in B6");
    }
    const dir = rustAdoptionRepo({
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
    const ignored = copyBaseRepo();
    writeFileSync(
      join(ignored, ".gitignore"),
      "node_modules/\ntarget/\nmimeograph-probe.rs\n",
    );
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

describe("INSTALL.md path E", { timeout: 60_000 }, () => {
  test("documents native prerequisites, assembly markers and toolchain gate", () => {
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
    expect(step2).toContain("1.99.1");
    expect(step2).toContain("rustfmt");
    expect(step2).toContain("clippy");
    const body = section("Path E.", "##");
    expect(body).toContain("mimeograph");
    expect(body).toContain("mimeograph.json");
    expect(body).toContain("python3");
    expect(body).toContain("rustup");
    expect(body).toContain("1.99.1");
    expect(body).toContain("templates/rust/");
    expect(body).toContain("Cargo.toml");
    expect(body).toContain("does not need Node");
    expect(body).toContain("does not copy `tools/adoption/`");
    expect(body).toContain("`rules/rust/`");
    expect(body).toContain("`sgconfig.yml`");
    expect(body).toContain("overwrite");
    expect(body).toContain("May I touch CI?");
    expect(body).toContain("May I push?");
    expect(body).toContain("ask the human");
    expect(body).not.toContain("Node 24");
    expect(body).not.toContain("pnpm check");
    expect(body).not.toContain("pnpm install");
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
    expect(tools).toContain("rustup --version");
    expect(tools).toContain("rustc --version");
    expect(tools).toContain("cargo fmt --version");
    expect(tools).toContain("cargo clippy --version");
    expect(tools).not.toContain("node");
    expect(tools).not.toContain("pnpm");
    expect(tools).not.toContain("package.json");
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
    expect(copy).not.toContain("tools/adoption");
    expect(copy).not.toContain("rules/rust");
    expect(copy).not.toContain("sgconfig.yml");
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
    expect(check).toContain('test ! -e "$TARGET/sgconfig.yml"');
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
      const scan = spawnSync(
        process.env.MIMEOGRAPH_BIN ?? "mimeograph",
        ["scan"],
        {
          cwd: target,
          encoding: "utf8",
          env: { ...process.env, NO_COLOR: "1" },
        },
      );
      expect(scan.status).toBe(0);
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
