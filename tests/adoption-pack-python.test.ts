import { describe, expect, test } from "vitest";
import pythonPack from "../tools/adoption/packs/python/index.mts";
import { adopted, baselineFile, withRepo } from "./adoption-repo.ts";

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
  test("declares the python id, extensions and py-prefixed rules", () => {
    expect(pythonPack.id).toBe("python");
    expect(pythonPack.extensions).toEqual([".py", ".pyi"]);
    const ruleIds = pythonPack.ruleIds();
    expect(ruleIds.every((ruleId) => ruleId.startsWith("py-"))).toBe(true);
    expect(ruleIds).toContain("py-no-comments");
    expect(ruleIds).toContain("py-symlink-in-src");
  });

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

  test.each(["ast-grep-ignore", "noqa", "type: ignore", "pyright:"])(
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

  test("a Python string containing suppression text is not a suppression", () =>
    withRepo(
      {
        "mimeograph.json": pythonConfig,
        "src/clean.py": 'text = "ast-grep-ignore noqa type: ignore pyright:"\n',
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
});
