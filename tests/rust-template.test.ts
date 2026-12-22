import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));

const panicLints = [
  "unwrap_used",
  "expect_used",
  "panic",
  "todo",
  "unimplemented",
  "unreachable",
  "dbg_macro",
  "let_underscore_must_use",
];

function workflowJob(workflow: string, name: string): string {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  if (start === -1) {
    return "";
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}[A-Za-z0-9_-]+:$/.test(line));
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join("\n");
}

function tomlSection(text: string, name: string): string {
  const lines = text.split("\n");
  const start = lines.indexOf(`[${name}]`);
  if (start === -1) {
    return "";
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("["));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

function tomlValue(section: string, key: string): string | undefined {
  for (const line of section.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    const equals = trimmed.indexOf("=");
    if (equals === -1) {
      continue;
    }
    if (trimmed.slice(0, equals).trim() !== key) {
      continue;
    }
    return trimmed.slice(equals + 1).trim();
  }
  return undefined;
}

function tomlEntryLines(section: string): string[] {
  return section
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

function rustFiles(directory: string): string[] {
  const found: string[] = [];
  const visit = (relative: string): void => {
    const current = relative === "" ? directory : join(directory, relative);
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile() && entry.name.endsWith(".rs")) {
        found.push(path);
      }
    }
  };
  visit("");
  return found.sort();
}

const violations: Record<string, { path: string; content: string }> = {
  "rs-feature-boundaries": {
    path: "src/shared/probe.rs",
    content: "use crate::features::example_b::double_label;\n",
  },
  "rs-no-comments": {
    path: "src/shared/probe.rs",
    content: "pub fn probe() {}\n// nope\n",
  },
  "rs-no-panic-or-swallowed-err": {
    path: "src/shared/probe.rs",
    content: "pub fn probe() { let value = Some(1).unwrap(); }\n",
  },
  "rs-no-shadow-prelude": {
    path: "src/shared/probe.rs",
    content: "pub struct Result;\n",
  },
  "rs-no-unsafe": {
    path: "src/shared/probe.rs",
    content: "pub fn probe() { unsafe { let value = 1; } }\n",
  },
  "rs-parse-error": {
    path: "src/shared/probe.rs",
    content: "fn broken() {\n",
  },
  "rs-string-escape": {
    path: "src/shared/probe.rs",
    content: 'pub fn probe() -> &\'static str { "\\x41" }\n',
  },
};

const fileRuleIds = Object.keys(violations).sort();

interface Extra {
  files?: Record<string, string>;
  symlinks?: Record<string, string>;
}

function assembleTemplate(extra: Extra = {}): string {
  const parent = mkdtempSync(join(tmpdir(), "rust-template-"));
  const dir = join(parent, "repo");
  cpSync(join(root, "templates/rust"), dir, { recursive: true });
  for (const [path, content] of Object.entries(extra.files ?? {})) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  for (const [path, target] of Object.entries(extra.symlinks ?? {})) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    symlinkSync(target, join(dir, path));
  }
  return dir;
}

interface AstResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runScan(dir: string): Promise<AstResult> {
  const env = { ...process.env, NO_COLOR: "1" };
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.env.MIMEOGRAPH_BIN ?? "mimeograph",
      ["scan"],
      {
        cwd: dir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      reject(new Error("could not run mimeograph scan", { cause: error }));
    });
    child.on("close", (code) => {
      resolve({ status: code ?? -1, stdout, stderr });
    });
  });
}

function diagnosticsFor(stderr: string): string[] {
  return stderr.split("\n").filter((line) => line !== "");
}

async function withTemplate<T>(
  extra: Extra,
  body: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = assembleTemplate(extra);
  try {
    return await body(dir);
  } finally {
    rmSync(dirname(dir), { recursive: true, force: true });
  }
}

