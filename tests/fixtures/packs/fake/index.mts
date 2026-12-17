import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Counts } from "../../../../tools/adoption/core/baseline.mts";
import type {
  LanguagePack,
  PackContext,
} from "../../../../tools/adoption/core/pack.mts";

const extensions = [".fake"];
const ruleIds = ["fake-alpha", "fake-beta"];
const suppressionMarker = "fake-ignore";

function occurrences(text: string, token: string): number {
  let count = 0;
  let index = text.indexOf(token);
  while (index !== -1) {
    count += 1;
    index = text.indexOf(token, index + token.length);
  }
  return count;
}

function fakeFiles(ctx: PackContext): string[] {
  return (ctx.files ?? []).filter((file) => file.endsWith(".fake"));
}

function readFake(ctx: PackContext, file: string): string {
  return readFileSync(join(ctx.root, file), "utf8");
}

const pack: LanguagePack = {
  id: "fake",
  extensions,
  scan: (ctx) => {
    const counts: Counts = new Map();
    for (const file of fakeFiles(ctx)) {
      const text = readFake(ctx, file);
      const rules = new Map<string, number>();
      const alpha = occurrences(text, "alpha");
      if (alpha > 0) {
        rules.set("fake-alpha", alpha);
      }
      const beta = occurrences(text, "beta");
      if (beta > 0) {
        rules.set("fake-beta", beta);
      }
      if (rules.size > 0) {
        counts.set(file, rules);
      }
    }
    return { counts, diagnostics: [] };
  },
  suppressions: (ctx) =>
    fakeFiles(ctx).filter((file) =>
      readFake(ctx, file).includes(suppressionMarker),
    ),
  ruleIds: () => ruleIds,
};

export default pack;
