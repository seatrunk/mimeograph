import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Options {
  readonly version: string;
  readonly changelog: string;
  readonly out: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractReleaseNotes(
  changelog: string,
  version: string,
): string {
  const heading = new RegExp(
    `^## \\[${escapeRegExp(version)}\\](?:[^\\n]*)?(?:\\r?\\n|$)`,
    "m",
  );
  const match = heading.exec(changelog);
  if (match === null) {
    throw new Error(`CHANGELOG.md has no section for ${version}`);
  }
  const headingText = match[0] ?? "";
  const rest = changelog.slice(match.index + headingText.length);
  const next = rest.search(/^## \[/m);
  const body = (next === -1 ? rest : rest.slice(0, next)).trim();
  if (body.length === 0) {
    throw new Error(`CHANGELOG.md section for ${version} is empty`);
  }
  return body;
}

function parseArgs(argv: readonly string[]): Options {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  let version: string | undefined;
  let changelog: string | undefined;
  let out: string | undefined;
  const accept = (
    flag: string,
    current: string | undefined,
    value: string,
  ): string => {
    if (current !== undefined) {
      throw new Error(`duplicate argument: ${flag}`);
    }
    if (value.trim().length === 0) {
      throw new Error(`missing value for ${flag}`);
    }
    return value;
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--version" || arg === "--changelog" || arg === "--out") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`missing value for ${arg}`);
      }
      index += 1;
      if (arg === "--version") {
        version = accept(arg, version, value);
      } else if (arg === "--changelog") {
        changelog = accept(arg, changelog, value);
      } else {
        out = accept(arg, out, value);
      }
      continue;
    }
    if (arg.startsWith("--version=")) {
      version = accept("--version", version, arg.slice("--version=".length));
      continue;
    }
    if (arg.startsWith("--changelog=")) {
      changelog = accept(
        "--changelog",
        changelog,
        arg.slice("--changelog=".length),
      );
      continue;
    }
    if (arg.startsWith("--out=")) {
      out = accept("--out", out, arg.slice("--out=".length));
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (version === undefined || changelog === undefined || out === undefined) {
    throw new Error(
      "usage: notes.mts --version <X.Y.Z> --changelog <file> --out <file>",
    );
  }
  return { version, changelog, out };
}

function main(argv: readonly string[]): number {
  try {
    const options = parseArgs(argv);
    const changelog = readFileSync(options.changelog, "utf8");
    const body = extractReleaseNotes(changelog, options.version);
    writeFileSync(options.out, `${body}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`release:notes: ${message}\n`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
