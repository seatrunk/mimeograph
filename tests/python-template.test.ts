import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { copyTree } from "./adoption-repo.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

function tomlSection(text: string, name: string): string {
  const lines = text.split("\n");
  const start = lines.indexOf(`[${name}]`);
  if (start === -1) {
    return "";
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("["));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

function pythonRuleIds(): string[] {
  return readdirSync(join(root, "rules/python"))
    .filter((name) => name.endsWith(".yml"))
    .map((name) => {
      const text = readFileSync(join(root, "rules/python", name), "utf8");
      const match = /^id:\s*(\S+)\s*$/m.exec(text);
      if (match === null) {
        throw new Error(`missing rule id in ${name}`);
      }
      return match[1] ?? "";
    })
    .sort();
}

const violations: Record<string, { path: string; content: string }> = {
  "py-feature-boundaries": {
    path: "src/app/features/example_b/probe.py",
    content: "from app.features.example_a.core import f\n",
  },
  "py-import-literal": {
    path: "src/app/shared/probe.py",
    content: "import runpy\n",
  },
  "py-no-comments": {
    path: "src/app/shared/probe.py",
    content: "x = 1  # forbidden\n",
  },
  "py-no-docstrings": {
    path: "src/app/shared/probe.py",
    content: '"loose"\n',
  },
  "py-no-shadow-builtin-exception": {
    path: "src/app/shared/probe.py",
    content: "TimeoutError = 1\n",
  },
  "py-no-swallowed-except": {
    path: "src/app/shared/probe.py",
    content:
      "def probe() -> None:\n    try:\n        f()\n    except ValueError:\n        pass\n",
  },
  "py-shared-boundaries": {
    path: "src/app/shared/probe.py",
    content: "from app.features import example_a\n",
  },
  "py-string-escape": {
    path: "src/app/shared/probe.py",
    content: 'text = "\\x41"\n',
  },
};

interface Extra {
  files?: Record<string, string>;
  symlinks?: Record<string, string>;
}

function assembleTemplate(extra: Extra = {}): string {
  const parent = mkdtempSync(join(tmpdir(), "python-template-"));
  const dir = join(parent, "repo");
  cpSync(join(root, "templates/python"), dir, { recursive: true });
  mkdirSync(join(dir, "tools"), { recursive: true });
  cpSync(join(root, "tools/adoption"), join(dir, "tools/adoption"), {
    recursive: true,
  });
  mkdirSync(join(dir, "rules"), { recursive: true });
  cpSync(join(root, "rules/python"), join(dir, "rules/python"), {
    recursive: true,
  });
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  for (const [path, content] of Object.entries(extra.files ?? {})) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  for (const [path, target] of Object.entries(extra.symlinks ?? {})) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    symlinkSync(target, join(dir, path));
  }
  return dir;
}

function runAst(dir: string): { status: number; text: string } {
  const env = { ...process.env };
  env.PATH = `${join(root, "node_modules", ".bin")}:${env.PATH ?? ""}`;
  env.NO_COLOR = "1";
  const result = spawnSync("pnpm", ["ast"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  return {
    status: result.status ?? -1,
    text: `${result.stdout}${result.stderr}`,
  };
}

function withTemplate<T>(extra: Extra, body: (dir: string) => T): T {
  const dir = assembleTemplate(extra);
  try {
    return body(dir);
  } finally {
    rmSync(dirname(dir), { recursive: true, force: true });
  }
}

describe.concurrent(
  "python template adoption ratchet",
  { timeout: 60_000 },
  () => {
    test("clean assembled template passes pnpm ast", () => {
      withTemplate({}, (dir) => {
        const result = runAst(dir);
        expect(result.status).toBe(0);
      });
    });

    test.each(pythonRuleIds())("violation of %s fails pnpm ast", (id) => {
      const violation = violations[id];
      if (violation === undefined) {
        throw new Error(`missing violation fixture for ${id}`);
      }
      withTemplate(
        { files: { [violation.path]: violation.content } },
        (dir) => {
          const result = runAst(dir);
          expect(result.status).not.toBe(0);
          expect(result.text).toContain(id);
        },
      );
    });

    test("violation of py-symlink-in-src fails pnpm ast", () => {
      withTemplate(
        { symlinks: { "src/app/shared/link.py": "text.py" } },
        (dir) => {
          const result = runAst(dir);
          expect(result.status).not.toBe(0);
          expect(result.text).toContain("py-symlink-in-src");
        },
      );
    });

    test("template allows the ast-grep build script in pnpm workspace", () => {
      const workspace = readFileSync(
        join(root, "templates/python/pnpm-workspace.yaml"),
        "utf8",
      );
      expect(workspace).toContain("allowBuilds:");
      expect(workspace).toContain('"@ast-grep/cli": true');
    });

    test("pyproject points pyright at the root virtual environment", () => {
      const pyproject = readFileSync(
        join(root, "templates/python/pyproject.toml"),
        "utf8",
      );
      const pyright = tomlSection(pyproject, "tool.pyright");
      expect(pyright).toContain('venvPath = "."');
      expect(pyright).toContain('venv = ".venv"');
    });

    test("template typecheck treats pyright warnings as errors", () => {
      const manifest = JSON.parse(
        readFileSync(join(root, "templates/python/package.json"), "utf8"),
      ) as { scripts: { typecheck?: string } };
      expect(manifest.scripts.typecheck).toBe("pyright --warnings");
    });

    test("template AGENTS.md forbids Any and restricted imports", () => {
      const agents = readFileSync(
        join(root, "templates/python/AGENTS.md"),
        "utf8",
      );
      expect(agents).toContain("No `Any`");
      expect(agents).toContain("`import runpy`");
      expect(agents).toContain("`import builtins`");
    });

    test("snapshot ignores ENOENT only under .git", () => {
      withTemplate({}, (dir) => {
        const underGit = join(dir, ".git", "x");
        expect(() => copyTree(underGit, join(dir, "a"))).not.toThrow();
        const outsideGit = join(dir, "x");
        expect(() => copyTree(outsideGit, join(dir, "b"))).toThrow();
      });
    });
  },
);
