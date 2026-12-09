import { execFile as execFileCallback } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import type { PlanArtifact } from "../artifact-types/plan.js";
import { planApprovalHash } from "../plan/plan.js";
import { validateBaseline } from "../schemas.js";
import { runBaseline } from "./baseline.js";

const execFile = promisify(execFileCallback);
const temporaryRoots: string[] = [];

async function createRepo(
  buildScript: string,
  testScript?: string,
  buildCommand: string | null = "node build.mjs",
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "spfx-baseline-"));
  temporaryRoots.push(root);
  const gitRoot = join(root, "repo");
  const project = join(gitRoot, "spfx");
  await mkdir(project, { recursive: true });
  const scripts: Record<string, string> = {};
  if (buildCommand) scripts.build = buildCommand;
  if (testScript) scripts.test = "node test.mjs";
  await writeFile(join(project, "package.json"), JSON.stringify({ scripts }));
  await writeFile(join(project, "build.mjs"), buildScript);
  await writeFile(join(project, "source.txt"), "original");
  if (testScript) await writeFile(join(project, "test.mjs"), testScript);
  await writeFile(
    join(gitRoot, "package.json"),
    JSON.stringify({ scripts: { build: "node wrong-build.mjs" } }),
  );
  await writeFile(join(gitRoot, ".gitignore"), "node_modules\n");
  await execFile("git", ["init", "--quiet", "--initial-branch=main", gitRoot]);
  await execFile("git", [
    "-C",
    gitRoot,
    "config",
    "user.name",
    "Baseline tests",
  ]);
  await execFile("git", [
    "-C",
    gitRoot,
    "config",
    "user.email",
    "baseline-tests@example.invalid",
  ]);
  await execFile("git", ["-C", gitRoot, "add", "-A"]);
  await execFile("git", ["-C", gitRoot, "commit", "--quiet", "-m", "fixture"]);
  await mkdir(join(gitRoot, "node_modules"));
  await mkdir(join(project, "node_modules"));
  return project;
}

async function baselineOptions(
  repo: string,
  webpart: string,
  approved = true,
): Promise<{ repo: string; out: string; webpart: string }> {
  const out = await mkdtemp(join(tmpdir(), "spfx-baseline-output-"));
  temporaryRoots.push(out);
  const plan: PlanArtifact = {
    schemaVersion: "1.0.0",
    webpart,
    verdict: "Add Copilot UX",
    tools: [
      {
        name: "sampleTool",
        description: "Test tool",
        inputSchema: { type: "object", properties: {} },
        displayModes: ["inline"],
      },
    ],
    propertyMapping: [],
    displayModeMapping: { Compact: "Inline", Full: "Full screen" },
    agent: {
      displayName: "Sample",
      shortDescription: "A sample agent.",
      fullDescription: "A sample agent for the selected webpart.",
      conversationStarters: [{ title: "Get started", text: "Help me." }],
      contactEmail: "maintainer@sample.test",
      publisher: {
        name: "Sample Publisher",
        websiteUrl: "https://publisher.example",
        privacyUrl: "https://publisher.example/privacy",
        termsOfUseUrl: "https://publisher.example/terms",
      },
    },
    agentInstructions: [],
    teamsHostsToRemove: [],
    filesToMoveToShared: [],
    approved,
    ...(approved
      ? {
          approvedBy: "baseline-tests@example.invalid",
          approvedAt: "2026-12-01T00:00:00.000Z",
        }
      : {}),
  };
  if (approved) plan.approvalHash = planApprovalHash(plan);
  await writeFile(join(out, "plan.json"), JSON.stringify(plan));
  return { repo, out, webpart };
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
    "for (let index = 0; index < 205; index++) console.log(`build-${index}`); console.log(process.cwd());",
    'console.log("Tests  2 passed (2)");',
  );
  await execFile("git", ["-C", root, "switch", "-c", "release"]);
  const baseCommit = (
    await execFile("git", ["-C", root, "rev-parse", "HEAD"])
  ).stdout.trim();

  const options = await baselineOptions(root, "PersonalLinksWebPart");
  const artifact = await runBaseline(options);

  expect(artifact.webpart).toBe("PersonalLinksWebPart");
  expect(artifact.branch).toBe("copilot/personal-links");
  expect(artifact.baseCommit).toBe(baseCommit);
  expect(validateBaseline(artifact)).toBe(true);
  expect(validateBaseline({ ...artifact, baseCommit: "not-a-commit" })).toBe(
    false,
  );
  const legacyArtifact = { ...artifact };
  delete legacyArtifact.baseCommit;
  expect(validateBaseline(legacyArtifact)).toBe(true);
  expect(
    JSON.parse(await readFile(join(options.out, "baseline.json"), "utf8")),
  ).toMatchObject({ baseCommit });
  expect(artifact.build).toMatchObject({ status: "passed", exitCode: 0 });

  expect(artifact.build.output.split("\n").at(-1)).toBe(root);
  expect(artifact.build.output.split("\n")).not.toContain("build-4");
  expect(artifact.build.output.split("\n")).toContain("build-6");
  expect(artifact.build.output.split("\n")).toHaveLength(200);
  expect(artifact.tests).toMatchObject({
    status: "passed",
    exitCode: 0,
    count: 2,
  });
  expect(
    (await execFile("git", ["-C", root, "rev-parse", "--show-toplevel"]))
      .stdout,
  ).toBe(`${resolve(root, "..")}\n`);
  expect(
    (await execFile("git", ["-C", root, "branch", "--show-current"])).stdout,
  ).toBe("copilot/personal-links\n");
  expect(
    (await execFile("git", ["-C", root, "status", "--porcelain"])).stdout,
  ).toBe("");
});

