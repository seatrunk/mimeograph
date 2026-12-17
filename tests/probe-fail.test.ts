import { existsSync } from "node:fs";
import { expect, test } from "vitest";

test("probe fails on base and passes on head", () => {
  expect(existsSync("tools/probe-fail.txt")).toBe(true);
});
