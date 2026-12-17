import type { LanguagePack } from "../../core/pack.mts";
import {
  passthrough as passthroughAstgrep,
  scan as scanAstgrep,
  showDiagnostics as showNativeDiagnostics,
  suppressions as findSuppressions,
} from "./astgrep.mts";

const extensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

const ruleIds = [
  "shared-no-features",
  "feature-no-parent-import",
  "no-comments",
  "no-shadow-native-error",
  "no-use-effect",
  "import-hash-specifier",
  "feature-public-api-only",
  "no-swallowed-catch",
  "catch-direct-propagation",
  "import-literal-specifier",
  "string-no-hex-unicode-escape",
  "symlink-in-src",
  "backslash-in-specifier",
  "absolute-specifier",
  "url-specifier",
  "relative-outside-src",
];

const pack: LanguagePack = {
  id: "typescript",
  extensions,
  scan: (ctx) => scanAstgrep(ctx),
  suppressions: (ctx) => findSuppressions(ctx),
  ruleIds: () => ruleIds,
  passthrough: (ctx) => passthroughAstgrep(ctx),
  showDiagnostics: (ctx, files) => showNativeDiagnostics(ctx, files),
};

export default pack;
