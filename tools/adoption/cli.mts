import { init, scan, update } from "./core/adoption.mts";
import type { LanguagePack } from "./core/pack.mts";
import { defaults, suppressionAdvice } from "./defaults.mts";
import typescriptPack from "./packs/typescript/index.mts";

const usage = "usage: cli.mts scan | init | update";

const availablePacks: readonly LanguagePack[] = [typescriptPack];

function loadPacks(ids: readonly string[]): LanguagePack[] {
  return ids.map((id) => {
    const pack = availablePacks.find((candidate) => candidate.id === id);
    if (pack === undefined) {
      throw new Error(`unknown pack "${id}"`);
    }
    return pack;
  });
}

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

const config = {
  sourceRoot: defaults.sourceRoot,
  suppressionAdvice,
};

async function main(
  args: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const command = args[0];
  const packs = loadPacks(defaults.packs);
  if (command === "scan") {
    return await scan({ cwd: process.cwd(), env, config, packs });
  }
  if (command === "init") {
    return await init({ cwd: process.cwd(), env, config, packs });
  }
  if (command === "update") {
    return await update({ cwd: process.cwd(), env, config, packs });
  }
  out(usage);
  return 2;
}

try {
  process.exitCode = await main(process.argv.slice(2), process.env);
} catch (error) {
  process.stderr.write(
    `adoption: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 2;
}
