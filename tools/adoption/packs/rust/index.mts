import type { LanguagePack } from "../../core/pack.mts";
import {
  scan as scanAstgrep,
  suppressions as findSuppressions,
} from "./astgrep.mts";

const extensions = [".rs"];

const ruleIds = [
  "rs-no-comments",
  "rs-no-suppression-attr",
  "rs-no-unsafe",
  "rs-string-escape",
  "rs-no-panic-or-swallowed-err",
  "rs-no-shadow-prelude",
  "rs-feature-boundaries",
  "rs-symlink-in-src",
  "rs-parse-error",
];

const pack: LanguagePack = {
  id: "rust",
  extensions,
  scan: (ctx) => scanAstgrep(ctx),
  suppressions: (ctx) => findSuppressions(ctx),
  ruleIds: () => ruleIds,
};

export default pack;
