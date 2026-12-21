import { spawnSync } from "node:child_process";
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

function goRuleIds(): string[] {
  return readdirSync(join(root, "rules/go"))
    .filter((name) => name.endsWith(".yml"))
    .map((name) => {
      const text = readFileSync(join(root, "rules/go", name), "utf8");
      const match = /^id:\s*(\S+)\s*$/m.exec(text);
      if (match === null) {
        throw new Error(`missing rule id in ${name}`);
      }
      return match[1] ?? "";
    })
    .sort();
}

const violations: Record<string, { path: string; content: string }> = {
  "go-feature-boundaries": {
    path: "internal/features/exampleb/probe.go",
    content:
      'package exampleb\n\nimport exampleacore "app/internal/features/examplea/core"\n\nvar _ = exampleacore.Value\n',
  },
  "go-import-allow": {
    path: "internal/shared/text/probe.go",
    content: 'package text\n\nimport "unsafe"\n',
  },
  "go-no-comments": {
    path: "internal/shared/text/probe.go",
    content: "package text\n\n// forbidden\nvar probe = 1\n",
  },
  "go-no-shadow-predeclared": {
    path: "internal/shared/text/probe.go",
    content: "package text\n\nvar len = 1\n",
  },
  "go-no-swallowed-err": {
    path: "internal/shared/text/probe.go",
    content:
      "package text\n\nfunc probe(err error) {\n\tif err != nil {\n\t\treturn\n\t}\n}\n",
  },
  "go-string-escape": {
    path: "internal/shared/text/probe.go",
    content: 'package text\n\nvar probe = "\\x41"\n',
  },
};

interface Extra {
  files?: Record<string, string>;
  symlinks?: Record<string, string>;
}

function assembleTemplate(extra: Extra = {}): string {
  const parent = mkdtempSync(join(tmpdir(), "go-template-"));
  const dir = join(parent, "repo");
  cpSync(join(root, "templates/go"), dir, { recursive: true });
  mkdirSync(join(dir, "tools"), { recursive: true });
  cpSync(join(root, "tools/adoption"), join(dir, "tools/adoption"), {
    recursive: true,
  });
  mkdirSync(join(dir, "rules"), { recursive: true });
  cpSync(join(root, "rules/go"), join(dir, "rules/go"), {
    recursive: true,
  });
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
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

function runAst(dir: string): { status: number; text: string } {
  const env = { ...process.env };
  env.PATH = `${join(root, "node_modules", ".bin")}:${env.PATH ?? ""}`;
  env.NO_COLOR = "1";
  const result = spawnSync("pnpm", ["ast"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  return {
    status: result.status ?? -1,
    text: `${result.stdout}${result.stderr}`,
  };
}

function withTemplate<T>(extra: Extra, body: (dir: string) => T): T {
  const dir = assembleTemplate(extra);
  try {
    return body(dir);
  } finally {
    rmSync(dirname(dir), { recursive: true, force: true });
  }
}

describe.concurrent("go template adoption ratchet", { timeout: 60_000 }, () => {
  test("clean assembled template passes pnpm ast", () => {
    withTemplate({}, (dir) => {
      const result = runAst(dir);
      expect(result.status).toBe(0);
    });
  });

  test.each(goRuleIds())("violation of %s fails pnpm ast", (id) => {
    const violation = violations[id];
    if (violation === undefined) {
      throw new Error(`missing violation fixture for ${id}`);
    }
    withTemplate({ files: { [violation.path]: violation.content } }, (dir) => {
      const result = runAst(dir);
      expect(result.status).not.toBe(0);
      expect(result.text).toContain(id);
    });
  });

  test("violation of go-symlink-in-src fails pnpm ast", () => {
    withTemplate(
      { symlinks: { "internal/shared/link.go": "text/text.go" } },
      (dir) => {
        const result = runAst(dir);
        expect(result.status).not.toBe(0);
        expect(result.text).toContain("go-symlink-in-src");
      },
    );
  });

  test("template does not duplicate rules, pack or core", () => {
    expect(existsSync(join(root, "templates/go/mimeograph.json"))).toBe(true);
    expect(existsSync(join(root, "templates/go/rules"))).toBe(false);
    expect(existsSync(join(root, "templates/go/tools"))).toBe(false);
  });

  test("template config uses the Go pack and internal source root", () => {
    const config = JSON.parse(
      readFileSync(join(root, "templates/go/mimeograph.json"), "utf8"),
    ) as { version: number; sourceRoot: string; packs: string[] };
    expect(config).toEqual({
      version: 1,
      sourceRoot: "internal",
      packs: ["go"],
    });
  });

  test("template gate runs checks in the required order", () => {
    const manifest = JSON.parse(
      readFileSync(join(root, "templates/go/package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(manifest.scripts.check).toBe(
      "pnpm format:check && pnpm vet && pnpm lint && pnpm ast && pnpm ast:test && pnpm test",
    );
    expect(manifest.scripts["format:check"]).toBe('test -z "$(gofmt -l .)"');
    expect(manifest.scripts.vet).toBe("go vet ./...");
    expect(manifest.scripts.lint).toBe("go tool golangci-lint run");
    expect(manifest.scripts.test).toBe("go test -race ./...");
  });

  test("template allows the ast-grep build script in pnpm workspace", () => {
    const workspace = readFileSync(
      join(root, "templates/go/pnpm-workspace.yaml"),
      "utf8",
    );
    expect(workspace).toContain("allowBuilds:");
    expect(workspace).toContain('"@ast-grep/cli": true');
  });

  test("template AGENTS.md documents the Go hard rules", () => {
    const agents = readFileSync(join(root, "templates/go/AGENTS.md"), "utf8");
    expect(agents).toContain("Zero comments");
    expect(agents).toContain("predeclared identifier");
    expect(agents).toContain("go test -race");
  });

  test("template go.mod pins module app, Go 1.27 and golangci-lint tool", () => {
    const goMod = readFileSync(join(root, "templates/go/go.mod"), "utf8");
    expect(goMod).toMatch(/^module app$/m);
    expect(goMod).toMatch(/^go 1\.27$/m);
    expect(goMod).toMatch(
      /^tool github\.com\/golangci\/golangci-lint\/v2\/cmd\/golangci-lint$/m,
    );
    expect(goMod).toContain("github.com/golangci/golangci-lint/v2 v2.16.0");
    const goSum = readFileSync(join(root, "templates/go/go.sum"), "utf8");
    expect(goSum).toContain("github.com/golangci/golangci-lint/v2 v2.16.0");
  });

  test("template golangci config disables exhaustruct_v5 without the deprecated exhaustruct alias", () => {
    const config = readFileSync(
      join(root, "templates/go/.golangci.yml"),
      "utf8",
    );
    const lines = config.split(/\r?\n/);
    const start = lines.findIndex((line) => line === "  disable:");
    expect(start).toBeGreaterThanOrEqual(0);
    const entries: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (line.trim() === "" || line.trimStart().startsWith("#")) {
        continue;
      }
      const indent = line.length - line.trimStart().length;
      if (indent <= 2) {
        break;
      }
      const match = /^\s*- (.*)$/.exec(line);
      if (match !== null) {
        entries.push((match[1] ?? "").replace(/\s+#.*$/, "").trim());
      }
    }
    expect(entries).toContain("exhaustruct_v5");
    expect(entries).not.toContain("exhaustruct");
    expect(entries.length).toBeLessThanOrEqual(6);
  });
});