describe.concurrent(
  "rust template adoption ratchet",
  { timeout: 60_000 },
  () => {
    test("clean assembled template passes mimeograph scan with empty stderr", async () => {
      await withTemplate({}, async (dir) => {
        const result = await runScan(dir);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
      });
      expect(rustFiles(join(root, "templates/rust"))).toEqual([
        "src/features/example_a/mod.rs",
        "src/features/example_b/core.rs",
        "src/features/example_b/mod.rs",
        "src/features/mod.rs",
        "src/lib.rs",
        "src/main.rs",
        "src/shared/mod.rs",
        "src/shared/text.rs",
        "tests/app.rs",
      ]);
    });

    test.each(fileRuleIds)(
      "violation of %s fails mimeograph scan once",
      async (id) => {
        const violation = violations[id];
        if (violation === undefined) {
          throw new Error(`missing violation fixture for ${id}`);
        }
        await withTemplate(
          { files: { [violation.path]: violation.content } },
          async (dir) => {
            const result = await runScan(dir);
            expect(result.status).toBe(1);
            const diagnostics = diagnosticsFor(result.stderr);
            expect(diagnostics).toHaveLength(1);
            expect(diagnostics[0]?.startsWith(`${violation.path}:`)).toBe(true);
            expect(diagnostics[0] ?? "").toContain(`${id}:`);
          },
        );
      },
    );

    test("violation of rs-symlink-in-src fails mimeograph scan once", async () => {
      const path = "src/shared/link.rs";
      await withTemplate({ symlinks: { [path]: "text.rs" } }, async (dir) => {
        const result = await runScan(dir);
        expect(result.status).toBe(1);
        const diagnostics = diagnosticsFor(result.stderr);
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.startsWith(`${path}:`)).toBe(true);
        expect(diagnostics[0] ?? "").toContain("rs-symlink-in-src:");
      });
    });

    test("two occurrences of the same rule on one line produce two diagnostics", async () => {
      const path = "src/shared/probe.rs";
      const content = "fn p(){Some(1).unwrap();Some(2).unwrap();}\n";
      await withTemplate({ files: { [path]: content } }, async (dir) => {
        const result = await runScan(dir);
        expect(result.status).toBe(1);
        const diagnostics = diagnosticsFor(result.stderr);
        expect(diagnostics).toHaveLength(2);
        for (const diagnostic of diagnostics) {
          expect(diagnostic.startsWith(`${path}:`)).toBe(true);
          expect(diagnostic).toContain("rs-no-panic-or-swallowed-err:");
        }
      });
    });

    test("suppression attribute fails mimeograph scan with the injected file", async () => {
      const path = "src/shared/probe.rs";
      const content = "#[allow(dead_code)]\npub fn probe() {}\n";
      await withTemplate({ files: { [path]: content } }, async (dir) => {
        const result = await runScan(dir);
        expect(result.status).toBe(1);
        const diagnostics = diagnosticsFor(result.stderr);
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.startsWith(`${path}:`)).toBe(true);
        expect(diagnostics[0] ?? "").toContain("suppression is prohibited");
      });
    });

    test("ast-grep-ignore comment fails mimeograph scan with the injected file", async () => {
      const path = "src/shared/probe.rs";
      const content = "// ast-grep-ignore\npub fn probe() {}\n";
      await withTemplate({ files: { [path]: content } }, async (dir) => {
        const result = await runScan(dir);
        expect(result.status).toBe(1);
        const diagnostics = diagnosticsFor(result.stderr);
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.startsWith(`${path}:`)).toBe(true);
        expect(diagnostics[0] ?? "").toContain("suppression is prohibited");
      });
    });

    test("Cargo.toml declares package, zero dependencies and strict Rust lints", () => {
      const cargo = readFileSync(
        join(root, "templates/rust/Cargo.toml"),
        "utf8",
      );
      const pkg = tomlSection(cargo, "package");
      expect(tomlValue(pkg, "name")).toBe('"app"');
      expect(tomlValue(pkg, "version")).toBe('"0.1.0"');
      expect(tomlValue(pkg, "edition")).toBe('"2024"');
      expect(tomlValue(pkg, "rust-version")).toBe('"1.99.1"');
      const dependencies = tomlSection(cargo, "dependencies");
      const devDependencies = tomlSection(cargo, "dev-dependencies");
      expect(tomlEntryLines(dependencies)).toEqual([]);
      expect(tomlEntryLines(devDependencies)).toEqual([]);
      const rust = tomlSection(cargo, "lints.rust");
      expect(tomlValue(rust, "unsafe_code")).toBe('"forbid"');
      expect(tomlValue(rust, "warnings")).toBe('"deny"');
      const clippy = tomlSection(cargo, "lints.clippy");
      for (const group of ["all", "pedantic"]) {
        const value = tomlValue(clippy, group) ?? "";
        expect(value).toMatch(/\blevel\s*=\s*"deny"/);
        expect(value).toMatch(/\bpriority\s*=\s*-1/);
      }
      for (const lint of panicLints) {
        expect(tomlValue(clippy, lint)).toBe('"deny"');
      }
      const allowedAllowKeys = new Set([
        "missing_errors_doc",
        "missing_panics_doc",
      ]);
      const allowedClippyKeys = new Set([
        "all",
        "pedantic",
        ...panicLints,
        ...allowedAllowKeys,
      ]);
      const allowKeys: string[] = [];
      let previousComment = false;
      for (const line of clippy.split("\n")) {
        const trimmed = line.trim();
        if (trimmed === "") {
          continue;
        }
        if (trimmed.startsWith("#")) {
          previousComment = trimmed.slice(1).trim().length > 0;
          continue;
        }
        const equals = trimmed.indexOf("=");
        if (equals === -1) {
          previousComment = false;
          continue;
        }
        const key = trimmed.slice(0, equals).trim();
        const rawValue = trimmed.slice(equals + 1).trim();
        const commentAt = rawValue.indexOf("#");
        let value = rawValue;
        if (commentAt !== -1) {
          value = rawValue.slice(0, commentAt);
        }
        value = value.trim();
        const hasComment =
          previousComment ||
          (commentAt !== -1 && rawValue.slice(commentAt + 1).trim().length > 0);
        previousComment = false;
        expect(allowedClippyKeys.has(key)).toBe(true);
        const allowLiteral = value === '"allow"';
        const allowGroup = /\blevel\s*=\s*"allow"/.test(value);
        if (allowLiteral || allowGroup) {
          expect(allowedAllowKeys.has(key)).toBe(true);
          expect(hasComment).toBe(true);
          allowKeys.push(key);
        }
      }
      expect(allowKeys.length).toBeLessThanOrEqual(2);
      expect(new Set(allowKeys).size).toBe(allowKeys.length);
    });

    test("rust-toolchain.toml pins Rust 1.99.1 with rustfmt and clippy", () => {
      const toolchain = readFileSync(
        join(root, "templates/rust/rust-toolchain.toml"),
        "utf8",
      );
      const section = tomlSection(toolchain, "toolchain");
      expect(tomlValue(section, "channel")).toBe('"1.99.1"');
      expect(tomlValue(section, "components")).toBe('["rustfmt", "clippy"]');
      expect(tomlValue(section, "profile")).toBe('"minimal"');
    });

    test("template does not ship Node, pnpm or ast-grep files", () => {
      for (const path of [
        "package.json",
        "pnpm-workspace.yaml",
        "sgconfig.yml",
      ]) {
        expect(existsSync(join(root, "templates/rust", path))).toBe(false);
      }
    });

    test("template ignores build outputs and selects the rust pack on src", () => {
      const gitignore = readFileSync(
        join(root, "templates/rust/.gitignore"),
        "utf8",
      );
      expect(gitignore).not.toContain("node_modules");
      const ignored = gitignore.split("\n").filter((line) => line !== "");
      expect(ignored).toEqual(["target/"]);
      const config = JSON.parse(
        readFileSync(join(root, "templates/rust/mimeograph.json"), "utf8"),
      ) as { version: number; sourceRoot: string; packs: string[] };
      expect(config).toEqual({
        version: 1,
        sourceRoot: "src",
        packs: ["rust"],
      });
    });

    test("Cargo.lock is version 4 with a single app package", () => {
      const lock = readFileSync(
        join(root, "templates/rust/Cargo.lock"),
        "utf8",
      );
      expect(lock).toMatch(/^version = 4$/m);
      expect(lock.match(/^\[\[package\]\]$/gm) ?? []).toHaveLength(1);
      expect(lock).toMatch(/^name = "app"$/m);
      expect(lock).toMatch(/^version = "0\.1\.0"$/m);
    });

    test("template does not duplicate rules, pack, core or baseline", () => {
      for (const path of [
        "mimeograph.json",
        "Cargo.toml",
        "Cargo.lock",
        "rust-toolchain.toml",
        "AGENTS.md",
        "README.md",
      ]) {
        expect(existsSync(join(root, "templates/rust", path))).toBe(true);
      }
      for (const path of [
        "package.json",
        "pnpm-workspace.yaml",
        "sgconfig.yml",
        "rules",
        "tools",
        "adoption/baseline.json",
      ]) {
        expect(existsSync(join(root, "templates/rust", path))).toBe(false);
      }
    });

    test("template Cargo.toml declares package app with no lib or workspace", () => {
      const cargo = readFileSync(
        join(root, "templates/rust/Cargo.toml"),
        "utf8",
      );
      const pkg = tomlSection(cargo, "package");
      expect(tomlValue(pkg, "name")).toBe('"app"');
      expect(tomlSection(cargo, "lib")).toBe("");
      expect(tomlSection(cargo, "workspace")).toBe("");
    });

    test("CI workflow gates the Rust template in a temporary checkout", () => {
      const workflow = readFileSync(
        join(root, ".github/workflows/ci.yml"),
        "utf8",
      );
      const job = workflowJob(workflow, "rust-template");
      expect(job).not.toBe("");
      expect(job).toContain("needs: cli-rust");
      expect(job).toContain("runs-on: ubuntu-latest");
      expect(job).toContain("timeout-minutes: 10");
      expect(job).toContain(
        "uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2",
      );
      expect(job).toContain("name: mimeograph-linux-x86_64");
      expect(job).toContain("path: ${{ runner.temp }}/mimeograph-bin");
      expect(job).toContain(
        'chmod +x "$RUNNER_TEMP/mimeograph-bin/mimeograph"',
      );
      expect(job).toContain(
        'echo "$RUNNER_TEMP/mimeograph-bin" >> "$GITHUB_PATH"',
      );
      expect(job).toContain('git init -q -b main "$TARGET"');
      expect(job).toContain(
        'git archive HEAD templates/rust | tar -x -C "$STAGE"',
      );
      expect(job).toContain('cp -R "$STAGE/templates/rust/." "$TARGET/"');
      expect(job).not.toContain("tools/adoption");
      expect(job).not.toContain("rules/rust");
      expect(job).toContain('rm -rf "$STAGE"');
      expect(job).toContain(
        'echo "RUST_TEMPLATE_DIR=$TARGET" >> "$GITHUB_ENV"',
      );
      expect(job).toMatch(/rustc --version[\s\S]*1\.99\.1/);
      expect(job).toContain("grep -Eq '^rustc 1\\.99\\.1 '");
      expect(job).not.toContain('[[ "$version" != *1.99.1* ]]');
      expect(job).toContain(
        "cargo metadata --offline --locked --format-version 1",
      );
      expect(job).toContain("python3 -c");
      expect(job).toContain('len(metadata["packages"]) != 1');
      expect(job).toContain('pkg["name"] != "app"');
      expect(job).toContain('pkg["edition"] != "2024"');
      expect(job).toContain('pkg["rust_version"] != "1.99.1"');
      expect(job).toContain('len(pkg["dependencies"]) != 0');
      expect(job).toContain('has_target("lib", "src/lib.rs")');
      expect(job).toContain('has_target("bin", "src/main.rs")');
      expect(job).toContain('has_target("test", "tests/app.rs")');
      expect(job).not.toContain("node --input-type=module");
      expect(job).not.toContain("node:fs");
      expect(job).not.toContain("pnpm/action-setup");
      expect(job).not.toContain("actions/setup-node");
      expect(job).not.toContain("pnpm install");
      expect(job).not.toContain("pnpm check");
      expect(job).toContain(
        "cargo fmt --all -- --check && cargo clippy --all-targets --all-features --locked -- -D warnings && mimeograph scan && cargo test --all-targets --locked",
      );
      const usesLines = workflow
        .split("\n")
        .filter((line) => /^\s*(?:-\s+)?uses:/.test(line));
      expect(usesLines.length).toBeGreaterThan(0);
      for (const line of usesLines) {
        expect(line).toMatch(/uses:\s+\S+@[0-9a-f]{40}(?:\s+#.*)?$/);
      }
    });

    test("template AGENTS.md and README.md document the Rust workflow", () => {
      const agents = readFileSync(
        join(root, "templates/rust/AGENTS.md"),
        "utf8",
      );
      const gate =
        "cargo fmt --all -- --check && cargo clippy --all-targets --all-features --locked -- -D warnings && mimeograph scan && cargo test --all-targets --locked";
      expect(agents).not.toMatch(/\bpnpm\b/);
      expect(agents).toContain(gate);
      expect(agents).toContain("mimeograph scan");
      expect(agents).toContain("mimeograph init");
      expect(agents).toContain("mimeograph update");
      expect(agents).toContain("Zero comments");
      expect(agents).toContain("Do not panic");
      expect(agents).toContain("`unsafe`");
      expect(agents).toContain("prelude");
      expect(agents).toContain("Symbolic links");
      expect(agents).not.toContain("TypeScript");
      expect(agents).not.toContain("Python");
      expect(agents).not.toContain("React");
      expect(agents).not.toMatch(/\bGo\b/);
      const readme = readFileSync(
        join(root, "templates/rust/README.md"),
        "utf8",
      );
      expect(readme).not.toMatch(/\bpnpm\b/);
      expect(readme).toContain(gate);
      expect(readme).toContain("mimeograph scan");
      expect(readme).toContain("mimeograph init");
      expect(readme).toContain("mimeograph update");
      expect(readme).toContain("Rust 1.99.1");
      expect(readme).toContain("strict Clippy");
    });
  },
);
