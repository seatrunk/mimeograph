import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import rustPack from "../tools/adoption/packs/rust/index.mts";
import { adopted, baselineFile, withRepo } from "./adoption-repo.ts";

const rustConfig = JSON.stringify({
  version: 1,
  sourceRoot: "src",
  packs: ["rust"],
});

const cargoToml = [
  "[package]",
  'name = "app"',
  'version = "0.1.0"',
  'edition = "2024"',
  "",
].join("\n");

const legacyRust: Record<string, string> = {
  "mimeograph.json": rustConfig,
  "Cargo.toml": cargoToml,
  "src/legacy/old.rs": [
    "// legacy one",
    "// legacy two",
    "pub fn old() { unsafe { let x = 1; } }",
    'pub fn esc() -> &\'static str { "\\x41" }',
    "",
  ].join("\n"),
};

const parseReason = "Rust files must parse without parser ERROR nodes";

interface CliResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly text: string;
}

function runCli(
  repo: {
    dir: string;
    env(extra: Record<string, string>): NodeJS.ProcessEnv;
  },
  command: string,
  extra: Record<string, string> = {},
): CliResult {
  const result = spawnSync(
    "node",
    [
      "--disable-warning=ExperimentalWarning",
      join(repo.dir, "tools/adoption/cli.mts"),
      command,
    ],
    { cwd: repo.dir, encoding: "utf8", env: repo.env(extra) },
  );
  return {
    status: result.status ?? -1,
    stdout: result.stdout,
    stderr: result.stderr,
    text: `${result.stdout}${result.stderr}`,
  };
}

function expectBrokenReport(text: string): void {
  expect(text).toContain("src/broken.rs:1: rs-parse-error: ");
  expect(text).toContain(parseReason);
  expect(text).toContain("src/allow_broken.rs:1: rs-parse-error: ");
  expect(text).toContain("recognized diagnostics in src/allow_broken.rs:");
  expect(text).toContain("src/allow_broken.rs:1: rs-no-suppression-attr: ");
}

const brokenFiles: Record<string, string> = {
  "src/broken.rs": "fn broken() {\n",
  "src/allow_broken.rs": "#[allow(dead_code)] fn broken() {\n",
};

const suppressionFiles: Record<string, string> = {
  "src/ignore.rs": "// ast-grep-ignore\npub fn ignore() {}\n",
  "src/allow.rs": "#[allow(dead_code)]\npub fn allow() {}\n",
  "src/expect.rs": "#[expect(dead_code)]\npub fn expect_attr() {}\n",
};

const invalidCargoManifests: Record<string, string | null> = {
  missing: null,
  virtualWorkspace: "[workspace]\nmembers = []\n",
  workspaceWithPackage: '[workspace]\n[package]\nname = "app"\n',
  dottedWorkspace: "workspace.members = []\n",
  missingPackageName: '[package]\nversion = "0.1.0"\n',
  emptyPackageName: '[package]\nname = ""\n',
  metadataOnlyName: '[package.metadata]\nname = "x"\n',
};

const mixedCleanFiles: Record<string, string> = {
  "go.mod": "module app\n\ngo 1.27\n",
  "Cargo.toml": cargoToml,
  "src/a.ts": "export const a = 1;\n",
  "src/b.py": "x = 1\n",
  "src/c.go": "package c\n",
  "src/broken.rs": "fn broken() {\n",
};

const mixedViolatingFiles: Record<string, string> = {
  "src/a.ts": "// one\nexport const a = 1;\n",
  "src/b.py": "# one\nx = 1\n",
  "src/c.go": "package c\n\n// one\n",
};

beforeAll(async () => {
  await withRepo(legacyRust, adopted);
});

