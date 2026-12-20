import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function repoWith(files: Record<string, string>, commit = true): string {
  const dir = mkdtempSync(join(tmpdir(), "install-doc-"));
  const git = (...args: string[]): void => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    }
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  if (commit) {
    git("add", "-A", "-f");
    git("commit", "-q", "-m", "base");
  }
  return dir;
}

function runBlock(
  block: string,
  target: string,
): { status: number; out: string; err: string } {
  const result = spawnSync("sh", ["-c", block], {
    cwd: tmpdir(),
    encoding: "utf8",
    env: { ...process.env, TARGET: target, NAME: "demo-app" },
  });
  return {
    status: result.status ?? -1,
    out: result.stdout,
    err: result.stderr,
  };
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
      "`.gitignore` (if created or edited on a Python or Go repository)",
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
    expect(body).toContain("does not go through the ratchet");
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
      "`.gitignore` (if created or edited on a Python or Go repository)",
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
    ".github/CODEOWNERS": "* @mar-galho\n",
    ".github/workflows/ci.yml": "name: ci\n",
  };
  const templateKept = [
    "INSTALL.md",
    "README.md",
    "docs/assets/logo-mark.svg",
    "docs/assets/logo-wordmark.svg",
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
