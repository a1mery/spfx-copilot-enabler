import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { bundleSteps } from "./bundle.mjs";

const roots = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "spfx-bundle-"));
  roots.push(root);
  return root;
}

async function put(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("an empty scaffold bundles and checks successfully", async () => {
  const root = await fixture();
  await bundleSteps({ root });
  await bundleSteps({ root, check: true });
});

test("bundle bytes do not depend on the checkout location", async () => {
  const roots = await Promise.all([fixture(), fixture()]);
  const path = "plugin/skills/spfx-report/scripts/report.mjs";
  for (const root of roots) {
    await put(
      root,
      "packages/core/src/report/cli.ts",
      'console.log("report");',
    );
    await bundleSteps({ root });
  }
  expect(await readFile(join(roots[0], path))).toEqual(
    await readFile(join(roots[1], path)),
  );
});

test("bundles every CLI into its skill, inlines dependencies, and runs standalone", async () => {
  const root = await fixture();
  await put(
    root,
    "node_modules/example/package.json",
    '{"name":"example","main":"index.cjs"}',
  );
  await put(
    root,
    "node_modules/example/index.cjs",
    'const path = require("node:path"); module.exports = path.basename;',
  );
  await put(
    root,
    "packages/core/src/detect/cli.ts",
    `
    import basename from "example";
    console.log(basename(process.argv[3]), process.argv[5]);
  `,
  );
  await put(
    root,
    "packages/core/src/analyze/cli.ts",
    'console.log("analyze");',
  );
  await put(root, "packages/core/src/triage/cli.ts", 'console.log("triage");');
  await bundleSteps({ root });
  await bundleSteps({ root, check: true });
  const script = join(root, "plugin/skills/spfx-analyze/scripts/detect.mjs");
  const first = await readFile(script);
  await bundleSteps({ root });
  expect(await readFile(script)).toEqual(first);
  await rm(join(root, "node_modules"), { recursive: true });
  const result = execFileSync(
    process.execPath,
    [script, "--repo", root, "--out", "output"],
    {
      encoding: "utf8",
      cwd: tmpdir(),
    },
  );
  expect(result.trim()).toBe(`${root.split(/[\\/]/).pop()} output`);
  expect(
    execFileSync(
      process.execPath,
      [join(root, "plugin/skills/spfx-analyze/scripts/analyze.mjs")],
      { encoding: "utf8" },
    ).trim(),
  ).toBe("analyze");
  expect(
    execFileSync(
      process.execPath,
      [join(root, "plugin/skills/spfx-triage/scripts/triage.mjs")],
      { encoding: "utf8" },
    ).trim(),
  ).toBe("triage");
});

test("checks missing, modified, and obsolete bundles without writing files", async () => {
  const root = await fixture();
  const path = "plugin/skills/spfx-analyze/scripts/detect.mjs";
  await put(root, "packages/core/src/detect/cli.ts", 'console.log("detect");');
  await expect(bundleSteps({ root, check: true })).rejects.toThrow(path);
  await expect(readFile(join(root, path))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await bundleSteps({ root });
  await put(root, path, "stale");
  await expect(bundleSteps({ root, check: true })).rejects.toThrow(path);
  expect(await readFile(join(root, path), "utf8")).toBe("stale");
  await bundleSteps({ root });
  await rm(join(root, "packages/core/src/detect"), { recursive: true });
  await expect(bundleSteps({ root, check: true })).rejects.toThrow(path);
  await bundleSteps({ root });
  await bundleSteps({ root, check: true });
  await expect(readFile(join(root, path))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("ignores library-only folders and rejects unmapped CLI steps", async () => {
  const root = await fixture();
  await put(root, "packages/core/src/shared/index.ts", "export {};");
  await bundleSteps({ root });
  await put(root, "packages/core/src/unknown/cli.ts", "export {};");
  await expect(bundleSteps({ root })).rejects.toThrow(
    "No skill mapping for step: unknown",
  );
});