describe.concurrent(
  "rust adoption pack integration",
  { timeout: 120_000 },
  () => {
    test("declares exactly the nine rs-prefixed rules and rust identity", () => {
      expect(rustPack.id).toBe("rust");
      expect(rustPack.extensions).toEqual([".rs"]);
      const ruleIds = rustPack.ruleIds();
      expect(new Set(ruleIds)).toEqual(
        new Set([
          "rs-no-comments",
          "rs-no-suppression-attr",
          "rs-no-unsafe",
          "rs-no-panic-or-swallowed-err",
          "rs-string-escape",
          "rs-no-shadow-prelude",
          "rs-feature-boundaries",
          "rs-symlink-in-src",
          "rs-parse-error",
        ]),
      );
      expect(ruleIds).toHaveLength(9);
      expect(ruleIds.every((ruleId) => ruleId.startsWith("rs-"))).toBe(true);
    });

    test("init records legacy Rust violations and scan passes after committing", () =>
      withRepo(legacyRust, (repo) => {
        const init = repo.adoption("init");
        expect(init.status).toBe(0);
        expect(init.text).toContain("wrote adoption/baseline.json");
        expect(repo.baseline()).toEqual({
          "src/legacy/old.rs": {
            "rs-no-comments": 2,
            "rs-no-unsafe": 1,
            "rs-string-escape": 1,
          },
        });
        repo.commit("adopt");
        const scan = repo.adoption("scan");
        expect(scan.status).toBe(0);
        expect(scan.text).toContain("adoption: ok");
      }));

    test("a new Rust file is STRICT with one stderr diagnostic per occurrence", () =>
      withRepo(legacyRust, (repo) => {
        adopted(repo);
        repo.write({
          "src/new.rs": [
            "// one",
            "// two",
            "pub fn f() { unsafe { let x = 1; } }",
            "",
          ].join("\n"),
        });
        const result = runCli(repo, "scan");
        expect(result.status).toBe(1);
        expect(result.stdout).toContain("STRICT src/new.rs: rs-no-comments x2");
        expect(result.stdout).toContain("STRICT src/new.rs: rs-no-unsafe x1");
        const stderrLines = result.stderr
          .split("\n")
          .filter((line) => line !== "");
        expect(stderrLines).toHaveLength(3);
        expect(new Set(stderrLines).size).toBe(3);
        expect(
          stderrLines.filter((line) =>
            line.startsWith("src/new.rs:1: rs-no-comments: "),
          ),
        ).toHaveLength(1);
        expect(
          stderrLines.filter((line) =>
            line.startsWith("src/new.rs:2: rs-no-comments: "),
          ),
        ).toHaveLength(1);
        expect(
          stderrLines.filter((line) =>
            line.startsWith("src/new.rs:3: rs-no-unsafe: "),
          ),
        ).toHaveLength(1);
        expect(result.stdout).not.toContain("src/new.rs:1:");
      }));

    test("an untouched Rust file with more violations than allowed is NEW", () =>
      withRepo(legacyRust, (repo) => {
        adopted(repo);
        repo.write({
          [baselineFile]: repo
            .read(baselineFile)
            .replace('"rs-no-comments": 2', '"rs-no-comments": 1'),
        });
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "NEW    src/legacy/old.rs: rs-no-comments x2, baseline allows 1",
        );
      }));

    test("raising the Rust baseline is GROWTH against the base", () =>
      withRepo(legacyRust, (repo) => {
        adopted(repo);
        repo.write({
          [baselineFile]: repo
            .read(baselineFile)
            .replace('"rs-no-comments": 2', '"rs-no-comments": 3'),
        });
        const result = repo.adoption("scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "GROWTH src/legacy/old.rs: rs-no-comments x3 in adoption/baseline.json, 2 at the base",
        );
      }));

    test("cleaning a Rust file is STALE and update drops the entry", () =>
      withRepo(legacyRust, (repo) => {
        adopted(repo);
        repo.write({ "src/legacy/old.rs": "pub fn old() {}\n" });
        const stale = repo.adoption("scan");
        expect(stale.status).toBe(1);
        expect(stale.text).toContain(
          "STALE  src/legacy/old.rs: rs-no-comments x0, baseline still lists 2",
        );
        const update = repo.adoption("update");
        expect(update.status).toBe(0);
        expect(repo.baseline()).toEqual({});
        const after = repo.adoption("scan");
        expect(after.status).toBe(0);
        expect(after.text).toContain("adoption: ok");
      }));

    test("suppressions are rejected through the CLI without creating or changing the baseline", () =>
      withRepo(legacyRust, (repo) => {
        repo.write(suppressionFiles);
        const strictScan = runCli(repo, "scan");
        expect(strictScan.status).toBe(1);
        const init = runCli(repo, "init");
        expect(init.status).toBe(1);
        expect(repo.exists(baselineFile)).toBe(false);
        for (const path of Object.keys(suppressionFiles)) {
          expect(strictScan.text).toContain(
            `${path}: suppression is prohibited`,
          );
          expect(init.text).toContain(`${path}: suppression is prohibited`);
        }
        adopted(repo);
        repo.write(suppressionFiles);
        const before = repo.read(baselineFile);
        const update = runCli(repo, "update");
        expect(update.status).toBe(1);
        expect(repo.read(baselineFile)).toBe(before);
        for (const path of Object.keys(suppressionFiles)) {
          expect(update.text).toContain(`${path}: suppression is prohibited`);
        }
        repo.commit("add suppressions");
        const scan = runCli(repo, "scan");
        expect(scan.status).toBe(1);
        expect(scan.text).not.toContain("GROWTH");
        expect(repo.read(baselineFile)).toBe(before);
        expect(repo.git("show", `main:${baselineFile}`)).toBe(before);
        expect(repo.git("status", "--porcelain")).toBe("");
        for (const path of Object.keys(suppressionFiles)) {
          expect(scan.text).toContain(`${path}: suppression is prohibited`);
        }
      }));

    test("strict scan reports a suppression before a parse error", () =>
      withRepo(legacyRust, (repo) => {
        repo.write({
          "src/allow_broken.rs": "#[allow(dead_code)] fn broken() {\n",
        });
        const result = runCli(repo, "scan");
        expect(result.status).toBe(1);
        expect(result.text).toContain(
          "src/allow_broken.rs: suppression is prohibited",
        );
      }));

    test("parse errors exit 2 in adoption mode without creating or changing the baseline", () =>
      withRepo(legacyRust, (repo) => {
        repo.write(brokenFiles);
        for (const command of ["init", "update"] as const) {
          const result = runCli(repo, command);
          expect(result.status).toBe(2);
          expectBrokenReport(result.text);
          expect(repo.exists(baselineFile)).toBe(false);
        }
        adopted(repo);
        repo.write(brokenFiles);
        repo.commit("add broken files");
        const before = repo.read(baselineFile);
        expect(repo.git("show", `main:${baselineFile}`)).toBe(before);
        for (const command of ["init", "update", "scan"] as const) {
          const result = runCli(repo, command);
          expect(result.status).toBe(2);
          expectBrokenReport(result.text);
          expect(repo.read(baselineFile)).toBe(before);
        }
        expect(repo.git("status", "--porcelain")).toBe("");
      }));

    test("each parse-error fixture alone exits 2 in adoption mode with and without a baseline", () =>
      withRepo(legacyRust, (repo) => {
        const fixtures = [
          {
            path: "src/broken.rs",
            source: "fn broken() {\n",
            report: ["src/broken.rs:1: rs-parse-error: "],
          },
          {
            path: "src/allow_broken.rs",
            source: "#[allow(dead_code)] fn broken() {\n",
            report: [
              "src/allow_broken.rs:1: rs-parse-error: ",
              "recognized diagnostics in src/allow_broken.rs:",
              "src/allow_broken.rs:1: rs-no-suppression-attr: ",
            ],
          },
        ] as const;
        const checkReport = (
          text: string,
          fixture: (typeof fixtures)[number],
        ): void => {
          expect(text).toContain(parseReason);
          for (const needle of fixture.report) {
            expect(text).toContain(needle);
          }
          for (const other of fixtures) {
            if (other.path !== fixture.path) {
              expect(text).not.toContain(other.path);
            }
          }
        };
        for (const fixture of fixtures) {
          repo.write({ [fixture.path]: fixture.source });
          for (const command of ["init", "update"] as const) {
            const result = runCli(repo, command);
            expect(
              result.status,
              `${fixture.path} ${command} no baseline`,
            ).toBe(2);
            checkReport(result.text, fixture);
            expect(repo.exists(baselineFile)).toBe(false);
          }
          rmSync(join(repo.dir, fixture.path), { force: true });
        }
        adopted(repo);
        const before = repo.read(baselineFile);
        expect(repo.git("show", `main:${baselineFile}`)).toBe(before);
        for (const fixture of fixtures) {
          repo.write({ [fixture.path]: fixture.source });
          repo.commit(`add ${fixture.path}`);
          for (const command of ["init", "update", "scan"] as const) {
            const result = runCli(repo, command);
            expect(result.status, `${fixture.path} ${command}`).toBe(2);
            checkReport(result.text, fixture);
            expect(repo.read(baselineFile)).toBe(before);
          }
          rmSync(join(repo.dir, fixture.path), { force: true });
          repo.commit(`remove ${fixture.path}`);
        }
        expect(repo.git("status", "--porcelain")).toBe("");
      }));

    test("Cargo.toml errors exit 2 for scan, init and update without touching the baseline", () =>
      withRepo(
        {
          "mimeograph.json": rustConfig,
          "src/readme.txt": "no rust files yet\n",
        },
        (repo) => {
          for (const [name, content] of Object.entries(invalidCargoManifests)) {
            if (content === null) {
              rmSync(join(repo.dir, "Cargo.toml"), { force: true });
            } else {
              repo.write({ "Cargo.toml": content });
            }
            for (const command of ["scan", "init", "update"] as const) {
              const result = runCli(repo, command);
              expect(result.status, `${name} ${command}`).toBe(2);
              expect(result.text).toContain("Cargo.toml");
              expect(repo.exists(baselineFile)).toBe(false);
            }
          }
          repo.write({ "Cargo.toml": cargoToml });
          const seeded = runCli(repo, "init");
          expect(seeded.status).toBe(0);
          const before = repo.read(baselineFile);
          repo.write({ "Cargo.toml": "[workspace]\nmembers = []\n" });
          for (const command of ["scan", "init", "update"] as const) {
            const result = runCli(repo, command);
            expect(result.status, `existing baseline ${command}`).toBe(2);
            expect(result.text).toContain("Cargo.toml");
            expect(repo.read(baselineFile)).toBe(before);
          }
        },
      ));

    test("all multi-pack pairs and the four-pack combination keep exact counts without collisions", () =>
      withRepo(
        {
          "go.mod": "module app\n\ngo 1.27\n",
          "Cargo.toml": cargoToml,
          "src/a.ts": "// one\n// two\nexport const a = 1;\n",
          "src/b.py": "# one\n# two\nx = 1\n",
          "src/c.go": "package c\n\n// one\n// two\n",
          "src/d.rs": "// one\n// two\npub fn f() {}\n",
        },
        (repo) => {
          const expectations: Record<
            string,
            {
              readonly packs: readonly string[];
              readonly counts: Record<string, Record<string, number>>;
            }
          > = {
            tsRust: {
              packs: ["typescript", "rust"],
              counts: {
                "src/a.ts": { "no-comments": 2 },
                "src/d.rs": { "rs-no-comments": 2 },
              },
            },
            pyRust: {
              packs: ["python", "rust"],
              counts: {
                "src/b.py": { "py-no-comments": 2 },
                "src/d.rs": { "rs-no-comments": 2 },
              },
            },
            goRust: {
              packs: ["go", "rust"],
              counts: {
                "src/c.go": { "go-no-comments": 2 },
                "src/d.rs": { "rs-no-comments": 2 },
              },
            },
            all: {
              packs: ["typescript", "python", "go", "rust"],
              counts: {
                "src/a.ts": { "no-comments": 2 },
                "src/b.py": { "py-no-comments": 2 },
                "src/c.go": { "go-no-comments": 2 },
                "src/d.rs": { "rs-no-comments": 2 },
              },
            },
          };
          for (const { packs, counts } of Object.values(expectations)) {
            repo.write({
              "mimeograph.json": JSON.stringify({
                version: 1,
                sourceRoot: "src",
                packs,
              }),
            });
            const init = runCli(repo, "init");
            expect(init.status).toBe(0);
            expect(repo.baseline()).toEqual(counts);
            rmSync(join(repo.dir, baselineFile), { force: true });
          }
        },
      ));

    test("pack isolation holds with and without git and strict scan reports one parse diagnostic", () =>
      withRepo(mixedCleanFiles, (repo) => {
        for (const withGit of [true, false]) {
          if (!withGit) {
            rmSync(join(repo.dir, ".git"), { recursive: true, force: true });
          }
          repo.write(mixedCleanFiles);
          rmSync(join(repo.dir, "mimeograph.json"), { force: true });
          const defaults = runCli(repo, "scan");
          expect(defaults.status, `defaults git=${withGit}`).toBe(0);
          expect(defaults.text).not.toContain("rs-");
          repo.write({
            "mimeograph.json": JSON.stringify({
              version: 1,
              sourceRoot: "src",
              packs: ["typescript", "python", "go"],
            }),
          });
          const others = runCli(repo, "scan");
          expect(others.status, `others git=${withGit}`).toBe(0);
          expect(others.text).not.toContain("rs-");
          repo.write({
            "mimeograph.json": JSON.stringify({
              version: 1,
              sourceRoot: "src",
              packs: ["rust"],
            }),
          });
          repo.write(mixedViolatingFiles);
          const rustOnly = runCli(repo, "scan");
          expect(rustOnly.status, `rust git=${withGit}`).toBe(1);
          const stderrLines = rustOnly.stderr
            .split("\n")
            .filter((line) => line !== "");
          expect(stderrLines, `rust stderr git=${withGit}`).toHaveLength(1);
          expect(stderrLines[0]).toMatch(
            /^src\/broken\.rs:1: rs-parse-error: /,
          );
          expect(rustOnly.stderr).toContain(parseReason);
          expect(rustOnly.text).not.toContain("src/a.ts");
          expect(rustOnly.text).not.toContain("src/b.py");
          expect(rustOnly.text).not.toContain("src/c.go");
          expect(rustOnly.text).not.toContain("no-comments");
        }
      }));
  },
);
