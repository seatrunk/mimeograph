import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  adopted,
  baselineFile,
  cleanA,
  legacy,
  withRepo,
} from "./adoption-repo.ts";

describe.concurrent("adoption cli", { timeout: 120_000 }, () => {
  test("touching a baselined file makes it strict even when its violations did not change", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/legacy/b.ts":
          "// legacy comment\nexport const b = 1;\nexport const c = 2;\n",
      });
      const dirty = repo.adoption("scan");
      expect(dirty.status).toBe(1);
      expect(dirty.text).toContain("STRICT src/legacy/b.ts: no-comments x1");
      repo.commit("touch b");
      const committed = repo.adoption("scan");
      expect(committed.status).toBe(1);
      expect(committed.text).toContain("STRICT src/legacy/b.ts");
    }));

  test("a baselined file that is not touched keeps passing while others change", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({ "src/clean.ts": "export const clean = 2;\n" });
      repo.commit("edit clean");
      expect(repo.adoption("scan").status).toBe(0);
    }));

  test("cleaning a baselined file is stale until the baseline shrinks, then it passes", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({ "src/legacy/a.ts": cleanA });
      repo.commit("clean a");
      const stale = repo.adoption("scan");
      expect(stale.status).toBe(1);
      expect(stale.text).toContain("STALE  src/legacy/a.ts: no-comments");
      expect(stale.text).toContain("pnpm adoption:update");
      const update = repo.adoption("update");
      expect(update.status).toBe(0);
      expect(repo.baseline()).toEqual({
        "src/app/main.ts": { "feature-public-api-only": 1 },
        "src/legacy/b.ts": { "no-comments": 1 },
      });
      const after = repo.adoption("scan");
      expect(after.status).toBe(0);
      expect(after.text).toContain("adoption: ok");
    }));

  test("partially cleaning a file leaves it strict, not baselined", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/legacy/a.ts": cleanA.replace(
          "return JSON.parse(text);",
          "return JSON.parse(text); // still here",
        ),
      });
      repo.adoption("update");
      expect(repo.baseline()["src/legacy/a.ts"]).toEqual({ "no-comments": 1 });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("STRICT src/legacy/a.ts: no-comments x1");
    }));

  test("update never adds an entry or raises a count", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      const before = repo.read(baselineFile);
      repo.write({
        "src/new.ts": "// nope\nexport const n = 1;\n",
        "src/legacy/b.ts": "// one\n// two\n// three\nexport const b = 1;\n",
      });
      const result = repo.adoption("update");
      expect(result.status).toBe(0);
      expect(repo.read(baselineFile)).toBe(before);
      expect(repo.adoption("scan").status).toBe(1);
    }));

  test("update without a baseline refuses", () =>
    withRepo(legacy, (repo) => {
      const result = repo.adoption("update");
      expect(result.status).toBe(1);
      expect(repo.exists(baselineFile)).toBe(false);
    }));

  test("raising a baseline count to hide a new violation fails against the base", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/legacy/b.ts": "// one\n// two\nexport const b = 1;\n",
        [baselineFile]: repo
          .read(baselineFile)
          .replace('"no-comments": 1', '"no-comments": 2'),
      });
      repo.commit("hide");
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "GROWTH src/legacy/b.ts: no-comments x2 in adoption/baseline.json, 1 at the base",
      );
    }));

  test("adding a file to the baseline to hide a new file fails against the base", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/new.ts": "// nope\nexport const n = 1;\n",
        [baselineFile]: repo
          .read(baselineFile)
          .replace(
            '"src/legacy/b.ts"',
            '"src/new.ts": {\n      "no-comments": 1\n    },\n    "src/legacy/b.ts"',
          ),
      });
      repo.commit("hide new");
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("GROWTH src/new.ts: no-comments x1");
      expect(result.text).toContain("STRICT src/new.ts: no-comments x1");
    }));

  test("deleting the baseline makes the repository strict again", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      rmSync(join(repo.dir, baselineFile));
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("no-comments");
    }));

  test("a renamed file counts as changed and the old path goes stale", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.git("mv", "src/legacy/b.ts", "src/legacy/c.ts");
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("STRICT src/legacy/c.ts: no-comments x1");
      expect(result.text).toContain("STALE  src/legacy/b.ts: no-comments");
    }));

  test("a deleted baselined file leaves a stale entry that update removes", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      rmSync(join(repo.dir, "src/legacy/b.ts"));
      expect(repo.adoption("scan").text).toContain("STALE  src/legacy/b.ts");
      repo.adoption("update");
      expect(repo.baseline()["src/legacy/b.ts"]).toBeUndefined();
      expect(repo.adoption("scan").status).toBe(0);
    }));

  test("a conflicted file listed twice by git counts one occurrence in the baseline", () =>
    withRepo(legacy, (repo) => {
      repo.write({
        "src/conflict.ts": "export const a = 1;\nexport const b = 1;\n",
      });
      repo.commit("base conflict");
      repo.git("switch", "-q", "-c", "other");
      repo.write({
        "src/conflict.ts": "export const a = 2; // one\nexport const b = 1;\n",
      });
      repo.commit("left");
      repo.git("switch", "-q", "main");
      repo.write({
        "src/conflict.ts": "export const a = 1;\nexport const b = 2;\n",
      });
      repo.commit("right");
      repo.git("switch", "-q", "other");
      expect(() => repo.git("merge", "-q", "main")).toThrow();
      const listed = repo
        .git("ls-files", "-co", "--exclude-standard", "-z")
        .split("\0");
      const matches = listed.filter((name) => name === "src/conflict.ts");
      expect(matches.length).toBeGreaterThan(1);
      const result = repo.adoption("init");
      expect(result.status).toBe(0);
      expect(repo.baseline()["src/conflict.ts"]).toEqual({ "no-comments": 1 });
    }));

  test("a corrupt baseline is an error, not a pass", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({ [baselineFile]: "{" });
      const result = repo.adoption("scan");
      expect(result.status).toBe(2);
      expect(result.text).toContain("not valid JSON");
    }));

  test("an unknown base is an error that names ADOPTION_BASE", () =>
    withRepo(
      legacy,
      (repo) => {
        repo.git("switch", "-q", "-c", "adopt");
        repo.adoption("init");
        repo.commit("adopt");
        const result = repo.adoption("scan");
        expect(result.status).toBe(2);
        expect(result.text).toContain("ADOPTION_BASE");
        expect(repo.adoption("scan", { ADOPTION_BASE: "nope" }).status).toBe(2);
      },
      "trunk",
    ));

  test("ADOPTION_BASE picks the branch to compare against", () =>
    withRepo(
      legacy,
      (repo) => {
        repo.adoption("init");
        repo.commit("adopt");
        repo.git("switch", "-q", "-c", "work");
        repo.write({
          "src/legacy/b.ts": "// legacy comment\nexport const b = 3;\n",
        });
        repo.commit("touch b");
        const result = repo.adoption("scan", { ADOPTION_BASE: "trunk" });
        expect(result.status).toBe(1);
        expect(result.text).toContain("STRICT src/legacy/b.ts");
      },
      "trunk",
    ));

  test("CI pull request mode compares with origin/<GITHUB_BASE_REF>", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.git("remote", "add", "origin", repo.dir);
      repo.git("fetch", "-q", "origin");
      repo.write({
        "src/legacy/b.ts": "// legacy comment\nexport const b = 3;\n",
      });
      repo.commit("touch b");
      const result = repo.adoption("scan", { GITHUB_BASE_REF: "main" });
      expect(result.status).toBe(1);
      expect(result.text).toContain("STRICT src/legacy/b.ts");
      const missing = repo.adoption("scan", { GITHUB_BASE_REF: "release" });
      expect(missing.status).toBe(2);
      expect(missing.text).toContain("fetch-depth: 0");
    }));
});
