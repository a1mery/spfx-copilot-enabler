import { expect, test } from "vitest";
import { MIN_SPFX_VERSION } from "./config.js";

test("requires the specified minimum SPFx source version", () => {
  expect(MIN_SPFX_VERSION).toBe("1.24.2");
});
