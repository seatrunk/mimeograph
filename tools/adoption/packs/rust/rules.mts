import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PackContext } from "../../core/pack.mts";

const defaultSourceRoot = "src";
const configRelativePath = "rules/rust/sgconfig.yml";

interface PreparedConfig {
  readonly directory: string;
  readonly path: string;
}

function rewriteRuleText(text: string, sourceRoot: string): string {
  const replacement = `${sourceRoot}/`;
  const lines = text.split("\n");
  const output: string[] = [];
  let block: string | null = null;
  for (const line of lines) {
    const header = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (header !== null) {
      block = header[1] ?? null;
    }
    if (block === "files" || block === "ignores" || block === "message") {
      output.push(line.replaceAll("src/", replacement));
    } else {
      output.push(line);
    }
  }
  return output.join("\n");
}

function ruleFiles(directory: string, prefix: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") {
        continue;
      }
      found.push(...ruleFiles(path, relativePath));
      continue;
    }
    if (entry.isFile() && /\.ya?ml$/.test(entry.name)) {
      found.push(relativePath);
    }
  }
  return found;
}

function prepareConfig(root: string, sourceRoot: string): PreparedConfig {
  const directory = mkdtempSync(join(tmpdir(), "mimeograph-rust-rules-"));
  try {
    cpSync(join(root, "rules", "rust"), directory, { recursive: true });
    for (const file of ruleFiles(directory, "")) {
      const path = join(directory, file);
      if (file === "sgconfig.yml") {
        continue;
      }
      writeFileSync(
        path,
        rewriteRuleText(readFileSync(path, "utf8"), sourceRoot),
      );
    }
    return { directory, path: join(directory, "sgconfig.yml") };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

export function withRuleConfig<T>(
  ctx: PackContext,
  action: (config: string) => T,
): T {
  const prepared =
    ctx.sourceRoot === defaultSourceRoot
      ? null
      : prepareConfig(ctx.root, ctx.sourceRoot);
  const config = prepared?.path ?? join(ctx.root, configRelativePath);
  try {
    return action(config);
  } finally {
    if (prepared !== null) {
      rmSync(prepared.directory, { recursive: true, force: true });
    }
  }
}
