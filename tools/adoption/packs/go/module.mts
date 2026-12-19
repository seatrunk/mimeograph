import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value.slice(0, 1);
    const last = value.slice(-1);
    if ((first === '"' || first === "`") && last === first) {
      return value.slice(1, -1);
    }
  }
  return value;
}

export function readModule(root: string): string {
  const path = join(root, "go.mod");
  if (!existsSync(path)) {
    throw new Error(
      'go.mod: missing at the repository root; add go.mod with a "module" line before enabling the "go" pack',
    );
  }
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error("go.mod: could not be read", { cause: error });
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*module\s+(.+?)\s*$/.exec(line);
    if (match === null) {
      continue;
    }
    const raw = (match[1] ?? "").replace(/\s+\/\/.*$/, "").trim();
    const value = unquote(raw);
    if (value !== "") {
      return value;
    }
  }
  throw new Error(
    'go.mod: missing the "module" line; add "module <path>" to go.mod',
  );
}
