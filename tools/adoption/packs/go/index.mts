import type { LanguagePack } from "../../core/pack.mts";
import {
  passthrough as passthroughAstgrep,
  scan as scanAstgrep,
  showDiagnostics as showNativeDiagnostics,
  suppressions as findSuppressions,
} from "./astgrep.mts";

const extensions = [".go"];

const ruleIds = [
  "go-no-comments",
  "go-no-swallowed-err",
  "go-import-allow",
  "go-string-escape",
  "go-no-shadow-predeclared",
  "go-feature-boundaries",
  "go-symlink-in-src",
];

const pack: LanguagePack = {
  id: "go",
  extensions,
  scan: (ctx) => scanAstgrep(ctx),
  suppressions: (ctx) => findSuppressions(ctx),
  ruleIds: () => ruleIds,
  passthrough: (ctx) => passthroughAstgrep(ctx),
  showDiagnostics: (ctx, files) => showNativeDiagnostics(ctx, files),
};

export default pack;
