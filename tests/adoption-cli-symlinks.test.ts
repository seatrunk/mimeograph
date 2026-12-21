import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  adopted,
  legacy,
  swallowedCatch,
  withMimeographBinEnv,
  withRepo,
} from "./adoption-repo.ts";

function realNodeModulesScenario(): Promise<void> {
  return withRepo({ "src/clean.ts": "export const clean = 1;\n" }, (repo) => {
    const mimeographBin = (process.env.MIMEOGRAPH_BIN ?? "").trim();
    if (mimeographBin !== "") {
      for (const entry of ["rules", "sgconfig.yml", "tools", "node_modules"]) {
        expect(repo.exists(entry)).toBe(false);
      }
    }
    repo.write({ ".gitignore": "dist/\n" });
    rmSync(join(repo.dir, "node_modules"), { force: true });
    mkdirSync(join(repo.dir, "node_modules/pkg"), { recursive: true });
    writeFileSync(join(repo.dir, "node_modules/pkg/probe.ts"), swallowedCatch);
    expect(repo.adoption("scan").status).toBe(0);
    const init = repo.adoption("init");
    expect(init.status).toBe(0);
    expect(repo.baseline()).toEqual({});
  });
}

describe.concurrent("adoption cli", { timeout: 120_000 }, () => {
  test("a new symlink in src is strict, including directory and broken links", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({ "lib/s.ts": "export const s = 1;\n" });
      repo.link("src/shared/link.ts", "../../lib/s.ts");
      repo.link("src/shared/dirlink", "../../lib");
      repo.link("src/shared/broken.ts", "../../missing.ts");
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/shared/link.ts: symlink-in-src x1",
      );
      expect(result.text).toContain(
        "STRICT src/shared/dirlink: symlink-in-src x1",
      );
      expect(result.text).toContain(
        "STRICT src/shared/broken.ts: symlink-in-src x1",
      );
    }));

  test("a tracked symlink named node_modules in src is strict", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({ "lib/s.ts": "export const s = 1;\n" });
      repo.link("src/shared/node_modules", "../../lib");
      repo.git("add", "-f", "src/shared/node_modules");
      repo.commit("add node_modules symlink");
      repo.write({
        "src/shared/probe.ts":
          'import { s } from "./node_modules/s.ts";\n\nexport const probe = s;\n',
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/shared/node_modules: symlink-in-src x1",
      );
    }));

  test("a tracked symlink inside node_modules under src is strict", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({ "lib/s.ts": "export const s = 1;\n" });
      repo.link("src/shared/node_modules/lib", "../../../lib");
      repo.git("add", "-f", "src/shared/node_modules/lib");
      repo.commit("add nested symlink");
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/shared/node_modules/lib: symlink-in-src x1",
      );
    }));

  test("symlinks in src with any extension are strict with their extension kept", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "lib/logo.png": "png\n",
        "lib/data.json": "{}\n",
        "lib/assets/clean.ts": "export const clean = 1;\n",
      });
      repo.link("src/logo.png", "../lib/logo.png");
      repo.link("src/data.json", "../lib/data.json");
      repo.link("src/assets.v2", "../lib/assets");
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("STRICT src/logo.png: symlink-in-src x1");
      expect(result.text).toContain("STRICT src/data.json: symlink-in-src x1");
      expect(result.text).toContain("STRICT src/assets.v2: symlink-in-src x1");
    }));

  test("init and update count symlinks in src with any extension", () =>
    withRepo(legacy, (repo) => {
      repo.write({
        "lib/logo.png": "png\n",
        "lib/data.json": "{}\n",
        "lib/assets/clean.ts": "export const clean = 1;\n",
      });
      repo.link("src/logo.png", "../lib/logo.png");
      repo.link("src/data.json", "../lib/data.json");
      repo.link("src/assets.v2", "../lib/assets");
      const init = repo.adoption("init");
      expect(init.status).toBe(0);
      expect(repo.baseline()["src/logo.png"]).toEqual({ "symlink-in-src": 1 });
      expect(repo.baseline()["src/data.json"]).toEqual({ "symlink-in-src": 1 });
      expect(repo.baseline()["src/assets.v2"]).toEqual({ "symlink-in-src": 1 });
      const update = repo.adoption("update");
      expect(update.status).toBe(0);
      expect(repo.baseline()["src/assets.v2"]).toEqual({ "symlink-in-src": 1 });
    }));

  test("a new relative import inside src is not a boundary violation", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/shared/nested/probe.ts":
          'import { clean } from "../../clean.ts";\n\nexport const probe = clean;\n',
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(0);
      expect(result.text).toContain("adoption: ok");
    }));

  test("a new file listed by .ignore is strict", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        ".ignore": "src/shared/ignored-by-dot.ts\n",
        "src/shared/ignored-by-dot.ts": swallowedCatch,
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/shared/ignored-by-dot.ts: no-swallowed-catch x1",
      );
    }));

  test("a new file listed by .rgignore is strict", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        ".rgignore": "src/shared/ignored-by-rg.ts\n",
        "src/shared/ignored-by-rg.ts": swallowedCatch,
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/shared/ignored-by-rg.ts: no-swallowed-catch x1",
      );
    }));

  test("gitignored output directories are not scanned", () =>
    withRepo(
      {
        ".gitignore": "node_modules\ndist/\nbuild/\ncoverage/\n",
        "src/clean.ts": "export const clean = 1;\n",
        "dist/probe.ts": swallowedCatch,
        "build/probe.ts": swallowedCatch,
        "coverage/probe.ts": swallowedCatch,
      },
      (repo) => {
        expect(repo.adoption("scan").status).toBe(0);
        const init = repo.adoption("init");
        expect(init.status).toBe(0);
        expect(repo.baseline()).toEqual({});
        expect(repo.adoption("update").status).toBe(0);
        expect(repo.baseline()).toEqual({});
        expect(repo.adoption("scan").status).toBe(0);
      },
    ));

  test("a real node_modules directory is not scanned", realNodeModulesScenario);

  test("a real node_modules directory works under MIMEOGRAPH_BIN without repository tool files", async () => {
    const binDir = mkdtempSync(join(tmpdir(), "mimeograph-bin-"));
    try {
      const binary = join(binDir, "mimeograph");
      writeFileSync(
        binary,
        [
          "#!/bin/sh",
          "printf '%s\\n' \"$@\"",
          'if [ "$1" = init ]; then',
          "  mkdir -p adoption",
          "  printf '{\"version\":1,\"violations\":{}}' > adoption/baseline.json",
          "fi",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      await withMimeographBinEnv(binary, () => realNodeModulesScenario());
    } finally {
      rmSync(binDir, { recursive: true, force: true });
    }
  });

  test("a suppression comment in adoption mode reports the file and is prohibited", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/legacy/b.ts": "// ast-grep-ignore\nexport const b = 1;\n",
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "src/legacy/b.ts: suppression is prohibited",
      );
    }));

  test("a new file in a hidden directory is strict", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        "src/main.ts":
          'import { probe } from "./shared/.x/p.ts";\n\nconsole.log(probe());\n',
        "src/shared/.x/p.ts": swallowedCatch,
      });
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/shared/.x/p.ts: no-swallowed-catch x1",
      );
    }));

  test("a new gitignored file force-added to git is strict", () =>
    withRepo(legacy, (repo) => {
      adopted(repo);
      repo.write({
        ".gitignore": "node_modules\nsrc/shared/ignored-by-git.ts\n",
        "src/shared/ignored-by-git.ts": swallowedCatch,
      });
      repo.git("add", "-f", "src/shared/ignored-by-git.ts");
      repo.commit("force add ignored file");
      const result = repo.adoption("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "STRICT src/shared/ignored-by-git.ts: no-swallowed-catch x1",
      );
    }));

  test("init counts violations in ignored, hidden and force-added files", () =>
    withRepo(
      {
        ".gitignore": "node_modules\nsrc/shared/ignored-by-git.ts\n",
        ".ignore": "src/shared/ignored-by-dot.ts\n",
        "src/main.ts":
          'import { probe } from "./shared/.x/p.ts";\n\nconsole.log(probe());\n',
        "src/shared/ignored-by-dot.ts": swallowedCatch,
        "src/shared/.x/p.ts": swallowedCatch,
        "src/shared/ignored-by-git.ts": swallowedCatch,
      },
      (repo) => {
        repo.git("add", "-f", "src/shared/ignored-by-git.ts");
        repo.commit("force add ignored file");
        const result = repo.adoption("init");
        expect(result.status).toBe(0);
        expect(repo.baseline()).toEqual({
          "src/shared/.x/p.ts": { "no-swallowed-catch": 1 },
          "src/shared/ignored-by-dot.ts": { "no-swallowed-catch": 1 },
          "src/shared/ignored-by-git.ts": { "no-swallowed-catch": 1 },
        });
      },
    ));
});
