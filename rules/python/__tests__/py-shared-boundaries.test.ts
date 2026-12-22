import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";

function runScan(files: Record<string, string>): number | null {
  const dir = mkdtempSync(join(tmpdir(), "py-shared-boundaries-"));
  try {
    writeFileSync(
      join(dir, "mimeograph.json"),
      JSON.stringify({ version: 1, sourceRoot: "src", packs: ["python"] }),
    );
    for (const [path, content] of Object.entries(files)) {
      const file = join(dir, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    const result = spawnSync(
      process.env.MIMEOGRAPH_BIN ?? "mimeograph",
      ["scan"],
      {
        cwd: dir,
        encoding: "utf8",
      },
    );
    return result.status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("py-shared-boundaries ignores nested shared directories", () => {
  expect(
    runScan({
      "src/app/features/a/shared/n.py": "from app.features.b import x\n",
    }),
  ).toBe(0);
});

test("py-shared-boundaries reports package shared directories", () => {
  expect(
    runScan({
      "src/app/shared/n.py": "from app.features.b import x\n",
    }),
  ).toBe(1);
});
