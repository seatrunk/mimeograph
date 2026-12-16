import { expect, test } from "vitest";
import { double } from "./index.ts";

test("example-a doubles the value and labels it", () => {
  expect(double(4)).toBe("double=8");
});
