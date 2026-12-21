import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

test("linkOrCopy copies when linking throws EXDEV even though devices match", () => {
  const dir = mkdtempSync(join(tmpdir(), "probe-files-"));
  try {
    const source = join(dir, "source.txt");
    writeFileSync(source, "original");
    const fallback = join(dir, "nested", "fallback.txt");
    const crossDevice = (): void => {
      const error = new Error("cross-device link") as NodeJS.ErrnoException;
      error.code = "EXDEV";
      throw error;
    };
    linkOrCopy(source, fallback, 1, 1, crossDevice);
    expect(readFileSync(fallback, "utf8")).toBe("original");
    writeFileSync(fallback, "changed");
    expect(readFileSync(source, "utf8")).toBe("original");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("linkOrCopy rethrows a link error other than EXDEV", () => {
  const dir = mkdtempSync(join(tmpdir(), "probe-files-"));
  try {
    const source = join(dir, "source.txt");
    writeFileSync(source, "original");
    const destination = join(dir, "destination.txt");
    const eacces = new Error("permission denied") as NodeJS.ErrnoException;
    eacces.code = "EACCES";
    const fail = (): void => {
      throw eacces;
    };
    let caught: unknown;
    try {
      linkOrCopy(source, destination, 1, 1, fail);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(eacces);
    expect(existsSync(destination)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
