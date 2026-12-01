import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { runBaseline } from "./baseline.js";

const execFile = promisify(execFileCallback);
const temporaryRoots: string[] = [];

async function createRepo(
  buildScript: string,
  testScript?: string,
  buildCommand = "node build.mjs",
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "spfx-baseline-"));
  temporaryRoots.push(root);
  const scripts: Record<string, string> = { build: buildCommand };
  if (testScript) scripts.test = "node test.mjs";
  await writeFile(join(root, "package.json"), JSON.stringify({ scripts }));
  await writeFile(join(root, "build.mjs"), buildScript);
  await writeFile(join(root, "source.txt"), "original");
  if (testScript) await writeFile(join(root, "test.mjs"), testScript);
  await execFile("git", ["init", "--quiet", "--initial-branch=main", root]);
  await execFile("git", ["-C", root, "config", "user.name", "Baseline tests"]);
  await execFile("git", [
    "-C",
    root,
    "config",
    "user.email",
    "baseline-tests@example.invalid",
  ]);
  await execFile("git", ["-C", root, "add", "-A"]);
  await execFile("git", ["-C", root, "commit", "--quiet", "-m", "fixture"]);
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("creates the alias branch and runs build and tests with bounded output", async () => {
  const root = await createRepo(
    "for (let index = 0; index < 205; index++) console.log(`build-${index}`);",
    'console.log("Tests  2 passed (2)");',
  );

  const artifact = await runBaseline({ repo: root, webpart: "sample" });

  expect(artifact.branch).toBe("copilot/sample");
  expect(artifact.build).toMatchObject({ status: "passed", exitCode: 0 });
  expect(artifact.build.output.split("\n")).not.toContain("build-4");
  expect(artifact.build.output.split("\n")).toContain("build-5");
  expect(artifact.build.output.split("\n")).toHaveLength(200);
  expect(artifact.tests).toMatchObject({
    status: "passed",
    exitCode: 0,
    count: 2,
  });
  expect(
    (await execFile("git", ["-C", root, "branch", "--show-current"])).stdout,
  ).toBe("copilot/sample\n");
  expect(
    (await execFile("git", ["-C", root, "status", "--porcelain"])).stdout,
  ).toBe("");
});

test("records build failures without running tests or changing solution files", async () => {
  const root = await createRepo(
    'await import("node:fs/promises").then(async ({ writeFile }) => { await writeFile("source.txt", "modified"); await writeFile("generated.txt", "created"); }); console.log("failure-output"); process.exitCode = 3;',
    'throw new Error("tests should not run");',
  );

  const artifact = await runBaseline({ repo: root, webpart: "sample" });

  expect(artifact.build).toMatchObject({
    status: "failed",
    exitCode: 3,
  });
  expect(artifact.build.output).toContain("failure-output");
  expect(artifact.tests).toMatchObject({
    status: "not-run",
    exitCode: null,
    count: 0,
  });
  expect(await readFile(join(root, "source.txt"), "utf8")).toBe("original");
  await expect(readFile(join(root, "generated.txt"), "utf8")).rejects.toThrow();
  expect(
    (await execFile("git", ["-C", root, "status", "--porcelain"])).stdout,
  ).toBe("");
});

test("records test failures and the reported test count", async () => {
  const root = await createRepo(
    'console.log("build passed");',
    'console.log("Tests: 1 failed, 2 passed, 3 total"); process.exitCode = 1;',
  );

  const artifact = await runBaseline({ repo: root, webpart: "sample" });

  expect(artifact.build.status).toBe("passed");
  expect(artifact.tests).toMatchObject({
    status: "failed",
    exitCode: 1,
    count: 3,
  });
  expect(artifact.tests.output).toContain("Tests: 1 failed, 2 passed, 3 total");
});

test("records tests invoked by the build without running them twice", async () => {
  const testOutput = [
    " ---- test started ---- ",
    "[test:jest] Tests finished:",
    "[test:jest]   Successes: 11",
    "[test:jest]   Failures: 0",
    "[test:jest]   Total: 11",
    ...Array.from({ length: 205 }, (_, index) => `noise-${index}`),
  ].join("\n");
  const root = await createRepo(
    'console.log("build script");',
    `console.log(${JSON.stringify(testOutput)});`,
    "npm test",
  );

  const artifact = await runBaseline({ repo: root, webpart: "sample" });

  expect(artifact.build.status).toBe("passed");
  expect(artifact.tests).toMatchObject({
    status: "passed",
    exitCode: null,
    count: 11,
  });
  expect(artifact.tests.output).not.toContain("Total: 11");
});

test("refuses an existing baseline branch before running the build", async () => {
  const root = await createRepo(
    'await import("node:fs/promises").then(({ writeFile }) => writeFile("built", "yes"));',
  );
  await execFile("git", ["-C", root, "branch", "copilot/sample"]);

  await expect(runBaseline({ repo: root, webpart: "sample" })).rejects.toThrow(
    "Branch already exists: copilot/sample",
  );
  await expect(readFile(join(root, "built"), "utf8")).rejects.toThrow();
});

test("records zero tests when no test script exists", async () => {
  const root = await createRepo('console.log("build passed");');

  const artifact = await runBaseline({ repo: root, webpart: "sample" });

  expect(artifact.tests).toEqual({
    status: "not-run",
    exitCode: null,
    count: 0,
    output: "",
  });
});
