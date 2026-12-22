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

function stripYamlComment(value: string): string {
  let quote: string | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? "";
    if (quote === '"') {
      if (character === "\\") {
        index += 1;
      } else if (character === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (character === "'") {
        if (value[index + 1] === "'") {
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "#") {
      return value.slice(0, index);
    }
  }
  return value;
}

function decodeDoubleQuoted(value: string): string {
  let decoded = "";
  for (let index = 1; index < value.length - 1; index += 1) {
    const character = value[index] ?? "";
    if (character !== "\\") {
      decoded += character;
      continue;
    }
    index += 1;
    const escaped = value[index] ?? "";
    if (escaped === "n") {
      decoded += "\n";
    } else if (escaped === "t") {
      decoded += "\t";
    } else if (escaped === "r") {
      decoded += "\r";
    } else if (escaped === "0") {
      decoded += "\0";
    } else if (escaped === "u" || escaped === "x" || escaped === "U") {
      const length = escaped === "U" ? 8 : escaped === "u" ? 4 : 2;
      const hex = value.slice(index + 1, index + 1 + length);
      const code =
        hex.length === length && /^[0-9a-fA-F]+$/.test(hex)
          ? Number.parseInt(hex, 16)
          : Number.NaN;
      if (Number.isNaN(code) || code > 0x10ffff) {
        decoded += `\\${escaped}`;
      } else {
        decoded += String.fromCodePoint(code);
        index += length;
      }
    } else {
      decoded += escaped;
    }
  }
  return decoded;
}

function decodeScalar(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return decodeDoubleQuoted(value);
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  return value;
}

function parseInlineSequence(value: string): string[] {
  const inner = value.slice(1, -1);
  const items: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let index = 0; index < inner.length; index += 1) {
    const character = inner[index] ?? "";
    if (quote === '"') {
      current += character;
      if (character === "\\") {
        index += 1;
        current += inner[index] ?? "";
      } else if (character === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      current += character;
      if (character === "'") {
        if (inner[index + 1] === "'") {
          index += 1;
          current += "'";
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      current += character;
      continue;
    }
    if (character === ",") {
      const item = current.trim();
      if (item !== "") {
        items.push(decodeScalar(item));
      }
      current = "";
      continue;
    }
    current += character;
  }
  const last = current.trim();
  if (last !== "") {
    items.push(decodeScalar(last));
  }
  return items;
}

function extractDisableEntries(config: string): string[] {
  const lines = config.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const key = /^([ \t]*)disable:(.*)$/.exec(line);
    if (key === null) {
      continue;
    }
    const disableIndent = (key[1] ?? "").length;
    const rest = stripYamlComment(key[2] ?? "").trim();
    if (rest.startsWith("[")) {
      return rest.endsWith("]") ? parseInlineSequence(rest) : [];
    }
    if (rest !== "") {
      return [decodeScalar(rest)];
    }
    const entries: string[] = [];
    for (let nextIndex = index + 1; nextIndex < lines.length; nextIndex += 1) {
      const nextLine = lines[nextIndex] ?? "";
      const trimmed = nextLine.trim();
      if (trimmed === "" || trimmed.startsWith("#")) {
        continue;
      }
      const indent = nextLine.length - nextLine.trimStart().length;
      if (indent < disableIndent) {
        break;
      }
      if (indent === disableIndent && !trimmed.startsWith("-")) {
        break;
      }
      if (!trimmed.startsWith("-")) {
        continue;
      }
      const item = /^-(?:\s+(.*))?$/.exec(trimmed);
      if (item === null) {
        continue;
      }
      entries.push(decodeScalar(stripYamlComment(item[1] ?? "")));
    }
    return entries;
  }
  return [];
}

function readTemplateDisableEntries(): string[] {
  return extractDisableEntries(
    readFileSync(join(root, "templates/go/.golangci.yml"), "utf8"),
  );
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

function runScan(dir: string): { status: number; text: string } {
  const env = { ...process.env, NO_COLOR: "1" };
  const result = spawnSync(
    process.env.MIMEOGRAPH_BIN ?? "mimeograph",
    ["scan"],
    {
      cwd: dir,
      encoding: "utf8",
      env,
    },
  );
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
  test("clean assembled template passes mimeograph scan", () => {
    withTemplate({}, (dir) => {
      const result = runScan(dir);
      expect(result.status).toBe(0);
      expect(result.text).toBe("");
    });
  });

  test.each(goRuleIds())("violation of %s fails mimeograph scan", (id) => {
    const violation = violations[id];
    if (violation === undefined) {
      throw new Error(`missing violation fixture for ${id}`);
    }
    withTemplate({ files: { [violation.path]: violation.content } }, (dir) => {
      const result = runScan(dir);
      expect(result.status).not.toBe(0);
      expect(result.text).toContain(id);
    });
  });

  test("violation of go-symlink-in-src fails mimeograph scan", () => {
    withTemplate(
      { symlinks: { "internal/shared/link.go": "text/text.go" } },
      (dir) => {
        const result = runScan(dir);
        expect(result.status).not.toBe(0);
        expect(result.text).toContain("go-symlink-in-src");
      },
    );
  });

  test("suppression comments fail mimeograph scan", () => {
    for (const comment of [
      "//nolint",
      "//lint:ignore SA1000",
      "// ast-grep-ignore",
    ]) {
      withTemplate(
        {
          files: {
            "internal/shared/text/probe.go": `package text\n\n${comment}\nvar probe = 1\n`,
          },
        },
        (dir) => {
          const result = runScan(dir);
          expect(result.status).toBe(1);
          expect(result.text).toContain("suppression is prohibited");
          expect(result.text).toContain("internal/shared/text/probe.go");
        },
      );
    }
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

  test("template does not ship Node, pnpm or ast-grep files", () => {
    for (const path of [
      "package.json",
      "pnpm-workspace.yaml",
      "sgconfig.yml",
    ]) {
      expect(existsSync(join(root, "templates/go", path))).toBe(false);
    }
    const gitignore = readFileSync(
      join(root, "templates/go/.gitignore"),
      "utf8",
    );
    expect(gitignore).not.toContain("node_modules");
  });

  test("template README.md and AGENTS.md document the native gate", () => {
    const gate =
      'test -z "$(gofmt -l .)" && go vet ./... && go tool golangci-lint run && mimeograph scan && go test -race ./...';
    for (const path of ["templates/go/README.md", "templates/go/AGENTS.md"]) {
      const doc = readFileSync(join(root, path), "utf8");
      expect(doc).not.toMatch(/\bpnpm\b/);
      expect(doc).toContain(gate);
      expect(doc).toContain("mimeograph scan");
      expect(doc).toContain("mimeograph init");
      expect(doc).toContain("mimeograph update");
    }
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
    const entries = extractDisableEntries(config);
    expect(entries).toContain("exhaustruct_v5");
    expect(entries).not.toContain("exhaustruct");
    expect(entries.length).toBeLessThanOrEqual(6);
  });

  test("golangci disable parser unquotes scalars and strips inline comments", () => {
    const doubleQuoted =
      '  disable:\n    - "exhaustruct"\n    - "exhaustruct" # note\n    - "exhaustruct#v5" # note\n  settings:\n';
    expect(extractDisableEntries(doubleQuoted)).toEqual([
      "exhaustruct",
      "exhaustruct",
      "exhaustruct#v5",
    ]);
    const singleQuoted = "  disable:\n    - 'exhaustruct'\n  settings:\n";
    expect(extractDisableEntries(singleQuoted)).toEqual(["exhaustruct"]);
    expect(readTemplateDisableEntries()).not.toContain("exhaustruct");
  });

  test("golangci disable parser accepts sequence aligned with the key", () => {
    const config = "  disable:\n  - exhaustruct\n  settings:\n";
    expect(extractDisableEntries(config)).toEqual(["exhaustruct"]);
    expect(readTemplateDisableEntries()).not.toContain("exhaustruct");
  });

  test("golangci disable parser skips blank and comment lines", () => {
    const config =
      '  disable:\n    - depguard\n\n    # comment\n    - "exhaustruct_v5" # note\n  settings:\n';
    expect(extractDisableEntries(config)).toEqual([
      "depguard",
      "exhaustruct_v5",
    ]);
    expect(readTemplateDisableEntries()).not.toContain("exhaustruct");
  });

  test("golangci disable parser accepts inline sequences", () => {
    const config = '  disable: ["exhaustruct_v5", "exhaustruct"]\n';
    expect(extractDisableEntries(config)).toEqual([
      "exhaustruct_v5",
      "exhaustruct",
    ]);
    expect(readTemplateDisableEntries()).not.toContain("exhaustruct");
  });

  test("golangci disable parser decodes U escapes and rejects invalid ones", () => {
    const escaped = '  disable: ["exhaustruct_v5", "\\U00000065xhaustruct"]\n';
    const entries = extractDisableEntries(escaped);
    expect(entries).toEqual(["exhaustruct_v5", "exhaustruct"]);
    expect(
      entries.includes("exhaustruct_v5") && !entries.includes("exhaustruct"),
    ).toBe(false);
    expect(readTemplateDisableEntries()).not.toContain("exhaustruct");
    expect(
      extractDisableEntries(
        '  disable: ["\\x65xhaustruct", "\\u0065xhaustruct"]\n',
      ),
    ).toEqual(["exhaustruct", "exhaustruct"]);
    expect(
      extractDisableEntries(
        '  disable:\n    - "\\U00110000"\n    - "\\U0000006g"\n    - "\\U0000006"\n  settings:\n',
      ),
    ).toEqual(["\\U00110000", "\\U0000006g", "\\U0000006"]);
  });
});
