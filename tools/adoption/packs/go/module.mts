import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unquote } from "./shared.mts";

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
    const raw = (match[1] ?? "").replace(/\/\/.*$/, "").trim();
    const value = unquote(raw);
    if (value !== "") {
      return value;
    }
  }
  throw new Error(
    'go.mod: missing the "module" line; add "module <path>" to go.mod',
  );
}
