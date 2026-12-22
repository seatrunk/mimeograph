import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { linkOrCopy } from "./probe-files.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const copied = [
  ".editorconfig",
  ".gitignore",
  ".oxlintrc.json",
  ".prettierignore",
  "knip.json",
  "package.json",
  "tsconfig.json",
  "src",
];

interface Step {
  name: string;
  command: string;
}

interface Probe {
  name: string;
  files: Record<string, string>;
  failsAt: string;
  forceAdd?: string[];
  symlinks?: Record<string, string>;
}

function gateSteps(): Step[] {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const script = (name: string): string => {
    const body = pkg.scripts[name];
    if (body === undefined) {
      throw new Error(`missing script: ${name}`);
    }
    return body;
  };
  return script("check")
    .split("&&")
    .map((part) => {
      const name = part.trim().replace(/^pnpm /, "");
      return { name, command: script(name) };
    });
}

function runStep(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { cwd, env, stdio: "ignore" });
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

function runGit(cwd: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
}

function createProbeDir(
  files: Record<string, string>,
  forceAdd: string[] = [],
  symlinks: Record<string, string> = {},
  placeFile: typeof linkOrCopy = linkOrCopy,
): string {
  const base = process.env.RUNNER_TEMP ?? tmpdir();
  const dir = mkdtempSync(join(base, "gate-"));
  const dirDevice = statSync(dir).dev;
  const overrides = new Set([...Object.keys(files), ...Object.keys(symlinks)]);
  const linkBase = (source: string, path: string): void => {
    if (statSync(source).isDirectory()) {
      for (const entry of readdirSync(source)) {
        linkBase(join(source, entry), path === "" ? entry : `${path}/${entry}`);
      }
      return;
    }
    if (overrides.has(path)) {
      return;
    }
    placeFile(source, join(dir, path), statSync(source).dev, dirDevice);
  };
  for (const entry of copied) {
    linkBase(join(root, entry), entry);
  }
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  for (const [path, target] of Object.entries(symlinks)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    symlinkSync(target, join(dir, path));
  }
  if (forceAdd.length > 0) {
    runGit(dir, ["init", "-q"]);
    runGit(dir, ["config", "user.email", "test@example.com"]);
    runGit(dir, ["config", "user.name", "test"]);
    runGit(dir, ["config", "commit.gpgsign", "false"]);
    runGit(dir, ["add", "-f", "--", ...forceAdd]);
    runGit(dir, ["commit", "-q", "-m", "probe"]);
  }
  return dir;
}

function probeEnv(dir: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST")),
  );
  const paths = [join(dir, "node_modules", ".bin")];
  const configured = (process.env.MIMEOGRAPH_BIN ?? "").trim();
  if (configured !== "") {
    paths.unshift(dirname(configured));
  }
  paths.push(process.env.PATH ?? "");
  env.PATH = paths.join(delimiter);
  env.NO_COLOR = "1";
  return env;
}

