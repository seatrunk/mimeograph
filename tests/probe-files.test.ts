import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { linkOrCopy } from "./probe-files.ts";

test("linkOrCopy copies when devices differ and links when they match", () => {
  const dir = mkdtempSync(join(tmpdir(), "probe-files-"));
  try {
    const source = join(dir, "source.txt");
    writeFileSync(source, "original");
    const copy = join(dir, "nested", "copy.txt");
    linkOrCopy(source, copy, 1, 2);
    expect(readFileSync(copy, "utf8")).toBe("original");
    writeFileSync(copy, "changed");
    expect(readFileSync(source, "utf8")).toBe("original");
    const linked = join(dir, "linked.txt");
    linkOrCopy(source, linked, 1, 1);
    writeFileSync(linked, "linked-change");
    expect(readFileSync(source, "utf8")).toBe("linked-change");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
