import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("release tag must be a version matching the plugin manifest", () => {
  const { version } = JSON.parse(readFileSync("plugin/plugin.json", "utf8"));
  const run = (tag) =>
    spawnSync(process.execPath, ["scripts/check-release-version.mjs", tag]);
  expect(run(`v${version}`).status).toBe(0);
  for (const tag of [version, "v999.0.0", "v1.2", "v1.2.3;echo injected"]) {
    expect(run(tag).status).not.toBe(0);
  }
});
