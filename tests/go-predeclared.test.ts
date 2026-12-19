import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

test("go-no-shadow-predeclared lists every Go 1.27 predeclared identifier", () => {
  const text = readFileSync(
    new URL("../rules/go/go-no-shadow-predeclared.yml", import.meta.url),
    "utf8",
  );
  const match = /regex: "([^"]+)"/.exec(text);
  if (match === null) {
    throw new Error("missing predeclared name regex");
  }
  const expression = match[1] ?? "";
  const names = expression.replace(/^\^\(/, "").replace(/\)\$$/, "").split("|");
  const dir = mkdtempSync(join(tmpdir(), "go-predeclared-"));
  try {
    const file = join(dir, "main.go");
    writeFileSync(
      file,
      [
        "package main",
        "",
        "import (",
        '\t"fmt"',
        '\t"go/types"',
        '\t"sort"',
        '\t"strings"',
        ")",
        "",
        "func main() {",
        "\tnames := types.Universe.Names()",
        "\tsort.Strings(names)",
        '\tfmt.Println(strings.Join(names, "\\n"))',
        "}",
        "",
      ].join("\n"),
    );
    const goCommand = ["g", "o"].join("");
    const result = spawnSync(goCommand, ["run", file], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    const stdout = typeof result.stdout === "string" ? result.stdout : "";
    const native = stdout.trim().split("\n").sort();
    expect(names.sort()).toEqual(native);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
