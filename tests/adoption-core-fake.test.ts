import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import fakePack from "./fixtures/packs/fake/index.mts";

const baselineFile = "adoption/baseline.json";

const coreUrl = new URL(
  "../tools/adoption/core/adoption.mts",
  import.meta.url,
).href;
const fakePackUrl = new URL(
  "./fixtures/packs/fake/index.mts",
  import.meta.url,
).href;

const runner = [
  `import { init, scan, update } from ${JSON.stringify(coreUrl)};`,
  `import fakePack from ${JSON.stringify(fakePackUrl)};`,
  "const packs = [fakePack];",
  'const config = { sourceRoot: "lib" };',
  "const command = process.env.FAKE_PACK_COMMAND;",
  "const options = { cwd: process.cwd(), env: {}, config, packs };",
  "let status;",
  'if (command === "scan") {',
  "  status = await scan(options);",
  '} else if (command === "init") {',
  "  status = await init(options);",
  '} else if (command === "update") {',
  "  status = await update(options);",
  "} else {",
  "  throw new Error(`unknown command ${String(command)}`);",
  "}",
  "process.exitCode = status;",
].join("\n");

interface Outcome {
  status: number;
  text: string;
}

class FakeRepo {
  readonly dir: string;

  constructor(files: Record<string, string>) {
    this.dir = mkdtempSync(join(tmpdir(), "adoption-fake-"));
    this.write(files);
    this.git("init", "-q", "-b", "main");
    this.commit("base");
  }

  private cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.startsWith("VITEST") &&
          !key.startsWith("GIT_") &&
          key !== "ADOPTION_BASE" &&
          key !== "GITHUB_BASE_REF",
      ),
    );
    env.NO_COLOR = "1";
    return { ...env, ...extra };
  }

  write(files: Record<string, string>): void {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(this.dir, path)), { recursive: true });
      writeFileSync(join(this.dir, path), content);
    }
  }

  read(path: string): string {
    return readFileSync(join(this.dir, path), "utf8");
  }

  git(...args: string[]): string {
    const result = spawnSync("git", args, {
      cwd: this.dir,
      encoding: "utf8",
      env: this.cleanEnv({
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_AUTHOR_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "test",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "commit.gpgsign",
        GIT_CONFIG_VALUE_0: "false",
      }),
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    }
    return result.stdout;
  }

  commit(message: string): void {
    this.git("add", "-A");
    this.git("commit", "-q", "-m", message);
  }

  run(command: string): Outcome {
    const result = spawnSync(
      "node",
      [
        "--disable-warning=ExperimentalWarning",
        "--input-type=module",
        "--eval",
        runner,
      ],
      {
        cwd: this.dir,
        encoding: "utf8",
        env: this.cleanEnv({ FAKE_PACK_COMMAND: command }),
      },
    );
    return {
      status: result.status ?? -1,
      text: `${result.stdout}${result.stderr}`,
    };
  }

  baseline(): Record<string, Record<string, number>> {
    const parsed: {
      violations: Record<string, Record<string, number>>;
    } = JSON.parse(this.read(baselineFile));
    return parsed.violations;
  }

  destroy(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

function withFakeRepo(
  files: Record<string, string>,
  body: (repo: FakeRepo) => void,
): void {
  const repo = new FakeRepo(files);
  try {
    body(repo);
  } finally {
    repo.destroy();
  }
}

const legacy = {
  "lib/legacy.fake": "alpha\nalpha\nbeta\n",
  "lib/other.fake": "beta\n",
};

function adopt(repo: FakeRepo): void {
  expect(repo.run("init").status).toBe(0);
  repo.commit("adopt");
}

describe("core with the fake language pack", () => {
  test("the fake pack declares its extension and two rules", () => {
    expect(fakePack.id).toBe("fake");
    expect(fakePack.extensions).toEqual([".fake"]);
    expect(fakePack.ruleIds()).toEqual(["fake-alpha", "fake-beta"]);
  });

  test("init writes the fake violations and scan passes after committing", () =>
    withFakeRepo(legacy, (repo) => {
      const init = repo.run("init");
      expect(init.status).toBe(0);
      expect(init.text).toContain("wrote adoption/baseline.json");
      expect(repo.baseline()).toEqual({
        "lib/legacy.fake": { "fake-alpha": 2, "fake-beta": 1 },
        "lib/other.fake": { "fake-beta": 1 },
      });
      repo.commit("adopt");
      const scan = repo.run("scan");
      expect(scan.status).toBe(0);
      expect(scan.text).toContain("adoption: ok");
    }));

  test("a new fake file is STRICT", () =>
    withFakeRepo(legacy, (repo) => {
      adopt(repo);
      repo.write({ "lib/new.fake": "alpha\n" });
      const result = repo.run("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain("STRICT lib/new.fake: fake-alpha x1");
    }));

  test("an untouched fake file with more violations than allowed is NEW", () =>
    withFakeRepo(legacy, (repo) => {
      adopt(repo);
      repo.write({
        [baselineFile]: repo
          .read(baselineFile)
          .replace('"fake-alpha": 2', '"fake-alpha": 1'),
      });
      const result = repo.run("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "NEW    lib/legacy.fake: fake-alpha x2, baseline allows 1",
      );
    }));

  test("raising the baseline is GROWTH against the base", () =>
    withFakeRepo(legacy, (repo) => {
      adopt(repo);
      repo.write({
        [baselineFile]: repo
          .read(baselineFile)
          .replace('"fake-alpha": 2', '"fake-alpha": 3'),
      });
      const result = repo.run("scan");
      expect(result.status).toBe(1);
      expect(result.text).toContain(
        "GROWTH lib/legacy.fake: fake-alpha x3 in adoption/baseline.json, 2 at the base",
      );
    }));

  test("cleaning a fake file is STALE and update drops the entry", () =>
    withFakeRepo(legacy, (repo) => {
      adopt(repo);
      repo.write({ "lib/other.fake": "clean\n" });
      const stale = repo.run("scan");
      expect(stale.status).toBe(1);
      expect(stale.text).toContain(
        "STALE  lib/other.fake: fake-beta x0, baseline still lists 1",
      );
      const update = repo.run("update");
      expect(update.status).toBe(0);
      expect(repo.baseline()).toEqual({
        "lib/legacy.fake": { "fake-alpha": 2, "fake-beta": 1 },
      });
      const after = repo.run("scan");
      expect(after.status).toBe(0);
      expect(after.text).toContain("adoption: ok");
    }));

  test("update shrinks the fake counts to the current scan", () =>
    withFakeRepo(legacy, (repo) => {
      adopt(repo);
      repo.write({ "lib/legacy.fake": "beta\n" });
      const update = repo.run("update");
      expect(update.status).toBe(0);
      expect(repo.baseline()).toEqual({
        "lib/legacy.fake": { "fake-beta": 1 },
        "lib/other.fake": { "fake-beta": 1 },
      });
    }));
});
