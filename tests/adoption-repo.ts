import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
export const baselineFile = "adoption/baseline.json";

const baseTemplates = new Map<string, string>();
const adoptedTemplates = new Map<string, string>();
const templateDirs = new Set<string>();

afterAll(() => {
  for (const directory of templateDirs) {
    rmSync(directory, { recursive: true, force: true });
  }
  templateDirs.clear();
});

function templateKey(
  files: Record<string, string>,
  branch: string,
  mimeographBin: string,
): string {
  const entries = Object.entries(files).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const mode = mimeographBin === "" ? "node" : `bin:${mimeographBin}`;
  return `${branch}\0${mode}\0${JSON.stringify(entries)}`;
}

function isMissingUnderGit(error: unknown, path: string): boolean {
  if (!(error instanceof Error) || !("code" in error)) {
    return false;
  }
  return error.code === "ENOENT" && path.split(sep).includes(".git");
}

export function copyTree(source: string, destination: string): void {
  let info: ReturnType<typeof lstatSync>;
  try {
    info = lstatSync(source);
  } catch (error) {
    if (isMissingUnderGit(error, source)) {
      return;
    }
    throw error;
  }
  if (info.isSymbolicLink()) {
    mkdirSync(dirname(destination), { recursive: true });
    try {
      symlinkSync(readlinkSync(source), destination);
    } catch (error) {
      if (isMissingUnderGit(error, source)) {
        return;
      }
      throw error;
    }
    return;
  }
  if (info.isDirectory()) {
    mkdirSync(destination, { recursive: true });
    for (const entry of readdirSync(source)) {
      copyTree(join(source, entry), join(destination, entry));
    }
    return;
  }
  mkdirSync(dirname(destination), { recursive: true });
  try {
    copyFileSync(source, destination);
    chmodSync(destination, info.mode);
  } catch (error) {
    if (isMissingUnderGit(error, source)) {
      return;
    }
    throw error;
  }
}

function snapshot(dir: string): string {
  const parent = mkdtempSync(join(tmpdir(), "adoption-template-"));
  templateDirs.add(parent);
  const copy = join(parent, "repo");
  copyTree(dir, copy);
  return copy;
}

interface Outcome {
  status: number;
  stdout: string;
  stderr: string;
  text: string;
}

export const legacy: Record<string, string> = {
  "src/legacy/a.ts": [
    "// legacy comment one",
    "export function parse(text: string): unknown {",
    "  try {",
    "    return JSON.parse(text);",
    "  } catch (e) {}",
    "  return undefined; // legacy comment two",
    "}",
    "",
  ].join("\n"),
  "src/legacy/b.ts": "// legacy comment\nexport const b = 1;\n",
  "src/app/main.ts":
    'import { y } from "../features/y/inner.ts";\n\nexport const z = y;\n',
  "src/clean.ts": "export const clean = 1;\n",
};

export const cleanA = [
  "export function parse(text: string): unknown {",
  "  return JSON.parse(text);",
  "}",
  "",
].join("\n");

export const swallowedCatch = [
  "export function probe(): unknown {",
  "  try {",
  '    JSON.parse("bad");',
  "  } catch (e) {",
  "    console.log(e);",
  "  }",
  "  return undefined;",
  "}",
  "",
].join("\n");

class Repo {
  readonly dir: string;
  readonly templateKey: string;
  private readonly parent: string;
  private readonly bin: string;
  private readonly mimeographBin: string;