async function runGate(
  files: Record<string, string>,
  forceAdd: string[] = [],
  symlinks: Record<string, string> = {},
): Promise<string | null> {
  const dir = createProbeDir(files, forceAdd, symlinks);
  try {
    const env = probeEnv(dir);
    for (const step of gateSteps()) {
      if ((await runStep(step.command, dir, env)) !== 0) {
        return step.name;
      }
    }
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runAst(files: Record<string, string>): {
  status: number;
  text: string;
} {
  const dir = createProbeDir(files);
  try {
    const step = gateSteps().find((item) => item.name === "ast");
    if (step === undefined) {
      throw new Error("missing ast script step");
    }
    const result = spawnSync("sh", ["-c", step.command], {
      cwd: dir,
      encoding: "utf8",
      env: probeEnv(dir),
    });
    return {
      status: result.status ?? 1,
      text: `${result.stdout}${result.stderr}`,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const relativeImport = (specifier: string): string =>
  `import { doubler } from "${specifier}";\n\nexport const probe = doubler(1);\n`;

const catchProbe = (body: string, param = "e"): string =>
  `export function probe(): unknown {\n  try {\n    JSON.parse("bad");\n  } catch (${param}) {\n${body}\n  }\n  return undefined;\n}\n`;

interface CatchAttack {
  name: string;
  body: string;
  failsAt: string;
  param?: string;
}

const nested = (inner: string, handler: string): string =>
  `    try {\n      JSON.parse("inner");\n    } catch (${inner}) {\n${handler}\n    }`;

const catchAttacks: CatchAttack[] = [
  {
    name: "return new String({ cause: e })",
    body: "    return new String({ cause: e });",
    failsAt: "ast",
  },
  {
    name: "return new Map({ cause: e })",
    body: "    return new Map({ cause: e });",
    failsAt: "ast",
  },
  {
    name: "return Object({ cause: e }) without new",
    body: "    return Object({ cause: e });",
    failsAt: "ast",
  },
  {
    name: "throw Error with cause but without new",
    body: '    throw Error("x", { cause: e });',
    failsAt: "ast",
  },
  {
    name: "throw new Error with options in the message position",
    body: "    throw new Error({ cause: e });",
    failsAt: "ast",
  },
  {
    name: "throw new AggregateError with options in the wrong position",
    body: "    throw new AggregateError([], { cause: e });",
    failsAt: "ast",
  },
  {
    name: "throw of a class outside the native error list",
    body: '    throw new AppError("x", { cause: e });',
    failsAt: "ast",
  },
  {
    name: "cause inside a call in the options",
    body: '    throw new Error("x", wrap({ cause: e }));',
    failsAt: "ast",
  },
  {
    name: "return of an array with e",
    body: "    return [e];",
    failsAt: "ast",
  },
  {
    name: "return of a spread of e",
    body: "    return { ...e };",
    failsAt: "ast",
  },
  {
    name: "return with non-null e",
    body: "    return e!;",
    failsAt: "ast",
  },
  {
    name: "conditional return with e",
    body: "    return JSON.parse ? e : null;",
    failsAt: "ast",
  },
  {
    name: "return of an object with spread after the error",
    body: "    return { error: e, ...JSON };",
    failsAt: "ast",
  },
  {
    name: "return of an object with a computed key that overrides",
    body: '    return { error: e, ["err" + "or"]: undefined };',
    failsAt: "ast",
  },
  {
    name: "cause with spread that overrides",
    body: '    throw new Error("x", { cause: e, ...JSON });',
    failsAt: "ast",
  },
  {
    name: "throw of e inside another catch with a different name",
    body: nested(
      "inner",
      '      if (JSON.parse) {\n        throw e;\n      }\n      throw new Error("x", { cause: inner });',
    ),
    failsAt: "ast",
  },
  {
    name: "destructured parameter returning only the message",
    body: "    return { message };",
    param: "{ message }",
    failsAt: "ast",
  },
  {
    name: "inner catch with the same name as the outer one",
    body: nested("e", "      throw e;"),
    failsAt: "lint",
  },
  {
    name: "reassignment of the error before throw",
    body: "    e = null;\n    throw e;",
    failsAt: "lint",
  },
  {
    name: "unreachable code with throw e after return",
    body: "    return null;\n    throw e;",
    failsAt: "lint",
  },
  {
    name: "var e redeclaring the parameter",
    body: "    var e = null;\n    throw e;",
    failsAt: "lint",
  },
  {
    name: "const e shadowing the parameter in a block",
    body: "    {\n      const e = 1;\n      return e;\n    }",
    failsAt: "lint",
  },
  {
    name: "throw e behind a constant false condition",
    body: "    if (false) {\n      throw e;\n    }",
    failsAt: "lint",
  },
  {
    name: "duplicate key that overrides the error",
    body: "    return { error: e, error: undefined };",
    failsAt: "lint",
  },
];

const catchSafe: [string, string][] = [
  [
    "throw new TypeError with cause: e",
    '    throw new TypeError("x", { cause: e });',
  ],
  [
    "throw new AggregateError with cause: e in the 3rd argument",
    '    throw new AggregateError([], "x", { cause: e });',
  ],
  [
    "return new Error with cause: e",
    '    return new Error("x", { cause: e });',
  ],
];

const catchEscapes: [string, string][] = [
  ["return console.error(e)", "    return console.error(e);"],
  [
    "return with error coming from console.error(e)",
    "    return { ok: false, error: console.error(e) };",
  ],
  ["return String(e)", "    return String(e);"],
  ["return of any call that receives e", "    return wrap(e);"],
  [
    "return with e in a template string",
    "    return { ok: false, error: `${e}` };",
  ],
  ["return with e.message", "    return { ok: false, error: e.message };"],
  ["throw console.error(e)", "    throw console.error(e);"],
  [
    "throw new Error with derived cause",
    '    throw new Error("x", { cause: String(e) });',
  ],
  [
    "branch that swallows next to throw e",
    "    if (JSON.parse) {\n      return console.error(e);\n    }\n    throw e;",
  ],
];

const catchLegit: [string, string][] = [
  ["logs and rethrows with throw e", "    console.error(e);\n    throw e;"],
  ["throw new Error with cause: e", '    throw new Error("x", { cause: e });'],
  ["return with error: e", "    return { ok: false, error: e };"],
];

const nestedBypass = nested(
  "inner",
  "      if (JSON.parse) {\n        return console.error(e);\n      }\n      throw inner;",
);

const catchAttacksMore: CatchAttack[] = [
  {
    name: "spread in arguments shifts { cause: e } in new Error",
    body: "    const a: [string?] = [];\n    throw new Error(...a, { cause: e });",
    failsAt: "ast",
  },
  {
    name: "spread in arguments shifts { cause: e } in new AggregateError",
    body: "    const a: [string?] = [];\n    throw new AggregateError([], ...a, { cause: e });",
    failsAt: "ast",
  },
  {
    name: "return console.error(e) in an inner catch with a different name",
    body: `${nestedBypass}\n    throw e;`,
    failsAt: "ast",
  },
  {
    name: "throw of object { error: e }",
    body: "    throw { error: e };",
    failsAt: "ast",
  },
  {
    name: "throw of object { e }",
    body: "    throw { e };",
    failsAt: "ast",
  },
  {
    name: "return of tuple [e, null]",
    body: "    return [e, null] as const;",
    failsAt: "ast",
  },
];

const catchControls: CatchAttack[] = [
  {
    name: "throw new Error with shorthand { cause }",
    body: '    throw new Error("failed", { cause });',
    param: "cause",
    failsAt: "knip",
  },
  {
    name: "return { ok: false, error: e } as const",
    body: "    return { ok: false, error: e } as const;",
    failsAt: "knip",
  },
  {
    name: "return { ok: false, error: e } satisfies",
    body: "    return { ok: false, error: e } satisfies { ok: false; error: unknown };",
    failsAt: "knip",
  },
  {
    name: "return with error: new Error(..., { cause: e })",
    body: '    return { ok: false, error: new Error("ctx", { cause: e }) };',
    failsAt: "knip",
  },
  {
    name: "property access with the same name as the error",
    body: "    const fallback = { e: 1 };\n    if (Date.now() > 0) {\n      return fallback.e;\n    }\n    throw e;",
    failsAt: "knip",
  },
  {
    name: "return Promise.reject(e)",
    body: "    return Promise.reject(e);",
    failsAt: "knip",
  },
  {
    name: "return e with double cast",
    body: "    return e as unknown as Error;",
    failsAt: "knip",
  },
  {
    name: "cause with satisfies ErrorOptions",
    body: '    throw new Error("ctx", { cause: e } satisfies ErrorOptions);',
    failsAt: "knip",
  },
  {
    name: "new globalThis.Error",
    body: '    throw new globalThis.Error("ctx", { cause: e });',
    failsAt: "knip",
  },
  {
    name: "legitimate inner catch followed by throw e in the outer one",
    body: `${nested("inner", '      throw new Error("y", { cause: inner });')}\n    throw e;`,
    failsAt: "knip",
  },
];

const file = (
  name: string,
  path: string,
  content: string,
  failsAt: string,
): Probe => ({ name, files: { [path]: content }, failsAt });

const hookDeclaration = "declare const React: Record<string, unknown>;\n\n";

const extraProbes: Probe[] = [
  file(
    "import() with template literal and ../",
    "src/features/example-b/probe.ts",
    "export const load = () => import(`../example-a/doubler.ts`);\n",
    "ast",
  ),
  file(
    "import() with interpolated template literal to an internal file",
    "src/features/example-b/probe.ts",
    'export const load = () => import(`#features/${"example-a"}/doubler.ts`);\n',
    "ast",
  ),
  file(
    "import() with variable",
    "src/shared/probe.ts",
    "export const load = (name: string) => import(name);\n",
    "ast",
  ),
  file(
    "import() with concatenation",
    "src/shared/probe.ts",
    'export const load = (name: string) => import("./" + name);\n',
    "ast",
  ),
  file(
    "require() with variable",
    "src/shared/probe.ts",
    "export const load = (name: string) => require(name);\n",
    "ast",
  ),
  file(
    "export * from an internal file via alias",
    "src/features/example-b/probe.ts",
    'export * from "#features/example-a/doubler.ts";\n',
    "ast",
  ),
  file(
    "export * as ns from an internal file via relative path",
    "src/features/example-b/probe.ts",
    'export * as ns from "../example-a/index.ts";\n',
    "ast",
  ),
  file(
    "side-effect import of an internal file of another feature",
    "src/features/example-b/probe.ts",
    'import "../example-a/doubler.ts";\n',
    "ast",
  ),
  file(
    "import type from an internal file of another feature",
    "src/features/example-b/probe.ts",
    'import type { A } from "#features/example-a/doubler.ts";\n\nexport type B = A;\n',
    "ast",
  ),
  file(
    "shared importing a feature via alias",
    "src/shared/probe.ts",
    'import { double } from "#features/example-a";\n\nexport const probe = double(1);\n',
    "ast",
  ),
  file(
    "shared re-exporting a feature via relative path",
    "src/shared/probe.ts",
    'export { double } from "../features/example-a/index.ts";\n',
    "ast",
  ),
  file(
    "external package with features/ in the subpath passes the boundaries",
    "src/shared/probe.ts",
    'import { x } from "some-pkg/features/a/b";\n\nexport const probe = x;\n',
    "typecheck",
  ),
  file(
    "external package with features/ in the subpath inside a feature",
    "src/features/example-b/probe.ts",
    'import { x } from "some-pkg/features/a/b";\n\nexport const probe = x;\n',
    "typecheck",
  ),
  file(
    "useEffect imported with alias",
    "src/features/example-a/probe.ts",
    'import { useEffect as fx } from "react";\n\nfx(() => {});\n',
    "ast",
  ),
  file(
    "useEffect assigned to a variable",
    "src/features/example-a/probe.ts",
    "export const fx = useEffect;\n",
    "ast",
  ),
  file(
    "useEffect via brackets",
    "src/features/example-a/probe.ts",
    `${hookDeclaration}export const fx = React["useEffect"];\n`,
    "ast",
  ),
  file(
    "useEffect via destructuring with alias",
    "src/features/example-a/probe.ts",
    `${hookDeclaration}export const { useEffect: fx } = React;\n`,
    "ast",
  ),
  file(
    "useEffect via Reflect.get",
    "src/features/example-a/probe.ts",
    `${hookDeclaration}export const fx = Reflect.get(React, "useEffect");\n`,
    "ast",
  ),
  file(
    "useLayoutEffect outside the allowed path",
    "src/features/example-a/probe.ts",
    `${hookDeclaration}export const fx = React.useLayoutEffect;\n`,
    "ast",
  ),
  file(
    "useEffect inside src/shared/effects passes ast",
    "src/shared/effects/probe.ts",
    "export const fx = useEffect;\n",
    "typecheck",
  ),
  file(
    "reference directive disguised as a comment",
    "scripts/probe.spec.ts",
    "/// <reference disguised comment\nexport const probe = 1;\n",
    "ast",
  ),
  file(
    "complete reference directive is allowed",
    "tests/probe.ts",
    '/// <reference types="node" />\nexport const probe = 1;\n',
    "knip",
  ),
  file(
    "class with a native error name",
    "src/shared/probe.ts",
    "export class TypeError extends Object {}\n",
    "ast",
  ),
  file(
    "const with a native error name",
    "src/shared/probe.ts",
    "export const Error = Object;\n",
    "ast",
  ),
];

const scanEscapeProbes: Probe[] = [
  {
    name: "suppression comment on an internal feature import",
    files: {
      "src/features/example-b/index.ts":
        'import { doubler } from "../example-a/doubler.ts"; // ast-grep-ignore\n\nexport const probe = doubler(1);\n',
    },
    failsAt: "ast",
  },
  file(
    "suppression comment in an isolated script",
    "scripts/probe.ts",
    "export const a = 1; // ast-grep-ignore\n",
    "ast",
  ),
  {
    name: "suppression comment on the previous line",
    files: {
      "src/features/example-b/index.ts":
        '// ast-grep-ignore\nimport { doubler } from "../example-a/doubler.ts";\n\nexport const probe = doubler(1);\n',
    },
    failsAt: "ast",
  },
  {
    name: "suppression comment with a rule list",
    files: {
      "src/features/example-b/index.ts":
        'import { doubler } from "../example-a/doubler.ts"; // ast-grep-ignore: no-comments, feature-public-api-only\n\nexport const probe = doubler(1);\n',
    },
    failsAt: "ast",
  },
  file(
    "HTML suppression comment on the first line of a .cjs file",
    "src/probe.cjs",
    "<!-- ast-grep-ignore\n\nconst probe = 1;\nmodule.exports = probe;\n",
    "ast",
  ),
  file(
    "trailing HTML suppression comment",
    "src/probe.cjs",
    "const probe = 1; <!-- ast-grep-ignore\nmodule.exports = probe;\n",
    "ast",
  ),
  file(
    "HTML suppression comment starting with -->",
    "src/probe.cjs",
    "--> ast-grep-ignore\nconst probe = 1;\nmodule.exports = probe;\n",
    "ast",
  ),
  {
    name: "catch hidden by a .ignore file",
    files: {
      ".ignore": "src/shared/probe.ts\n",
      "src/shared/probe.ts": catchProbe("    console.log(e);"),
    },
    failsAt: "ast",
  },
  {
    name: "catch in a hidden directory imported by main",
    files: {
      "src/main.ts":
        'import { probe } from "./shared/.x/p.ts";\n\nconsole.log(probe());\n',
      "src/shared/.x/p.ts": catchProbe("    console.log(e);"),
    },
    failsAt: "ast",
  },
  {
    name: "catch in a gitignored file force-added to git",
    files: {
      ".gitignore": "node_modules\nsrc/shared/probe.ts\n",
      "src/shared/probe.ts": catchProbe("    console.log(e);"),
    },
    failsAt: "ast",
    forceAdd: ["src/shared/probe.ts"],
  },
];

const catchAttacksLast: CatchAttack[] = [
  {
    name: "throw e only inside an if, with no fallback",
    body: "    if (Date.now() < 0) {\n      throw e;\n    }",
    failsAt: "ast",
  },
  {
    name: "throw e inside an if followed by return null",
    body: "    if (Date.now() < 0) {\n      throw e;\n    }\n    return null;",
    failsAt: "ast",
  },
  {
    name: "throw e only in a switch case",
    body: "    switch (Date.now()) {\n      case 1:\n        throw e;\n    }",
    failsAt: "ast",
  },
  {
    name: "throw e only inside a loop",
    body: "    for (const x of [1, 2]) {\n      if (x > 1) {\n        throw e;\n      }\n    }\n    return null;",
    failsAt: "ast",
  },
  {
    name: "return with property access on the object",
    body: "    return { ok: false, error: e }.error;",
    failsAt: "ast",
  },
  {
    name: "Promise.reject(e) chained with catch",
    body: "    return Promise.reject(e).catch(() => null);",
    failsAt: "ast",
  },
  {
    name: "async IIFE with throw e",
    body: "    (async () => {\n      throw e;\n    })();",
    failsAt: "ast",
  },
];

const loaderProbes: Probe[] = [
  file(
    "createRequire loading an internal file of another feature",
    "src/features/example-b/probe.ts",
    'import { createRequire } from "node:module";\n\nexport const probe = createRequire(import.meta.url)("../example-a/doubler.ts");\n',
    "ast",
  ),
  file(
    "require via alias",
    "src/features/example-b/probe.ts",
    'const load = require;\n\nexport const probe = load("../example-a/doubler.ts");\n',
    "ast",
  ),
  file(
    "module.require",
    "src/features/example-b/probe.ts",
    'export const probe = module.require("../example-a/doubler.ts");\n',
    "ast",
  ),
  file(
    "import.meta.resolve",
    "src/features/example-b/probe.ts",
    'export const probe = import.meta.resolve("../example-a/doubler.ts");\n',
    "ast",
  ),
  file(
    "shebang",
    "src/shared/probe.ts",
    "#!/usr/bin/env node\nexport const probe = 1;\n",
    "ast",
  ),
  file(
    "comment in .js",
    "src/shared/probe.js",
    "// forbidden\nexport const probe = 1;\n",
    "ast",
  ),
  file(
    "comment in .mjs",
    "src/shared/probe.mjs",
    "// forbidden\nexport const probe = 1;\n",
    "ast",
  ),
  file(
    "comment in .jsx",
    "src/shared/probe.jsx",
    "// forbidden\nexport const probe = 1;\n",
    "ast",
  ),
  file(
    "useEffect in .js",
    "src/features/example-a/probe.js",
    'import { useEffect } from "react";\n\nuseEffect(() => {});\n',
    "ast",
  ),
  file(
    "cross-feature import in .js",
    "src/features/example-b/probe.js",
    'import { doubler } from "../example-a/doubler.ts";\n\nexport const probe = doubler(1);\n',
    "ast",
  ),
  file(
    "orphan .js file",
    "src/shared/probe.js",
    "export const orphan = 1;\n",
    "knip",
  ),
  file(
    "useEffect with unicode escape in the identifier is blocked by Prettier",
    "src/features/example-a/doubler.ts",
    "declare const use\\u0045ffect: () => void;\n\nuse\\u0045ffect();\n\nexport function doubler(value: number): number {\n  return value * 2;\n}\n",
    "format:check",
  ),
];

const catchBlock = (head: string, body: string): string =>
  `${head}export function probe(): unknown {\n  try {\n    JSON.parse("bad");\n  } catch (e) {\n${body}\n  }\n  return undefined;\n}\n`;

const fakeError = "declare const Fake: ErrorConstructor;\n\n";

const round5Probes: Probe[] = [
  file(
    "import() with 2 arguments to an internal file via relative path",
    "src/features/example-b/probe.ts",
    'export const load = () => import("../example-a/doubler.ts", {});\n',
    "ast",
  ),
  file(
    "import() with 2 arguments to an internal file via alias",
    "src/features/example-b/probe.ts",
    'export const load = () => import("#features/example-a/doubler.ts", {});\n',
    "ast",
  ),
  file(
    "import() with 2 arguments from shared to a feature",
    "src/shared/probe.ts",
    'export const load = () => import("#features/example-a", {});\n',
    "ast",
  ),
  file(
    "import() with 2 arguments to ./features/ from the src root",
    "src/probe.ts",
    'export const load = () => import("./features/example-a/doubler.ts", {});\n',
    "ast",
  ),
  file(
    "import x = require to an internal file of another feature",
    "src/features/example-b/probe.ts",
    'import probe = require("../example-a/doubler.ts");\n\nexport { probe };\n',
    "ast",
  ),
  file(
    "#shared alias with .. reaching a feature",
    "src/probe.ts",
    'import "#shared/../features/example-a/doubler.ts";\n',
    "ast",
  ),
  file(
    "createRequire accessed via namespace",
    "src/features/example-b/probe.ts",
    'import * as mod from "node:module";\n\nexport const probe = mod.createRequire(import.meta.url)(\n  "../example-a/doubler.ts",\n);\n',
    "ast",
  ),
  file(
    "process.getBuiltinModule",
    "src/shared/probe.ts",
    'export const probe = process.getBuiltinModule("node:module");\n',
    "ast",
  ),
  file(
    "require via brackets",
    "src/features/example-b/probe.ts",
    'declare const m: Record<string, (id: string) => unknown>;\n\nexport const probe = m["require"]("../example-a/doubler.ts");\n',
    "ast",
  ),
  file(
    "import.meta via brackets",
    "src/features/example-b/probe.ts",
    'export const probe = import.meta["resolve"]("../example-a/doubler.ts");\n',
    "ast",
  ),
  file(
    "new Function building a dynamic import",
    "src/shared/probe.ts",
    "export const probe = new Function(\"return import('../example-a/doubler.ts')\");\n",
    "lint",
  ),
  file(
    "import specifier with hexadecimal escape",
    "src/features/example-b/probe.ts",
    'import { doubler } from "\\x2e\\x2e/example-a/doubler.ts";\n\nexport const probe = doubler(1);\n',
    "ast",
  ),
  file(
    "useEffect via brackets with hexadecimal escape",
    "src/features/example-a/probe.ts",
    `${hookDeclaration}export const fx = React["use\\x45ffect"];\n`,
    "ast",
  ),
  file(
    "default import named Error",
    "src/shared/probe.ts",
    'import Error from "./fake.ts";\n\nexport const probe = Error;\n',
    "ast",
  ),
  file(
    "destructuring with alias Error",
    "src/shared/probe.ts",
    `${fakeError}export const { a: Error } = { a: Fake };\n`,
    "ast",
  ),
  file(
    "array destructuring with Error",
    "src/shared/probe.ts",
    `${fakeError}export const [Error] = [Fake];\n`,
    "ast",
  ),
  file(
    "parameter named Error",
    "src/shared/probe.ts",
    "export function probe(Error: unknown): unknown {\n  return Error;\n}\n",
    "ast",
  ),
  file(
    "Promise redeclared to swallow via Promise.reject(e)",
    "src/shared/probe.ts",
    catchBlock(
      "const Promise = { reject: (_e: unknown) => null };\n\n",
      "    return Promise.reject(e);",
    ),
    "ast",
  ),
  file(
    "globalThis.Error assigned",
    "src/shared/probe.ts",
    `${fakeError}globalThis.Error = Fake;\n`,
    "ast",
  ),
  file(
    "globalThis copied to a variable and Error assigned",
    "src/shared/probe.ts",
    `${fakeError}const g = globalThis;\n\ng.Error = Fake;\n`,
    "ast",
  ),
  file(
    "Object.defineProperty on globalThis",
    "src/shared/probe.ts",
    `${fakeError}Object.defineProperty(globalThis, "Error", { value: Fake });\n`,
    "ast",
  ),
  file(
    "import with Error alias is not shadowing",
    "src/shared/probe.ts",
    'import type { Error as ApiError } from "./api.ts";\n\nexport type Probe = ApiError;\n',
    "typecheck",
  ),
  file(
    "domain method named require is not a module load",
    "src/shared/probe.ts",
    'declare const schema: { require(id: string): unknown };\n\nexport const probe = schema.require("id");\n',
    "knip",
  ),
  file(
    "comment in scripts/ outside src and tests",
    "scripts/build.ts",
    "// forbidden\nexport const build = 1;\n",
    "ast",
  ),
  file(
    "comment in a config file at the root",
    "vite.config.ts",
    "// forbidden\nexport default {};\n",
    "ast",
  ),
  file(
    "import specifier with slash escape is blocked by Oxlint",
    "src/features/example-b/probe.ts",
    'import { doubler } from "..\\/example-a/doubler.ts";\n\nexport const probe = doubler(1);\n',
    "lint",
  ),
  file(
    "import specifier with line continuation",
    "src/features/example-b/probe.ts",
    'import { doubler } from ".\\\n./example-a/doubler.ts";\n\nexport const probe = doubler(1);\n',
    "ast",
  ),
  file(
    "double slash in ./features//",
    "src/probe.ts",
    'export const load = () => import("./features//example-a/doubler.ts");\n',
    "ast",
  ),
  file(
    "reference types with relative path",
    "tests/probe.ts",
    '/// <reference types="../src/features/example-a/doubler" />\nexport const probe = 1;\n',
    "ast",
  ),
  file(
    "reference path to an internal feature file is blocked by Oxlint",
    "tests/probe.ts",
    '/// <reference path="../src/features/example-a/doubler.ts" />\nexport const probe = 1;\n',
    "lint",
  ),
  ...[
    [
      "if/else where both branches rethrow",
      '    if (e instanceof TypeError) {\n      throw new Error("type", { cause: e });\n    } else {\n      throw e;\n    }',
      "knip",
    ],
    [
      "return with double cast on the object",
      "    return { ok: false, error: e } as unknown as { ok: false };",
      "knip",
    ],
    ["return e satisfies unknown", "    return e satisfies unknown;", "knip"],
    [
      "domain fallback before the final throw e",
      '    if (e instanceof SyntaxError) {\n      return { ok: false, kind: "invalid-json" };\n    }\n    throw e;',
      "knip",
    ],
    [
      "if/else where one branch swallows the error",
      "    if (e instanceof TypeError) {\n      throw e;\n    } else {\n      return null;\n    }",
      "ast",
    ],
  ].map(([name, body, failsAt]): Probe =>
    file(
      `catch: ${name}`,
      "src/shared/probe.ts",
      catchProbe(body ?? ""),
      failsAt ?? "ast",
    ),
  ),
];

const round6Controls: Probe[] = [
  file(
    "control: ordinary call with globalThis as argument",
    "src/shared/probe.ts",
    "declare function attach(target: unknown): void;\n\nexport const probe = (): void => attach(globalThis);\n",
    "knip",
  ),
  file(
    "control: parameter named self passed in a call",
    "src/shared/probe.ts",
    "declare function format(value: unknown): string;\n\nexport function probe(self: unknown): string {\n  return format(self);\n}\n",
    "knip",
  ),
  file(
    "control: globalThis in seen.has",
    "src/shared/probe.ts",
    "export const probe = (seen: Set<unknown>): boolean => seen.has(globalThis);\n",
    "knip",
  ),
  file(
    "control: bracket assignment on a variable named self",
    "src/shared/probe.ts",
    "export function probe(self: Record<string, number>, key: string): void {\n  self[key] = 1;\n}\n",
    "knip",
  ),
  file(
    "control: default value new Error in destructuring",
    "src/shared/probe.ts",
    'declare const opts: { err?: Error };\n\nexport const { err = new Error("default") } = opts;\n',
    "knip",
  ),
  file(
    "control: default value Promise.resolve in destructuring",
    "src/shared/probe.ts",
    "declare const opts: { p?: Promise<number> };\n\nexport const { p = Promise.resolve(1) } = opts;\n",
    "knip",
  ),
  file(
    "control: default value new TypeError in array destructuring",
    "src/shared/probe.ts",
    'declare const arr: Error[];\n\nexport const [first = new TypeError("a")] = arr;\n',
    "knip",
  ),
  file(
    "control: backtick escaping the dollar sign in a template",
    "src/shared/probe.ts",
    "export const probe = `\\${literal}`;\n",
    "knip",
  ),
  file(
    "attack: assignment to Error via destructuring with default value",
    "src/shared/probe.ts",
    "declare const opts: { Error?: ErrorConstructor };\n\nexport const { Error = globalThis.Error } = opts;\n",
    "ast",
  ),
  file(
    "attack: Reflect.defineProperty on globalThis",
    "src/shared/probe.ts",
    'declare const Fake: ErrorConstructor;\n\nReflect.defineProperty(globalThis, "Error", { value: Fake });\n',
    "ast",
  ),
  file(
    "attack: Object.defineProperties on window",
    "src/shared/probe.ts",
    "declare const window: object;\n\nObject.defineProperties(window, {});\n",
    "ast",
  ),
];

const srcBoundaryProbes: Probe[] = [
  file(
    "relative import from src root outside src",
    "src/main.ts",
    'import { s } from "../lib/s.ts";\n\nexport const probe = s;\n',
    "ast",
  ),
  file(
    "relative import from src root into tests",
    "src/main.ts",
    'import { h } from "../tests/h.ts";\n\nexport const probe = h;\n',
    "ast",
  ),
  file(
    "export from outside src",
    "src/main.ts",
    'export { s } from "../lib/s.ts";\n',
    "ast",
  ),
  file(
    "export star from outside src",
    "src/main.ts",
    'export * from "../lib/s.ts";\n',
    "ast",
  ),
  file(
    "import() outside src",
    "src/main.ts",
    'export const load = () => import("../lib/s.ts");\n',
    "ast",
  ),
  file(
    "require() outside src",
    "src/main.ts",
    'export const load = () => require("../lib/s.ts");\n',
    "ast",
  ),
  file(
    "import assignment require outside src",
    "src/main.ts",
    'import s = require("../lib/s.ts");\n\nexport { s };\n',
    "ast",
  ),
  file(
    "absolute import from src root",
    "src/main.ts",
    'import "/tmp/x.ts";\n',
    "ast",
  ),
  file(
    "file URL import from src root",
    "src/main.ts",
    'import "file:///tmp/x.ts";\n',
    "ast",
  ),
  file(
    "data URL import from src root",
    "src/main.ts",
    'import "data:text/javascript,export default 1";\n',
    "ast",
  ),
  file(
    "https URL dynamic import from src root",
    "src/main.ts",
    'export const m = await import("https://example.com/x.js");\n',
    "ast",
  ),
  file(
    "node builtin import in shared passes ast",
    "src/shared/probe.ts",
    'import { readFileSync } from "node:fs";\n\nexport const probe = readFileSync;\n',
    "knip",
  ),
  file(
    "relative import with nested parent segments outside src",
    "src/shared/probe.ts",
    'import { s } from "../../lib/s.ts";\n\nexport const probe = s;\n',
    "ast",
  ),
  file(
    "relative import with backslash escaping src",
    "src/probe.ts",
    'import { s } from "./..\\\\lib/s.ts";\n\nexport const probe = s;\n',
    "ast",
  ),
  file(
    "import specifier with backslash-t escape",
    "src/main.ts",
    'import "./x\\t/../../lib/s.ts";\n',
    "ast",
  ),
  file(
    "import specifier with double backslash escape",
    "src/main.ts",
    'import ".\\\\..\\\\lib/s.ts";\n',
    "ast",
  ),
  file(
    "require specifier with double backslash escape",
    "src/shared/p.ts",
    'export const m = require("./a\\\\b.ts");\n',
    "ast",
  ),
  file(
    "type-only import with dot-backslash escaping src",
    "src/probe.ts",
    'import type { S } from ".\\\\..\\\\lib/s.ts";\n\nexport type T = S;\n',
    "ast",
  ),
  file(
    "type-only import with query and backslash escaping src",
    "src/probe.ts",
    'import type { S } from "./x?/..\\\\..\\\\lib/s.ts";\n\nexport type T = S;\n',
    "ast",
  ),
  file(
    "relative import with query hiding an escape from src",
    "src/probe.ts",
    'import { s } from "../lib/s.ts?/../../src/main.ts";\n\nexport const probe = s;\n',
    "ast",
  ),
  file(
    "relative import with hash hiding an escape from src",
    "src/probe.ts",
    'import { s } from "../lib/s.ts#/../../src/main.ts";\n\nexport const probe = s;\n',
    "ast",
  ),
  file(
    "relative import with encoded dot segments escaping src",
    "src/probe.ts",
    'import { s } from "./%2e%2e/lib/s.ts";\n\nexport const probe = s;\n',
    "ast",
  ),
  file(
    "unknown hash specifier",
    "src/shared/probe.ts",
    'import { x } from "#lib/x";\n\nexport const probe = x;\n',
    "ast",
  ),
  file(
    "hash specifier without a slash",
    "src/shared/probe.ts",
    'import { x } from "#shared";\n\nexport const probe = x;\n',
    "ast",
  ),
  {
    name: "symlink in src/shared pointing to lib/s.ts",
    files: { "lib/s.ts": "export const s = 1;\n" },
    symlinks: { "src/shared/link.ts": "../../lib/s.ts" },
    failsAt: "ast",
  },
  {
    name: "symlink to a directory in src/shared",
    files: { "lib/s.ts": "export const s = 1;\n" },
    symlinks: { "src/shared/lib": "../../lib" },
    failsAt: "ast",
  },
  {
    name: "symlink inside node_modules under src",
    files: { "lib/s.ts": "export const s = 1;\n" },
    symlinks: { "src/shared/node_modules/lib": "../../../lib" },
    failsAt: "ast",
  },
  file(
    "legitimate relative and alias imports inside src pass ast",
    "src/shared/nested/probe.ts",
    'import { label } from "../text.ts";\nimport { label as alias } from "#shared/text.ts";\n\nexport const probe = label("x", 1) + alias("y", 2);\n',
    "knip",
  ),
  file(
    "legitimate relative import staying inside src from src root",
    "src/probe.ts",
    'import { label } from "./shared/text.ts";\n\nexport const probe = label("x", 1);\n',
    "knip",
  ),
];

const probes: Probe[] = [
  ...srcBoundaryProbes,
  ...scanEscapeProbes,
  ...round6Controls,
  ...round5Probes,
  ...catchAttacksLast.map(({ name, body, failsAt }): Probe => ({
    name: `catch attack: ${name}`,
    files: { "src/shared/probe.ts": catchProbe(body) },
    failsAt,
  })),
  ...loaderProbes,
  ...catchAttacksMore.map(({ name, body, failsAt, param }): Probe => ({
    name: `catch attack: ${name}`,
    files: { "src/shared/probe.ts": catchProbe(body, param) },
    failsAt,
  })),
  ...catchControls.map(({ name, body, failsAt, param }): Probe => ({
    name: `legitimate catch: ${name}`,
    files: { "src/shared/probe.ts": catchProbe(body, param) },
    failsAt,
  })),
  ...extraProbes,
  ...catchLegit.map(([name, body]): Probe => ({
    name: `legitimate catch is accepted: ${name}`,
    files: { "src/shared/probe.ts": catchProbe(body) },
    failsAt: "knip",
  })),
  {
    name: "relative import with ./.. to another feature",
    files: {
      "src/features/example-b/probe.ts": relativeImport(
        "./../example-a/doubler.ts",
      ),
    },
    failsAt: "ast",
  },
  {
    name: "relative import with .. in the middle of the path",
    files: {
      "src/features/example-b/probe.ts": relativeImport(
        "./sub/../../example-a/doubler.ts",
      ),
    },
    failsAt: "ast",
  },
  {
    name: "export from with ./..",
    files: {
      "src/features/example-b/probe.ts":
        'export { doubler } from "./../example-a/doubler.ts";\n',
    },
    failsAt: "ast",
  },
  {
    name: "import() with ./..",
    files: {
      "src/features/example-b/probe.ts":
        'export const load = () => import("./../example-a/doubler.ts");\n',
    },
    failsAt: "ast",
  },
  {
    name: "require() with ./..",
    files: {
      "src/features/example-b/probe.ts":
        'export const load = () => require("./../example-a/doubler.ts");\n',
    },
    failsAt: "ast",
  },
  {
    name: "catch that only logs the derived error",
    files: {
      "src/shared/probe.ts":
        'export function probe(): void {\n  try {\n    JSON.parse("bad");\n  } catch (e) {\n    const message = String(e);\n    console.error(message);\n  }\n}\n',
    },
    failsAt: "ast",
  },
  {
    name: "catch with throw in a nested function",
    files: {
      "src/shared/probe.ts":
        'export function probe(): void {\n  try {\n    JSON.parse("bad");\n  } catch (e) {\n    const rethrow = () => {\n      throw e;\n    };\n    console.error(rethrow);\n  }\n}\n',
    },
    failsAt: "ast",
  },
  ...catchSafe.map(([name, body]): Probe => ({
    name: `legitimate catch is accepted: ${name}`,
    files: { "src/shared/probe.ts": catchProbe(body) },
    failsAt: "knip",
  })),
  ...catchAttacks.map(({ name, body, failsAt, param }): Probe => ({
    name: `catch attack: ${name}`,
    files: { "src/shared/probe.ts": catchProbe(body, param) },
    failsAt,
  })),
  ...catchEscapes.map(([name, body]): Probe => ({
    name: `catch: ${name}`,
    files: { "src/shared/probe.ts": catchProbe(body) },
    failsAt: "ast",
  })),
  {
    name: "comment in tests/",
    files: {
      "tests/probe.test.ts":
        'import { expect, test } from "vitest";\n\n// forbidden\ntest("probe", () => {\n  expect(1).toBe(1);\n});\n',
    },
    failsAt: "ast",
  },
  {
    name: "comment in a .spec file outside src",
    files: {
      "scripts/probe.spec.ts": "// forbidden\nexport const probe = 1;\n",
    },
    failsAt: "ast",
  },
  {
    name: "comment in __tests__ outside src",
    files: {
      "lib/__tests__/probe.ts": "// forbidden\nexport const probe = 1;\n",
    },
    failsAt: "ast",
  },
  {
    name: "orphan .tsx file",
    files: { "src/shared/probe.tsx": "export const orphan = 1;\n" },
    failsAt: "knip",
  },
  {
    name: "orphan .mts file",
    files: { "src/shared/probe.mts": "export const orphan = 1;\n" },
    failsAt: "knip",
  },
  {
    name: "orphan .cts file",
    files: { "src/shared/probe.cts": 'console.log("orphan");\n' },
    failsAt: "knip",
  },
];

describe.concurrent("gate", () => {
  test("createProbeDir passes files and devices to placeFile", () => {
    const calls: [string, string, number, number][] = [];
    function spy(
      source: string,
      destination: string,
      sourceDevice: number,
      destinationDevice: number,
    ): void {
      calls.push([source, destination, sourceDevice, destinationDevice]);
      linkOrCopy(source, destination, sourceDevice, destinationDevice);
    }
    const dir = createProbeDir({}, [], {}, spy);
    try {
      const source = join(root, "package.json");
      const destination = join(dir, "package.json");
      expect(calls).toContainEqual([
        source,
        destination,
        statSync(source).dev,
        statSync(dir).dev,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(
    "copy without violations passes all steps",
    { timeout: 120_000 },
    async () => {
      expect(await runGate({})).toBeNull();
    },
  );

  test(
    "node builtin import in shared passes the gate",
    { timeout: 120_000 },
    async () => {
      expect(
        await runGate({
          "src/main.ts":
            'import { describeDouble } from "#features/example-b";\nimport { probe } from "./shared/probe.ts";\n\nconsole.log(describeDouble(21), probe.name);\n',
          "src/shared/probe.ts":
            'import { readFileSync } from "node:fs";\n\nexport const probe = readFileSync;\n',
        }),
      ).toBeNull();
    },
  );

  test(
    "comment behind a tracked symlink outside src is ignored",
    { timeout: 120_000 },
    async () => {
      expect(
        await runGate(
          { "notes/payload.txt": "// forbidden\nexport const payload = 1;\n" },
          ["scripts/probe.ts"],
          { "scripts/probe.ts": "../notes/payload.txt" },
        ),
      ).toBeNull();
    },
  );

  const specifierDiagnostics: [string, string, string, string][] = [
    ["absolute", 'import "/tmp/x.ts";\n', "absolute-specifier", "/tmp/x.ts"],
    [
      "file URL",
      'import "file:///tmp/x.ts";\n',
      "url-specifier",
      "file:///tmp/x.ts",
    ],
    [
      "data URL",
      'import "data:text/javascript,export default 1";\n',
      "url-specifier",
      "data:text/javascript,export default 1",
    ],
    [
      "https URL",
      'export const m = await import("https://example.com/x.js");\n',
      "url-specifier",
      "https://example.com/x.js",
    ],
  ];
  for (const [name, source, rule, specifier] of specifierDiagnostics) {
    test(
      `${name} specifier fails ast with diagnostics`,
      { timeout: 120_000 },
      () => {
        const result = runAst({ "src/main.ts": source });
        expect(result.status).toBe(1);
        expect(result.text).toContain(`src/main.ts:1: ${rule}`);
        expect(result.text).toContain(specifier);
      },
    );
  }

  const literalSpecifierDiagnostics: [string, string][] = [
    [
      "parenthesized absolute",
      'export const m = await import(("/tmp/x.ts"));\n',
    ],
    [
      "require with type assertion",
      'export const m = require("/tmp/x.ts" as string);\n',
    ],
    [
      "parenthesized relative",
      'export const m = await import(("../../x.ts"));\n',
    ],
    [
      "parenthesized data URL",
      'export const m = await import(("data:text/javascript,export default 1"));\n',
    ],
    [
      "satisfies",
      'export const m = await import("/tmp/x.ts" satisfies string);\n',
    ],
    ["non-null assertion", 'export const m = await import("/tmp/x.ts"!);\n'],
  ];
  for (const [name, source] of literalSpecifierDiagnostics) {
    test(
      `${name} specifier fails ast with import-literal-specifier`,
      { timeout: 120_000 },
      () => {
        const result = runAst({ "src/main.ts": source });
        expect(result.status).toBe(1);
        expect(result.text).toContain("error[import-literal-specifier]");
        expect(result.text).toContain("src/main.ts:1:");
      },
    );
  }

  for (const probe of probes) {
    test(
      `${probe.name} fails at ${probe.failsAt}`,
      { timeout: 120_000 },
      async () => {
        expect(await runGate(probe.files, probe.forceAdd, probe.symlinks)).toBe(
          probe.failsAt,
        );
      },
    );
  }
});
