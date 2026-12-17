import type { LanguagePack } from "../../core/pack.mts";
import {
  passthrough as passthroughAstgrep,
  scan as scanAstgrep,
  showDiagnostics as showNativeDiagnostics,
  suppressions as findSuppressions,
} from "./astgrep.mts";

const extensions = [".py", ".pyi"];

const ruleIds = [
  "py-no-comments",
  "py-no-docstrings",
  "py-no-swallowed-except",
  "py-import-literal",
  "py-string-escape",
  "py-no-shadow-builtin-exception",
  "py-feature-boundaries",
  "py-shared-boundaries",
  "py-symlink-in-src",
];

const pack: LanguagePack = {
  id: "python",
  extensions,
  scan: (ctx) => scanAstgrep(ctx),
  suppressions: (ctx) => findSuppressions(ctx),
  ruleIds: () => ruleIds,
  passthrough: (ctx) => passthroughAstgrep(ctx),
  showDiagnostics: (ctx, files) => showNativeDiagnostics(ctx, files),
};

export default pack;