  constructor(
    files: Record<string, string>,
    branch = "main",
    options: { mimeographBin?: string } = {},
  ) {
    const configured =
      options.mimeographBin ?? process.env.MIMEOGRAPH_BIN ?? "";
    this.mimeographBin = configured.trim();
    const useBinary = this.mimeographBin !== "";
    this.templateKey = templateKey(files, branch, this.mimeographBin);
    this.parent = mkdtempSync(join(tmpdir(), "adoption-"));
    this.dir = join(this.parent, "repo");
    this.bin = join(root, "node_modules", ".bin");
    const cached = baseTemplates.get(this.templateKey);
    if (cached !== undefined) {
      copyTree(cached, this.dir);
      return;
    }
    mkdirSync(this.dir);
    if (!useBinary) {
      for (const entry of ["rules", "sgconfig.yml"]) {
        cpSync(join(root, entry), join(this.dir, entry), { recursive: true });
      }
      symlinkSync(join(root, "tools"), join(this.dir, "tools"));
      symlinkSync(join(root, "node_modules"), join(this.dir, "node_modules"));
    }
    writeFileSync(join(this.dir, ".gitignore"), "node_modules\n");
    this.write(files);
    this.git("init", "-q", "-b", branch);
    this.commit("base");
    baseTemplates.set(this.templateKey, snapshot(this.dir));
  }

  write(files: Record<string, string>): void {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(this.dir, path)), { recursive: true });
      writeFileSync(join(this.dir, path), content);
    }
  }

  link(path: string, target: string): void {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true });
    symlinkSync(target, join(this.dir, path));
  }

  read(path: string): string {
    return readFileSync(join(this.dir, path), "utf8");
  }

  exists(path: string): boolean {
    return existsSync(join(this.dir, path));
  }

  git(...args: string[]): string {
    const result = spawnSync("git", args, {
      cwd: this.dir,
      encoding: "utf8",
      env: this.env({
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

  env(extra: Record<string, string>): NodeJS.ProcessEnv {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.startsWith("VITEST") &&
          !key.startsWith("GIT_") &&
          key !== "ADOPTION_BASE" &&
          key !== "GITHUB_BASE_REF",
      ),
    );
    env.PATH = `${this.bin}:${process.env.PATH ?? ""}`;
    env.NO_COLOR = "1";
    return { ...env, ...extra };
  }

  adoption(
    command: string,
    extra: Record<string, string> = {},
    cwd: string = this.dir,
  ): Outcome {
    const options = { cwd, encoding: "utf8" as const, env: this.env(extra) };
    const result =
      this.mimeographBin !== ""
        ? spawnSync(this.mimeographBin, [command], options)
        : spawnSync(
            "node",
            [
              "--disable-warning=ExperimentalWarning",
              join(this.dir, "tools/adoption/cli.mts"),
              command,
            ],
            options,
          );
    return {
      status: result.status ?? -1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      text: `${result.stdout}${result.stderr}`,
    };
  }

  baseline(): Record<string, Record<string, number>> {
    const parsed: { violations: Record<string, Record<string, number>> } =
      JSON.parse(this.read(baselineFile));
    return parsed.violations;
  }

  destroy(): void {
    rmSync(this.parent, { recursive: true, force: true });
  }
}

export async function withRepo(
  files: Record<string, string>,
  body: (repo: Repo) => void,
  branch = "main",
  options: { mimeographBin?: string } = {},
): Promise<void> {
  const repo = new Repo(files, branch, options);
  try {
    body(repo);
  } finally {
    repo.destroy();
  }
}

export function withMimeographBinEnv<T>(bin: string, body: () => T): T {
  const previous = process.env.MIMEOGRAPH_BIN;
  process.env.MIMEOGRAPH_BIN = bin;
  try {
    return body();
  } finally {
    if (previous === undefined) {
      delete process.env.MIMEOGRAPH_BIN;
    } else {
      process.env.MIMEOGRAPH_BIN = previous;
    }
  }
}

export function adopted(repo: Repo): void {
  const cached = adoptedTemplates.get(repo.templateKey);
  if (cached !== undefined) {
    rmSync(repo.dir, { force: true, recursive: true });
    copyTree(cached, repo.dir);
    return;
  }
  repo.git("switch", "-q", "-c", "adopt");
  expect(repo.adoption("init").status).toBe(0);
  repo.commit("adopt");
  repo.git("switch", "-q", "main");
  repo.git("merge", "-q", "--ff-only", "adopt");
  repo.git("switch", "-q", "-c", "work");
  adoptedTemplates.set(repo.templateKey, snapshot(repo.dir));
}
