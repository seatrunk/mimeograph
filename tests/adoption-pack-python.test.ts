import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  adopted,
  assertNativeRepository,
  baselineFile,
  withRepo,
} from "./adoption-repo.ts";

const pythonConfig = JSON.stringify({
  version: 1,
  sourceRoot: "src",
  packs: ["python"],
});

const legacyPython: Record<string, string> = {
  "mimeograph.json": pythonConfig,
  "src/legacy/old.py": "# one\nx = 1  # two\n",
  "src/clean.py": "x = 1\n",
};

describe.concurrent("python adoption pack", { timeout: 120_000 }, () => {
  test("scans .py and .pyi files with py-prefixed rules", () =>
    withRepo(
      {
        "mimeograph.json": pythonConfig,
        "src/bad_comment.py": "# forbidden comment\n",
        "src/bad_docstring.py": '"module docstring"\n',
        "src/bad_except.py":
          "try:\n    value = 1\nexcept ValueError:\n    pass\n",
        "src/bad_import.py":
          'import importlib\nname = "x"\nimportlib.import_module(name)\n',
        "src/bad_escape.py": 'value = "\\x41"\n',
        "src/bad_shadow.py": "Exception = 1\n",
        "src/pkg/features/alpha/bad_relative.py": "from ..beta import value\n",
        "src/pkg/shared/bad_shared.py": "from pkg.features import value\n",
        "src/stub.pyi": "# forbidden comment\n",
      },
      (repo) => {
        const init = repo.adoption("init");
        expect(init.status).toBe(0);
        const baseline = repo.baseline();
        expect(baseline["src/stub.pyi"]).toEqual({ "py-no-comments": 1 });
        const rules = [
          ...new Set(
            Object.values(baseline).flatMap((entries) => Object.keys(entries)),
          ),
        ].sort();
        expect(rules).toEqual([
          "py-feature-boundaries",
          "py-import-literal",
          "py-no-comments",
          "py-no-docstrings",
          "py-no-shadow-builtin-exception",
          "py-no-swallowed-except",
          "py-shared-boundaries",
          "py-string-escape",
        ]);
      },
    ));

  test("init records Python violations and scan passes after committing", () =>
    withRepo(legacyPython, (repo) => {
      const init = repo.adoption("init");
      expect(init.status).toBe(0);
      expect(init.text).toContain("wrote adoption/baseline.json");
      expect(repo.baseline()).toEqual({
        "src/legacy/old.py": { "py-no-comments": 2 },
      });
      repo.commit("adopt");
      const scan = repo.adoption("scan");
      expect(scan.status).toBe(0);
      expect(scan.text).toContain("adoption: ok");
    }));

  test("a new Python file with a comment is STRICT", () =>
    withRepo(legacyPython, (repo) => {
      adopted(repo);
      repo.write({
        "src/new.py": "# nope\nx = 1\n",
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("STRICT src/new.py: py-no-comments x1");
    }));

  test("an untouched Python file with more violations than allowed is NEW", () =>
    withRepo(legacyPython, (repo) => {
      adopted(repo);
      repo.write({
        [baselineFile]: repo
          .read(baselineFile)
          .replace('"py-no-comments": 2', '"py-no-comments": 1'),
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "NEW    src/legacy/old.py: py-no-comments x2, baseline allows 1",
      );
    }));

  test("raising the Python baseline is GROWTH against the base", () =>
    withRepo(legacyPython, (repo) => {
      adopted(repo);
      repo.write({
        [baselineFile]: repo
          .read(baselineFile)
          .replace('"py-no-comments": 2', '"py-no-comments": 3'),
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "GROWTH src/legacy/old.py: py-no-comments x3 in adoption/baseline.json, 2 at the base",
      );
    }));

  test("cleaning a Python file is STALE and update drops the entry", () =>
    withRepo(legacyPython, (repo) => {
      adopted(repo);
      repo.write({ "src/legacy/old.py": "x = 1\n" });
      const stale = repo.adoption("scan");
      expect(stale.status).toBe(1);
      expect(stale.text).toContain(
        "STALE  src/legacy/old.py: py-no-comments x0, baseline still lists 2",
      );
      const update = repo.adoption("update");
      expect(update.status).toBe(0);
      expect(repo.baseline()).toEqual({});
      const after = repo.adoption("scan");
      expect(after.status).toBe(0);
      expect(after.text).toContain("adoption: ok");
    }));

  test.each(["ast-grep-ignore", "noqa", "type: ignore", "pyright:", "ty:"])(
    "a Python comment containing %s is rejected as a suppression",
    (marker) =>
      withRepo(
        {
          ...legacyPython,
          "src/suppressed.py": `x = 1  # ${marker}\n`,
        },
        (repo) => {
          const result = repo.adoption("scan");
          expect(result.status).toBe(1);
          expect(result.text).toContain(
            "src/suppressed.py: suppression is prohibited",
          );
          expect(repo.exists(baselineFile)).toBe(false);
        },
      ),
  );

  test.each(["# ty: ignore", "# ty: ignore[invalid-assignment]"])(
    "a Python comment %s is rejected as a suppression in .py and .pyi",
    (comment) =>
      withRepo(
        {
          "mimeograph.json": pythonConfig,
          "src/bare.py": `value = 1  ${comment}\n`,
          "src/stub.pyi": `value: int = 1  ${comment}\n`,
        },
        (repo) => {
          const result = repo.adoption("scan");
          expect(result.status).toBe(1);
          expect(result.stderr).toBe(
            [
              `src/bare.py: suppression is prohibited: remove the ast-grep-ignore comment and fix the rule violation.`,
              `src/stub.pyi: suppression is prohibited: remove the ast-grep-ignore comment and fix the rule violation.`,
              "",
            ].join("\n"),
          );
          expect(result.stdout).toBe("");
          expect(repo.exists(baselineFile)).toBe(false);
        },
      ),
  );

  test("a Python string containing suppression text is not a suppression", () =>
    withRepo(
      {
        "mimeograph.json": pythonConfig,
        "src/clean.py":
          'text = "ast-grep-ignore noqa type: ignore pyright: ty:"\n',
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(0);
      },
    ));

  test("a symlink inside src is reported as py-symlink-in-src", () =>
    withRepo(
      {
        ...legacyPython,
        "lib/target.py": "y = 1\n",
      },
      (repo) => {
        repo.link("src/link.py", "../lib/target.py");
        const scan = repo.adoption("scan");
        expect(scan.status).toBe(1);
        expect(scan.text).toContain("src/link.py: py-symlink-in-src");
        const init = repo.adoption("init");
        expect(init.status).toBe(0);
        expect(repo.baseline()["src/link.py"]).toEqual({
          "py-symlink-in-src": 1,
        });
      },
    ));

  test("typescript and python packs add counts without an id collision", () =>
    withRepo(
      {
        "mimeograph.json": JSON.stringify({
          version: 1,
          sourceRoot: "src",
          packs: ["typescript", "python"],
        }),
        "src/a.ts": "// one\n// two\nexport const a = 1;\n",
        "src/b.py": "# one\n# two\nx = 1\n",
      },
      (repo) => {
        const init = repo.adoption("init");
        expect(init.status).toBe(0);
        expect(repo.baseline()).toEqual({
          "src/a.ts": { "no-comments": 2 },
          "src/b.py": { "py-no-comments": 2 },
        });
        repo.commit("adopt");
        const scan = repo.adoption("scan");
        expect(scan.status).toBe(0);
        expect(scan.text).toContain("adoption: ok");
      },
    ));

  function outsideGitScenario(
    binary = process.env.MIMEOGRAPH_BIN ?? "mimeograph",
  ): void {
    assertNativeRepository();
    const parent = mkdtempSync(join(tmpdir(), "python-pack-"));
    const dir = join(parent, "repo");
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, "mimeograph.json"), pythonConfig);
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src/clean.py"), "x = 1\n");
      const site = join(dir, ".venv/lib/python3.13/site-packages");
      mkdirSync(site, { recursive: true });
      writeFileSync(join(site, "site.py"), "# forbidden\n");
      const env = {
        ...process.env,
        NO_COLOR: "1",
      };
      for (const entry of ["rules", "sgconfig.yml", "tools", "node_modules"]) {
        expect(existsSync(join(dir, entry))).toBe(false);
      }
      const runScan = () =>
        spawnSync(binary, ["scan"], {
          cwd: dir,
          encoding: "utf8",
          env,
        });
      const rootOnly = runScan();
      expect(rootOnly.status).toBe(0);
      const nestedVenv = join(dir, "pkg/.venv");
      mkdirSync(nestedVenv, { recursive: true });
      writeFileSync(join(nestedVenv, "nested.py"), "# forbidden\n");
      const nested = runScan();
      const output = `${nested.stdout ?? ""}${nested.stderr ?? ""}`;
      expect(nested.status).toBe(1);
      expect(output).toContain("pkg/.venv/nested.py");
      expect(output).toContain("py-no-comments");
      expect(output).not.toContain(".venv/lib");
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }

  test("scan outside a git repository ignores the root .venv and scans nested ones", () => {
    outsideGitScenario();
  });

  test("scan outside a git repository runs the configured binary without repository tool files", () => {
    const binDir = mkdtempSync(join(tmpdir(), "mimeograph-bin-"));
    try {
      const binary = join(binDir, "mimeograph");
      writeFileSync(
        binary,
        [
          "#!/bin/sh",
          "if [ -d pkg/.venv ]; then",
          "  printf '%s\\n' 'pkg/.venv/nested.py: py-no-comments' >&2",
          "  exit 1",
          "fi",
          "exit 0",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      outsideGitScenario(binary);
    } finally {
      rmSync(binDir, { recursive: true, force: true });
    }
  });
});
