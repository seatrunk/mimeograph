import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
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

const nativeGate =
  "uv run ruff check && uv run ruff format --check && mimeograph scan && uv run ty check --error-on-warning && uv run pytest";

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

function runScan(dir: string): { status: number; text: string } {
  const env = { ...process.env, NO_COLOR: "1" };
  const result = spawnSync(
    process.env.MIMEOGRAPH_BIN ?? "mimeograph",
    ["scan"],
    {
      cwd: dir,
      encoding: "utf8",
      env,
    },
  );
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

function expectNativeGate(doc: string): void {
  expect(doc).not.toMatch(/\bpnpm\b/);
  expect(doc).not.toMatch(/\bPyright\b/);
  expect(doc).not.toContain("pyright --warnings");
  expect(doc).toContain(nativeGate);
  for (const expected of [
    "mimeograph scan",
    "mimeograph init",
    "mimeograph update",
    "uv run ruff format",
    "uv run ty check --error-on-warning",
    "uv run pytest",
    "# ty: ignore",
    "# noqa",
    "# type: ignore",
    "# pyright:",
    "ast-grep-ignore",
  ]) {
    expect(doc).toContain(expected);
  }
}

describe.concurrent(
  "python template adoption ratchet",
  { timeout: 60_000 },
  () => {
    test("clean assembled template passes mimeograph scan", () => {
      withTemplate({}, (dir) => {
        const result = runScan(dir);
        expect(result.status).toBe(0);
        expect(result.text).toBe("");
      });
    });

    test.each(pythonRuleIds())(
      "violation of %s fails mimeograph scan",
      (id) => {
        const violation = violations[id];
        if (violation === undefined) {
          throw new Error(`missing violation fixture for ${id}`);
        }
        withTemplate(
          { files: { [violation.path]: violation.content } },
          (dir) => {
            const result = runScan(dir);
            expect(result.status).not.toBe(0);
            expect(result.text).toContain(id);
          },
        );
      },
    );

    test("violation of py-symlink-in-src fails mimeograph scan", () => {
      withTemplate(
        { symlinks: { "src/app/shared/link.py": "text.py" } },
        (dir) => {
          const result = runScan(dir);
          expect(result.status).not.toBe(0);
          expect(result.text).toContain("py-symlink-in-src");
        },
      );
    });

    test("ty suppression comments fail mimeograph scan", () => {
      for (const comment of [
        "# ty: ignore",
        "# ty: ignore[invalid-assignment]",
      ]) {
        withTemplate(
          {
            files: {
              "src/app/shared/probe.py": `value = 1  ${comment}\n`,
            },
          },
          (dir) => {
            const result = runScan(dir);
            expect(result.status).toBe(1);
            expect(result.text).toContain("suppression is prohibited");
            expect(result.text).toContain("src/app/shared/probe.py");
          },
        );
      }
    });

    test("ty suppression text inside a string literal is accepted", () => {
      withTemplate(
        {
          files: {
            "src/app/shared/probe.py": 'text = "ty: ignore"\n',
          },
        },
        (dir) => {
          const result = runScan(dir);
          expect(result.status).toBe(0);
        },
      );
    });

    test("template does not ship Node, pnpm or ast-grep files", () => {
      for (const path of [
        "package.json",
        "pnpm-workspace.yaml",
        "sgconfig.yml",
      ]) {
        expect(existsSync(join(root, "templates/python", path))).toBe(false);
      }
      const gitignore = readFileSync(
        join(root, "templates/python/.gitignore"),
        "utf8",
      );
      expect(gitignore).not.toContain("node_modules");
    });

    test("pyproject configures ty 1.5.0 without pyright", () => {
      const pyproject = readFileSync(
        join(root, "templates/python/pyproject.toml"),
        "utf8",
      );
      expect(tomlSection(pyproject, "tool.pyright")).toBe("");
      expect(pyproject).not.toContain("[tool.pyright]");
      const dev = tomlSection(pyproject, "dependency-groups");
      expect(dev).toContain('"ty==1.5.0"');
      const environment = tomlSection(pyproject, "tool.ty.environment");
      expect(environment).toContain('python-version = "3.13"');
      const src = tomlSection(pyproject, "tool.ty.src");
      expect(src).toContain('include = ["src", "tests"]');
      const lock = readFileSync(
        join(root, "templates/python/uv.lock"),
        "utf8",
      );
      expect(lock).toContain('name = "ty"');
      expect(lock).toContain('version = "1.5.0"');
    });

    test("template README.md and AGENTS.md document the native gate", () => {
      expectNativeGate(
        readFileSync(join(root, "templates/python/README.md"), "utf8"),
      );
      const agents = readFileSync(
        join(root, "templates/python/AGENTS.md"),
        "utf8",
      );
      expectNativeGate(agents);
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
