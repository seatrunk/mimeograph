import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const ruleFile = fileURLToPath(
  new URL("../py-shared-boundaries.yml", import.meta.url),
);

function runScan(files: Record<string, string>): number | null {
  const dir = mkdtempSync(join(tmpdir(), "py-shared-boundaries-"));
  try {
    const rulesDir = join(dir, "rules");
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(
      join(rulesDir, "py-shared-boundaries.yml"),
      readFileSync(ruleFile, "utf8"),
    );
    writeFileSync(
      join(dir, "sgconfig.yml"),
      'ruleDirs:\n  - "rules"\nlanguageGlobs:\n  python:\n    - "*.py"\n    - "*.pyi"\n',
    );
    for (const [path, content] of Object.entries(files)) {
      const file = join(dir, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    const result = spawnSync("ast-grep", ["scan", "src"], {
      cwd: dir,
      encoding: "utf8",
    });
    return result.status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("py-shared-boundaries ignores nested shared directories", () => {
  expect(
    runScan({
      "src/app/features/a/shared/n.py": "from app import features\n",
    }),
  ).toBe(0);
});

test("py-shared-boundaries reports package shared directories", () => {
  expect(
    runScan({
      "src/app/shared/n.py": "from app import features\n",
    }),
  ).toBe(1);
});