test("refuses staged or unstaged tracked changes in the artifact directory", async () => {
  const root = await createRepo("console.log('build');");
  const gitRoot = resolve(root, "..");
  const artifactDir = join(gitRoot, ".spfx-copilot");
  await mkdir(artifactDir);
  const tracked = join(artifactDir, "tracked.txt");
  await writeFile(tracked, "original");
  await execFile("git", ["-C", root, "add", "-f", tracked]);
  await execFile("git", [
    "-C",
    root,
    "commit",
    "--quiet",
    "-m",
    "track artifact",
  ]);
  const options = await baselineOptions(root, "sample");
  await writeFile(tracked, "staged change");
  await execFile("git", ["-C", root, "add", "-f", tracked]);
  await expect(runBaseline(options)).rejects.toThrow("working tree is dirty");
  expect(await readFile(tracked, "utf8")).toBe("staged change");
  expect(
    (await execFile("git", ["-C", root, "diff", "--cached", "--name-only"]))
      .stdout,
  ).toContain(".spfx-copilot/tracked.txt");
  await execFile("git", [
    "-C",
    root,
    "reset",
    "--quiet",
    "HEAD",
    "--",
    tracked,
  ]);
  await expect(runBaseline(options)).rejects.toThrow("working tree is dirty");
  expect(await readFile(tracked, "utf8")).toBe("staged change");
});

test("preserves untracked baseline artifacts during cleanup", async () => {
  const root = await createRepo('console.log("build passed");');
  const options = await baselineOptions(root, "sample");
  const artifactDir = join(resolve(root, ".."), ".spfx-copilot");
  await mkdir(artifactDir);
  await writeFile(join(artifactDir, "keep.json"), "keep");
  await runBaseline(options);
  expect(await readFile(join(artifactDir, "keep.json"), "utf8")).toBe("keep");
});

test("rejects a plan changed since approval before creating a branch", async () => {
  const root = await createRepo("console.log('build');");
  const options = await baselineOptions(root, "PersonalLinksWebPart");
  const planPath = join(options.out, "plan.json");
  const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
  plan.agentInstructions = ["Changed after approval."];
  await writeFile(planPath, JSON.stringify(plan));

  await expect(runBaseline(options)).rejects.toThrow(
    "Plan changed since approval",
  );
  await expect(
    execFile("git", ["-C", root, "branch", "--show-current"]),
  ).resolves.toMatchObject({ stdout: "main\n" });
});

test("records build failures without running tests or changing solution files", async () => {
  const root = await createRepo(
    'await import("node:fs/promises").then(async ({ writeFile }) => { await writeFile("source.txt", "modified"); await writeFile("generated.txt", "created"); }); console.log("failure-output"); process.exitCode = 3;',
    'throw new Error("tests should not run");',
  );

  const options = await baselineOptions(root, "sample");
  const artifact = await runBaseline(options);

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
  expect(
    (await execFile("git", ["-C", root, "branch", "--show-current"])).stdout,
  ).toBe("main\n");
  await expect(
    execFile("git", [
      "-C",
      root,
      "show-ref",
      "--verify",
      "refs/heads/copilot/sample",
    ]),
  ).rejects.toThrow();
  expect(
    JSON.parse(await readFile(join(options.out, "baseline.json"), "utf8")),
  ).toMatchObject({ build: { status: "failed" } });
  await expect(runBaseline(options)).resolves.toMatchObject({
    build: { status: "failed" },
  });
});

