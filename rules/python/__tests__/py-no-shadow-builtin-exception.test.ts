import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("py-no-shadow-builtin-exception lists every Python 3.13 built-in exception", () => {
  const text = readFileSync(
    new URL("../py-no-shadow-builtin-exception.yml", import.meta.url),
    "utf8",
  );
  const match = /regex: "([^"]+)"/.exec(text);
  if (match === null) {
    throw new Error("missing exception name regex");
  }
  const expression = match[1] ?? "";
  const names = expression.replace(/^\^\(/, "").replace(/\)\$$/, "").split("|");
  const command = [
    "import builtins",
    "print('\\n'.join(sorted(n for n in dir(builtins) if isinstance(getattr(builtins, n), type) and issubclass(getattr(builtins, n), BaseException))))",
  ].join("; ");
  const binary = ["python3", "13"].join(".");
  const result = spawnSync(binary, ["-c", command], {
    encoding: "utf8",
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const native = stdout.trim().split("\n");
  expect(names).toEqual(native);
});
