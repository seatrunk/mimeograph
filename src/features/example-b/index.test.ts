import { expect, test } from "vitest";
import { describeDouble } from "./index.ts";

test("example-b uses the public entry point of example-a", () => {
  expect(describeDouble(3)).toBe("result double=6");
});
