import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "vitest";

test("marketplace points to the plugin manifest in this repository", async () => {
  const marketplace = JSON.parse(
    await readFile(".claude-plugin/marketplace.json", "utf8"),
  );
  const plugin = marketplace.plugins.find(
    (entry) => entry.name === "spfx-copilot-enabler",
  );
  expect(marketplace.name).toBeTruthy();
  expect(marketplace.owner.name).toBeTruthy();
  expect(plugin.source).toBe("./plugin");
  const manifest = JSON.parse(
    await readFile(resolve(plugin.source, "plugin.json"), "utf8"),
  );
  expect(manifest.name).toBe(plugin.name);
});
