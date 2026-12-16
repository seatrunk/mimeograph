import { spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import { adopted, baselineFile, legacy, withRepo } from "./adoption-repo.ts";

describe.concurrent("adoption cli", { timeout: 120_000 }, () => {
  test("without a baseline it is the plain strict scan", () =>
    withRepo(legacy, (repo) => {
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("no-comments");
      expect(result.text).not.toContain("adoption:");
    }));

  test("without a baseline a clean repository passes", () =>
    withRepo({ "src/clean.ts": legacy["src/clean.ts"] ?? "" }, (repo) => {
      expect(repo.adoption("scan").status).toBe(0);
    }));

  test("init records comments, a cross-feature import and an empty catch per file and rule", () =>
    withRepo(legacy, (repo) => {
      const result = repo.adoption("init");
      expect(result.status).toBe(0);
      expect(repo.baseline()).toEqual({
        "src/app/main.ts": { "feature-public-api-only": 1 },
        "src/legacy/a.ts": { "no-comments": 2, "no-swallowed-catch": 1 },
        "src/legacy/b.ts": { "no-comments": 1 },
      });
    }));

  test("the written baseline is Prettier-stable", () =>
    withRepo(legacy, (repo) => {
      repo.adoption("init");
      const result = spawnSync("prettier", ["--check", baselineFile], {
        cwd: repo.dir,
        encoding: "utf8",
        env: repo.env({}),
      });
      expect(result.status).toBe(0);
    }));

  test("init refuses to overwrite an existing baseline", () =>
    withRepo(legacy, (repo) => {
      repo.adoption("init");
      const before = repo.read(baselineFile);
      repo.write({
        "src/legacy/b.ts": "// one\n// two\nexport const b = 1;\n",
      });
      const result = repo.adoption("init");
      expect(result.status).toBe(1);
      expect(result.text).toContain("already exists");
      expect(repo.read(baselineFile)).toBe(before);
    }));

  test("the adoption branch itself passes: legacy violations are allowed once baselined", () =>
    withRepo(legacy, (repo) => {
      repo.git("switch", "-q", "-c", "adopt");
      repo.adoption("init");
      const result = repo.adoption("scan");
      expect(result.text).toContain("adoption: ok");
      expect(result.status).toBe(0);
      repo.commit("adopt");
      expect(repo.adoption("scan").status).toBe(0);
    }));

  test("a branch that changes nothing passes", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      const result = repo.adoption("scan");
      expect(result.status).toBe(0);
      expect(result.text).toContain("0 changed file(s)");
    }));

  test("a new file with a comment fails, committed or not", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({ "src/new.ts": "// nope\nexport const n = 1;\n" });
      const dirty = repo.adoption("scan");
      expect(dirty.status).toBe(1);
      expect(dirty.text).toContain("STRICT src/new.ts: no-comments x1");
      repo.commit("add new");
      const committed = repo.adoption("scan");
      expect(committed.status).toBe(1);
      expect(committed.text).toContain("STRICT src/new.ts");
    }));

  test("a new clean file passes", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({ "src/new.ts": "export const n = 1;\n" });
      expect(repo.adoption("scan").status).toBe(0);
      repo.commit("add new");
      expect(repo.adoption("scan").status).toBe(0);
    }));

  test("a new file that violates the boundary and catch rules fails", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/new.ts":
          'import { y } from "../features/y/inner.ts";\n\nexport function f(): unknown {\n  try {\n    return y;\n  } catch (e) {}\n  return undefined;\n}\n',
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/new.ts: feature-public-api-only",
      );
      expect(result.text).toContain("STRICT src/new.ts: no-swallowed-catch");
    }));

  test("a new file importing outside src or with an unknown hash specifier is strict", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/new-relative.ts":
          'import { s } from "../lib/s.ts";\n\nexport const probe = s;\n',
        "src/new-hash.ts":
          'import { x } from "#lib/x";\n\nexport const probe = x;\n',
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/new-relative.ts: relative-outside-src x1",
      );
      expect(result.text).toContain(
        "STRICT src/new-hash.ts: import-hash-specifier x1",
      );
    }));

  test("a new file importing an absolute specifier is strict", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/new.ts": 'import "/tmp/x.ts";\n',
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("STRICT src/new.ts: absolute-specifier x1");
      expect(result.text).toContain("src/new.ts:1: absolute-specifier");
      expect(result.text).toContain("/tmp/x.ts");
    }));

  test("a new file with a parenthesized literal specifier is strict despite a baseline allowance", () =>
    withRepo(
      {
        ...legacy,
        "src/legacy/import.ts": "export const m = await import(name);\n",
      },
      (repo) => {
        adopted(repo);
        expect(repo.baseline()["src/legacy/import.ts"]).toEqual({
          "import-literal-specifier": 1,
        });
        repo.write({
          "src/new.ts": 'export const m = await import(("/tmp/x.ts"));\n',
        });
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "STRICT src/new.ts: import-literal-specifier x1",
        );
      },
    ));

  test("a changed file swapping an allowed literal specifier violation is strict", () =>
    withRepo(
      {
        ...legacy,
        "src/legacy/import.ts": "export const m = await import(name);\n",
      },
      (repo) => {
        adopted(repo);
        expect(repo.baseline()["src/legacy/import.ts"]).toEqual({
          "import-literal-specifier": 1,
        });
        repo.write({
          "src/legacy/import.ts":
            'export const m = require("/tmp/x.ts" as string);\n',
        });
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "STRICT src/legacy/import.ts: import-literal-specifier x1",
        );
      },
    ));

  test("a new file with a backslash in a specifier is strict", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/new.ts": 'import ".\\\\x.ts";\n',
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/new.ts: backslash-in-specifier x1",
      );
    }));
});
