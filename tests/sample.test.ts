import { expect, test } from "vitest";
import { defaults } from "../tools/adoption/defaults.mts";

test("reads the default source root", () => {
  expect(defaults.sourceRoot).toBe("public");
});
