import { describe, expect, test } from "vitest";
import { withRepo } from "./adoption-repo.ts";

const clean = {
  "src/clean.ts": "export const clean = 1;\n",
};

describe.concurrent("adoption configuration", { timeout: 120_000 }, () => {
  test("without mimeograph.json the defaults apply", () =>
    withRepo(clean, (repo) => {
      const result = repo.adoption("scan");
      expect(result.status).toBe(0);
      expect(result.text).not.toContain("mimeograph.json");
      expect(repo.adoption("init").status).toBe(0);
      expect(repo.baseline()).toEqual({});
    }));

  test("a valid mimeograph.json is accepted", () =>
    withRepo(
      {
        ...clean,
        "mimeograph.json": JSON.stringify({
          version: 1,
          sourceRoot: "src",
          packs: ["typescript"],
        }),
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(0);
        expect(result.text).not.toContain("mimeograph.json");
      },
    ));

  test("the python pack can be selected alone", () =>
    withRepo(
      {
        "mimeograph.json": JSON.stringify({
          version: 1,
          sourceRoot: "src",
          packs: ["python"],
        }),
        "src/clean.py": "x = 1\n",
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(0);
        expect(result.text).not.toContain("mimeograph.json");
      },
    ));

  test("typescript and python can be selected together", () =>
    withRepo(
      {
        ...clean,
        "mimeograph.json": JSON.stringify({
          version: 1,
          sourceRoot: "src",
          packs: ["typescript", "python"],
        }),
        "src/clean.py": "x = 1\n",
      },
      (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(0);
        expect(result.text).not.toContain("mimeograph.json");
      },
    ));

  const invalid: [string, string, string][] = [
    [
      "an unknown key",
      JSON.stringify({
        version: 1,
        sourceRoot: "src",
        packs: ["typescript"],
        extra: true,
      }),
      "extra",
    ],
    [
      "version 2",
      JSON.stringify({ version: 2, sourceRoot: "src", packs: ["typescript"] }),
      "version",
    ],
    [
      "a missing version",
      JSON.stringify({ sourceRoot: "src", packs: ["typescript"] }),
      "version",
    ],
    [
      "a missing sourceRoot",
      JSON.stringify({ version: 1, packs: ["typescript"] }),
      "sourceRoot",
    ],
    [
      "sourceRoot with ..",
      JSON.stringify({
        version: 1,
        sourceRoot: "../outside",
        packs: ["typescript"],
      }),
      "sourceRoot",
    ],
    [
      "an absolute sourceRoot",
      JSON.stringify({
        version: 1,
        sourceRoot: "/src",
        packs: ["typescript"],
      }),
      "sourceRoot",
    ],
    [
      "sourceRoot with a trailing slash",
      JSON.stringify({
        version: 1,
        sourceRoot: "src/",
        packs: ["typescript"],
      }),
      "sourceRoot",
    ],
    [
      "a missing sourceRoot directory",
      JSON.stringify({
        version: 1,
        sourceRoot: "missing",
        packs: ["typescript"],
      }),
      "sourceRoot",
    ],
    [
      "a sourceRoot that is not a string",
      JSON.stringify({ version: 1, sourceRoot: 1, packs: ["typescript"] }),
      "sourceRoot",
    ],
    [
      "an empty packs list",
      JSON.stringify({ version: 1, sourceRoot: "src", packs: [] }),
      "packs",
    ],
    [
      "a missing packs field",
      JSON.stringify({ version: 1, sourceRoot: "src" }),
      "packs",
    ],
    [
      "a packs field that is not a list",
      JSON.stringify({ version: 1, sourceRoot: "src", packs: "typescript" }),
      "packs",
    ],
    [
      "an unknown pack id",
      JSON.stringify({
        version: 1,
        sourceRoot: "src",
        packs: ["unknown-pack"],
      }),
      "packs",
    ],
    ["invalid JSON", "{", "valid JSON"],
    ["a non-object JSON value", "[]", "JSON object"],
  ];

  test.each(invalid)(
    "rejects %s with exit 2 and names the field",
    (_name, text, expected) =>
      withRepo({ ...clean, "mimeograph.json": text }, (repo) => {
        const result = repo.adoption("scan");
        expect(result.status).toBe(2);
        expect(result.text).toContain("mimeograph.json");
        expect(result.text).toContain(expected);
      }),
  );

  test("a sourceRoot that is a symlink is rejected", () =>
    withRepo({ "lib/clean.ts": "export const clean = 1;\n" }, (repo) => {
      repo.link("src", "lib");
      repo.write({
        "mimeograph.json": JSON.stringify({
          version: 1,
          sourceRoot: "src",
          packs: ["typescript"],
        }),
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(2);
      expect(result.text).toContain("sourceRoot");
      expect(result.text).toContain("symbolic link");
    }));

  test("every command rejects an invalid configuration", () =>
    withRepo(
      {
        ...clean,
        "mimeograph.json": JSON.stringify({
          version: 2,
          sourceRoot: "src",
          packs: ["typescript"],
        }),
      },
      (repo) => {
        for (const command of ["scan", "init", "update"]) {
          const result = repo.adoption(command);
          expect(result.status).toBe(2);
          expect(result.text).toContain("version");
        }
      },
    ));
});
