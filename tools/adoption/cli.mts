import { init, scan, update } from "./core/adoption.mts";
import { readConfig } from "./core/config.mts";
import type { LanguagePack } from "./core/pack.mts";
import { defaults, suppressionAdvice } from "./defaults.mts";
import goPack from "./packs/go/index.mts";
import pythonPack from "./packs/python/index.mts";
import rustPack from "./packs/rust/index.mts";
import typescriptPack from "./packs/typescript/index.mts";

const usage = "usage: cli.mts scan | init | update";

const availablePacks: readonly LanguagePack[] = [
  typescriptPack,
  pythonPack,
  goPack,
  rustPack,
];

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

async function main(
  args: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const command = args[0];
  if (command !== "scan" && command !== "init" && command !== "update") {
    out(usage);
    return 2;
  }
  const cwd = process.cwd();
  const repositoryConfig = readConfig({
    root: cwd,
    availablePacks: availablePacks.map((pack) => pack.id),
    defaults,
  });
  const packs = loadPacks(repositoryConfig.packs);
  const config = {
    sourceRoot: repositoryConfig.sourceRoot,
    suppressionAdvice,
  };
  if (command === "scan") {
    return await scan({ cwd, env, config, packs });
  }
  if (command === "init") {
    return await init({ cwd, env, config, packs });
  }
  return await update({ cwd, env, config, packs });
}

try {
  process.exitCode = await main(process.argv.slice(2), process.env);
} catch (error) {
  process.stderr.write(
    `adoption: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 2;
}
