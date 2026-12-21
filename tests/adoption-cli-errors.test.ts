import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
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
  test("runs only from the repository root", () =>
    withRepo(legacy, (repo) => {
      mkdirSync(join(repo.dir, "sub"));
      const result = spawnSync(
        "node",
        [
          "--disable-warning=ExperimentalWarning",
          join(repo.dir, "tools/adoption/cli.mts"),
          "update",
        ],
        { cwd: join(repo.dir, "sub"), encoding: "utf8", env: repo.env({}) },
      );
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("root of the git repository");
    }));

  test("strict mode needs no git repository", () =>
    withRepo(legacy, (repo) => {
      rmSync(join(repo.dir, ".git"), { recursive: true, force: true });
      expect(repo.adoption("scan").status).toBe(1);
      repo.write({
        "src/legacy/a.ts": cleanA,
        "src/legacy/b.ts": "export const b = 1;\n",
        "src/app/main.ts": "export const z = 1;\n",
      });
      expect(repo.adoption("scan").status).toBe(0);
    }));

  const brokenScanners: [string, string, string][] = [
    [
      "output that is not a violation",
      "echo '{\"hello\":1}'\nexit 1",
      "unexpected ast-grep output",
    ],
    ["a crash", "echo boom >&2\nexit 2", "ast-grep scan failed: boom"],
    [
      "an error exit with no violations",
      "exit 1",
      "reported errors but no violations",
    ],
  ];

  test.each(brokenScanners)(
    "a scanner that gives %s is an error, never a pass",
    (_name, script, message) =>
      withRepo(legacy, (repo) => {
        adopted(repo);
        const fake = join(repo.dir, ".fake");
        mkdirSync(fake);
        writeFileSync(join(fake, "ast-grep"), `#!/bin/sh\n${script}\n`, {
          mode: 0o755,
        });
        const path = `${fake}:${repo.env({}).PATH ?? ""}`;
        const result = repo.adoption("scan", { PATH: path });
        expect(result.status).toBe(2);
        expect(result.text).toContain(message);
        expect(repo.adoption("update", { PATH: path }).status).toBe(2);
      }),
  );

  test("scan from a subdirectory of an adopted repository is an error, not a pass", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/legacy/b.ts": "// legacy comment\nexport const b = 3;\n",
        "src/sub/ok.ts": "export const ok = 1;\n",
      });
      repo.commit("touch b");
      expect(repo.adoption("scan").status).toBe(1);
      const sub = repo.adoption("scan", {}, join(repo.dir, "src/sub"));
      expect(sub.status).toBe(2);
      expect(sub.text).toContain("root of the git repository");
    }));

  test("scan from a subdirectory of a repository without a baseline stays the plain scan", () =>
    withRepo(legacy, (repo) => {
      repo.write({ "src/sub/ok.ts": "export const ok = 1;\n" });
      const sub = repo.adoption("scan", {}, join(repo.dir, "src/sub"));
      expect(sub.status).toBe(0);
    }));

  test("a git failure while reading the baseline at the base is an error, not a skipped GROWTH", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/legacy/b.ts": "// one\n// two\nexport const b = 1;\n",
        [baselineFile]: repo
          .read(baselineFile)
          .replace('"no-comments": 1', '"no-comments": 2'),
      });
      repo.commit("hide");
      const blob = repo.git("rev-parse", `main:${baselineFile}`).trim();
      rmSync(join(repo.dir, ".git/objects", blob.slice(0, 2), blob.slice(2)));
      const result = repo.adoption("scan");
      expect(result.status).toBe(2);
      expect(result.text).toContain("git show");
    }));

  const oddNames = [
    "src/with space.ts",
    'src/quo"te.ts',
    "src/it's.ts",
    "src/café-日本語.ts",
    "src/-dash.ts",
    "-root-dash.ts",
  ];

  test("files with spaces, quotes, unicode and a leading hyphen are judged, untracked and committed", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write(
        Object.fromEntries(
          oddNames.map((name) => [name, "// nope\nexport const n = 1;\n"]),
        ),
      );
      const untracked = repo.adoption("scan");
      expect(untracked.status).toBe(1);
      repo.commit("odd names");
      const committed = repo.adoption("scan");
      expect(committed.status).toBe(1);
      for (const name of oddNames) {
        expect(untracked.text).toContain(`STRICT ${name}: no-comments x1`);
        expect(committed.text).toContain(`STRICT ${name}: no-comments x1`);
      }
    }));

  test("a change that is only staged counts even when the working tree was reverted", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      const original = repo.read("src/legacy/b.ts");
      repo.write({ "src/legacy/b.ts": `${original}export const c = 2;\n` });
      repo.git("add", "src/legacy/b.ts");
      repo.write({ "src/legacy/b.ts": original });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("STRICT src/legacy/b.ts: no-comments x1");
    }));

  const warningRule = [
    "id: warn-log",
    "language: Tsx",
    "severity: warning",
    "message: logging",
    "rule:",
    "  pattern: console.log($A)",
    "",
  ].join("\n");

  test("only error diagnostics count: a warning rule never blocks or enters the baseline", () =>
    withRepo(
      {
        ...legacy,
        "rules/core/warn-log.yml": warningRule,
        "src/legacy/log.ts": "console.log(1);\n",
      },
      (repo) => {
        const plain = spawnSync("ast-grep", ["scan", "src/legacy/log.ts"], {
          cwd: repo.dir,
          encoding: "utf8",
          env: repo.env({}),
        });
        expect(plain.status).toBe(0);
        expect(`${plain.stdout}${plain.stderr}`).toContain("warn-log");
        adopted(repo);
        expect(Object.keys(repo.baseline())).not.toContain("src/legacy/log.ts");
        repo.write({ "src/new-log.ts": "console.log(2);\n" });
        const result = repo.adoption("scan");
        expect(result.status).toBe(0);
        expect(result.text).toContain("adoption: ok");
      },
    ));

  test("scan refuses a suppression without a baseline", () =>
    withRepo(
      {
        ...legacy,
        "src/suppressed.ts": "// ast-grep-ignore\nexport const s = 1;\n",
      },
      (repo) => {
        const result = spawnSync(
          "node",
          [
            "--disable-warning=ExperimentalWarning",
            join(repo.dir, "tools/adoption/cli.mts"),
            "scan",
          ],
          { cwd: repo.dir, encoding: "utf8", env: repo.env({}) },
        );
        expect(result.status).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(
          "src/suppressed.ts: suppression is prohibited: remove the ast-grep-ignore comment and fix the rule violation.\n",
        );
        expect(repo.exists(baselineFile)).toBe(false);
      },
    ));

  test("init refuses a suppression without creating a baseline", () =>
    withRepo(
      {
        ...legacy,
        "src/suppressed.ts": "// ast-grep-ignore\nexport const s = 1;\n",
      },
      (repo) => {
        const result = repo.adoption("init");
        expect(result.status).toBe(1);
        expect(result.text).toContain("suppression is prohibited");
        expect(repo.exists(baselineFile)).toBe(false);
      },
    ));

  test("update refuses a suppression without altering the baseline", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/legacy/a.ts": cleanA,
        "src/suppressed.ts": "// ast-grep-ignore\nexport const s = 1;\n",
      });
      const before = repo.read(baselineFile);
      const result = repo.adoption("update");
      expect(result.status).toBe(1);
      expect(result.text).toContain("suppression is prohibited");
      expect(repo.read(baselineFile)).toBe(before);
    }));

  test("a boundary diagnostic keeps its line for a file name containing a colon", () =>
    withRepo(
      {
        ...legacy,
        "src/legacy/boundary.ts": 'import "/tmp/old.ts";\n',
      },
      (repo) => {
        adopted(repo);
        repo.write({
          "src/a:b.ts": 'import "/tmp/x.ts";\n',
        });
        const result = spawnSync(
          "node",
          [
            "--disable-warning=ExperimentalWarning",
            join(repo.dir, "tools/adoption/cli.mts"),
            "scan",
          ],
          { cwd: repo.dir, encoding: "utf8", env: repo.env({}) },
        );
        expect(result.status).toBe(1);
        expect(result.stdout).toContain(
          "STRICT src/a:b.ts: absolute-specifier x1: the file is new or changed, so no baseline allowance applies. Fix it.",
        );
        expect(result.stderr).toContain(
          'src/a:b.ts:1: absolute-specifier: absolute specifier "/tmp/x.ts" is not allowed. Use #features/<name> or #shared/<file> for aliases, or keep relative imports inside src/.',
        );
        expect(result.stdout).not.toContain("src/legacy/boundary.ts");
        expect(result.stderr).not.toContain("src/legacy/boundary.ts");
        expect(result.stdout).not.toContain("/tmp/old.ts");
        expect(result.stderr).not.toContain("/tmp/old.ts");
      },
    ));

  test("a backslash in a module specifier fails with file, line and rule", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/backslash.ts": 'import ".\\\\x.ts";\n',
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/backslash.ts: backslash-in-specifier x1: the file is new or changed, so no baseline allowance applies. Fix it.",
      );
      expect(result.text).toContain(
        "src/backslash.ts:1: backslash-in-specifier: backslashes are not allowed in specifiers. Write the specifier without escapes or use #features/<name> or #shared/<file> for aliases.",
      );
    }));

  test("an unknown command prints the usage", () =>
    withRepo(legacy, (repo) => {
      const result = repo.adoption("nope");
      expect(result.status).toBe(2);
      expect(result.text).toContain("usage:");
    }));
});
