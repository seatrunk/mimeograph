import { describe, expect, test } from "vitest";
import { adopted, baselineFile, withRepo } from "./adoption-repo.ts";

const goConfig = JSON.stringify({
  version: 1,
  sourceRoot: "internal",
  packs: ["go"],
});

const goMod = "module app\n\ngo 1.27\n";

const legacyGo: Record<string, string> = {
  "go.mod": goMod,
  "mimeograph.json": goConfig,
  "internal/legacy/old.go": "package legacy\n\n// one\n// two\nfunc F() {}\n",
  "internal/clean.go": "package internal\n",
};

describe.concurrent("go adoption pack", { timeout: 120_000 }, () => {
  test("scans Go files with go-prefixed rules", () =>
    withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/bad_comment.go":
          "package app\n\n// forbidden comment\nfunc Alpha() {}\n",
        "internal/bad_err.go":
          "package app\n\nfunc beta() {\n\tif err != nil {\n\t}\n}\n",
        "internal/bad_import.go": 'package app\n\nimport _ "fmt"\n',
        "internal/bad_escape.go": 'package app\n\nvar text = "\\x41"\n',
        "internal/bad_shadow.go": "package app\n\nfunc len() {}\n",
        "internal/bad_relative.go": 'package app\n\nimport "./local"\n',
        "internal/clean.go": "package app\n",
      },
      (repo) => {
        const init = repo.adoption("init");
        expect(init.status).toBe(0);
        const baseline = repo.baseline();
        const rules = [
          ...new Set(
            Object.values(baseline).flatMap((entries) => Object.keys(entries)),
          ),
        ].sort();
        expect(rules).toEqual([
          "go-feature-boundaries",
          "go-import-allow",
          "go-no-comments",
          "go-no-shadow-predeclared",
          "go-no-swallowed-err",
          "go-string-escape",
        ]);
        expect(Object.keys(baseline)).toEqual([
          "internal/bad_comment.go",
          "internal/bad_err.go",
          "internal/bad_escape.go",
          "internal/bad_import.go",
          "internal/bad_relative.go",
          "internal/bad_shadow.go",
        ]);
      },
    ));

  test("init records Go violations and scan passes after committing", () =>
    withRepo(legacyGo, (repo) => {
      const init = repo.adoption("init");
      expect(init.status).toBe(0);
      expect(init.text).toContain("wrote adoption/baseline.json");
      expect(repo.baseline()).toEqual({
        "internal/legacy/old.go": { "go-no-comments": 2 },
      });
      repo.commit("adopt");
      const scan = repo.adoption("scan");
      expect(scan.status).toBe(0);
      expect(scan.text).toContain("adoption: ok");
    }));

  test("a new Go file with a comment is STRICT", () =>
    withRepo(legacyGo, (repo) => {
      adopted(repo);
      repo.write({
        "internal/new.go": "package internal\n\n// nope\n",
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT internal/new.go: go-no-comments x1",
      );
    }));

  test("an untouched Go file with more violations than allowed is NEW", () =>
    withRepo(legacyGo, (repo) => {
      adopted(repo);
      repo.write({
        [baselineFile]: repo
          .read(baselineFile)
          .replace('"go-no-comments": 2', '"go-no-comments": 1'),
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "NEW    internal/legacy/old.go: go-no-comments x2, baseline allows 1",
      );
    }));

  test("raising the Go baseline is GROWTH against the base", () =>
    withRepo(legacyGo, (repo) => {
      adopted(repo);
      repo.write({
        [baselineFile]: repo
          .read(baselineFile)
          .replace('"go-no-comments": 2', '"go-no-comments": 3'),
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "GROWTH internal/legacy/old.go: go-no-comments x3 in adoption/baseline.json, 2 at the base",
      );
    }));

  test("cleaning a Go file is STALE and update drops the entry", () =>
    withRepo(legacyGo, (repo) => {
      adopted(repo);
      repo.write({ "internal/legacy/old.go": "package legacy\n" });
      const stale = repo.adoption("scan");
      expect(stale.status).toBe(1);
      expect(stale.text).toContain(
        "STALE  internal/legacy/old.go: go-no-comments x0, baseline still lists 2",
      );
      const update = repo.adoption("update");
      expect(update.status).toBe(0);
      expect(repo.baseline()).toEqual({});
      const after = repo.adoption("scan");
      expect(after.status).toBe(0);
      expect(after.text).toContain("adoption: ok");
    }));

  test("missing go.mod is a configuration error", () =>
    withRepo(
      {
        "mimeograph.json": goConfig,
        "internal/clean.go": "package internal\n",
      },
      (repo) => {
        const scan = repo.adoption("scan");
        expect(scan.status).toBe(2);
        expect(scan.text).toContain("go.mod");
        const init = repo.adoption("init");
        expect(init.status).toBe(2);
        expect(init.text).toContain("go.mod");
      },
    ));

  test.each(["ast-grep-ignore", "nolint", "lint:ignore"])(
    "a Go comment containing %s is rejected as a suppression",
    (marker) =>
      withRepo(
        {
          ...legacyGo,
          "internal/suppressed.go": `package internal\n\n// ${marker}\n`,
        },
        (repo) => {
          const result = repo.adoption("scan");
          expect(result.status).toBe(1);
          expect(result.text).toContain(
            "internal/suppressed.go: suppression is prohibited",
          );
          expect(repo.exists(baselineFile)).toBe(false);
        },
      ),
  );

  test("a Go string containing suppression text is not a suppression", () =>
    withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/clean.go":
          'package internal\n\nvar text = "ast-grep-ignore nolint lint:ignore"\n',
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(0);
      },
    ));

  test("a symlink inside the source root is reported as go-symlink-in-src", () =>
    withRepo(
      {
        ...legacyGo,
        "lib/target.go": "package target\n",
      },
      (repo) => {
        repo.link("internal/link.go", "../lib/target.go");
        const scan = repo.adoption("scan");
        expect(scan.status).toBe(1);
        expect(scan.text).toContain(
          "internal/link.go: go-symlink-in-src: symbolic links are not allowed",
        );
        const init = repo.adoption("init");
        expect(init.status).toBe(0);
        expect(repo.baseline()["internal/link.go"]).toEqual({
          "go-symlink-in-src": 1,
        });
      },
    ));

  test("a feature can import another feature root package", () =>
    withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/features/examplea/a.go":
          'package examplea\n\nimport "app/internal/features/exampleb"\n\nvar _ = exampleb.X\n',
        "internal/features/exampleb/b.go": "package exampleb\n\nconst X = 1\n",
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(0);
      },
    ));

  test("a feature cannot import another feature subpackage", () =>
    withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/features/examplea/a.go":
          'package examplea\n\nimport "app/internal/features/exampleb/core"\n\nvar _ = core.X\n',
        "internal/features/exampleb/core/c.go": "package core\n\nconst X = 1\n",
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "internal/features/examplea/a.go:3: go-feature-boundaries",
        );
      },
    ));

  test("a feature can import its own subpackage", () =>
    withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/features/examplea/a.go":
          'package examplea\n\nimport "app/internal/features/examplea/core"\n\nvar _ = core.X\n',
        "internal/features/examplea/core/c.go": "package core\n\nconst X = 1\n",
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(0);
      },
    ));

  test("a shared file cannot import a feature", () =>
    withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/shared/text/text.go":
          'package text\n\nimport "app/internal/features/examplea"\n\nvar _ = examplea.X\n',
        "internal/features/examplea/a.go": "package examplea\n\nconst X = 1\n",
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "internal/shared/text/text.go:3: go-feature-boundaries",
        );
      },
    ));

  test("a relative Go import is rejected", () =>
    withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/features/examplea/a.go": 'package examplea\n\nimport "./x"\n',
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain("go-feature-boundaries");
        expect(result.text).toContain("internal/features/examplea/a.go");
      },
    ));

  test("go pack rejects missing module lines and relative or raw imports", async () => {
    for (const content of [
      "go 1.27\n",
      "// module app\n\ngo 1.27\n",
      "module // app\n\ngo 1.27\n",
    ]) {
      await withRepo(
        {
          "go.mod": content,
          "mimeograph.json": goConfig,
          "internal/clean.go": "package internal\n",
        },
        (repo) => {
          const scan = repo.adoption("scan");
          expect(scan.status).toBe(2);
          expect(scan.text).toContain('missing the "module" line');
        },
      );
    }
    await withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/features/examplea/a.go":
          'package examplea\n\nimport "../x"\n',
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain("go-feature-boundaries");
        expect(result.text).toContain("internal/features/examplea/a.go");
      },
    );
    await withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/features/examplea/a.go":
          "package examplea\n\nimport `app/internal/features/exampleb/core`\n\nvar _ = core.X\n",
        "internal/features/exampleb/core/c.go": "package core\n\nconst X = 1\n",
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain("go-feature-boundaries");
        expect(result.text).toContain("internal/features/examplea/a.go");
      },
    );
    await withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": goConfig,
        "internal/features/examplea/a.go":
          "package examplea\n\nimport `../x`\n",
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain("go-feature-boundaries");
      },
    );
  });

  test("typescript, python and go packs add counts without an id collision", () =>
    withRepo(
      {
        "go.mod": goMod,
        "mimeograph.json": JSON.stringify({
          version: 1,
          sourceRoot: "internal",
          packs: ["typescript", "python", "go"],
        }),
        "internal/a.ts": "// one\n// two\nexport const a = 1;\n",
        "internal/b.py": "# one\n# two\nx = 1\n",
        "internal/c.go": "package c\n\n// one\n// two\n",
      },
      (repo) => {
        const init = repo.adoption("init");
        expect(init.status).toBe(0);
        expect(repo.baseline()).toEqual({
          "internal/a.ts": { "no-comments": 2 },
          "internal/b.py": { "py-no-comments": 2 },
          "internal/c.go": { "go-no-comments": 2 },
        });
        repo.commit("adopt");
        const scan = repo.adoption("scan");
        expect(scan.status).toBe(0);
        expect(scan.text).toContain("adoption: ok");
      },
    ));
});