test("records test failures and the reported test count", async () => {
  const root = await createRepo(
    'console.log("build passed");',
    'console.log("Tests: 1 failed, 2 passed, 3 total"); process.exitCode = 1;',
  );

  const options = await baselineOptions(root, "sample");
  const artifact = await runBaseline(options);

  expect(artifact.build.status).toBe("passed");
  expect(artifact.tests).toMatchObject({
    status: "failed",
    exitCode: 1,
    count: 3,
  });
  expect(artifact.tests.output).toContain("Tests: 1 failed, 2 passed, 3 total");
  expect(
    (await execFile("git", ["-C", root, "branch", "--show-current"])).stdout,
  ).toBe("main\n");
  await expect(
    execFile("git", [
      "-C",
      root,
      "show-ref",
      "--verify",
      "refs/heads/copilot/sample",
    ]),
  ).rejects.toThrow();
  expect(
    JSON.parse(await readFile(join(options.out, "baseline.json"), "utf8")),
  ).toMatchObject({ tests: { status: "failed", count: 3 } });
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

  const artifact = await runBaseline(await baselineOptions(root, "sample"));

  expect(artifact.build.status).toBe("passed");
  expect(artifact.tests).toMatchObject({
    status: "passed",
    exitCode: 0,
    count: 11,
  });
  expect(artifact.tests.output).not.toContain("Total: 11");
});

test("refuses an existing baseline branch before running the build", async () => {
  const root = await createRepo(
    'await import("node:fs/promises").then(({ writeFile }) => writeFile("built", "yes"));',
  );
  await execFile("git", ["-C", root, "branch", "copilot/sample"]);

  await expect(
    runBaseline(await baselineOptions(root, "sample")),
  ).rejects.toThrow("Branch already exists: copilot/sample");
  await expect(readFile(join(root, "built"), "utf8")).rejects.toThrow();
});

test("records zero tests when no test script exists", async () => {
  const root = await createRepo('console.log("build passed");');

  const artifact = await runBaseline(await baselineOptions(root, "sample"));

  expect(artifact.tests).toEqual({
    status: "not-run",
    exitCode: null,
    count: 0,
    output: "",
  });
});

test("validates approval and webpart before running any Git commands", async () => {
  const project = await createRepo('console.log("build passed");');
  const unapproved = await baselineOptions(project, "sample", false);

  await expect(runBaseline(unapproved)).rejects.toThrow(
    "Baseline requires an approved plan for the requested webpart.",
  );
  const mismatched = await baselineOptions(project, "another");
  await expect(
    runBaseline({ ...mismatched, webpart: "sample" }),
  ).rejects.toThrow(
    "Baseline requires an approved plan for the requested webpart.",
  );
  expect(
    (await execFile("git", ["-C", project, "branch", "--show-current"])).stdout,
  ).toBe("main\n");
});

test("requires project dependencies before creating the branch", async () => {
  const project = await createRepo('console.log("build passed");');
  await rm(join(project, "node_modules"), { recursive: true });

  await expect(
    runBaseline(await baselineOptions(project, "sample")),
  ).rejects.toThrow("Install dependencies first (npm ci)");
  expect(
    (await execFile("git", ["-C", project, "branch", "--show-current"])).stdout,
  ).toBe("main\n");
  await expect(
    execFile("git", [
      "-C",
      project,
      "show-ref",
      "--verify",
      "refs/heads/copilot/sample",
    ]),
  ).rejects.toThrow();
});

test("uses npx heft build when the project has no build script", async () => {
  const project = await createRepo('console.log("unused");', undefined, null);
  const bin = join(project, "node_modules", ".bin");
  await mkdir(bin);
  const heft = join(bin, "heft");
  await writeFile(
    heft,
    '#!/usr/bin/env node\nconsole.log(process.argv.slice(2).join(" "));',
  );
  await chmod(heft, 0o755);

  const artifact = await runBaseline(await baselineOptions(project, "sample"));

  expect(artifact.build).toMatchObject({ status: "passed", exitCode: 0 });
  expect(artifact.build.output).toContain("build");
});
