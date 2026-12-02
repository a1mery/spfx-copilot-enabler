import { execFile as execFileCallback } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import type { PlanArtifact } from "./artifact-types/plan.js";
import { analyzeProject } from "./analyze/analyze.js";
import { runBaseline } from "./baseline/baseline.js";
import { detectProject } from "./detect/detect.js";
import { extractSharedUx } from "./extract-shared-ux/extract.js";
import { planApprovalHash } from "./plan/plan.js";
import { triageAnalysis } from "./triage/triage.js";

const execFile = promisify(execFileCallback);
const corpus = fileURLToPath(
  new URL("../../../corpus/cta-button/", import.meta.url),
);
const approvedPlanFixture = fileURLToPath(
  new URL(
    "../../../corpus/webpart-only-good/expected/plan.json",
    import.meta.url,
  ),
);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("artifacts survive detect and baseline without entering the extraction commit", async () => {
  const repo = await mkdtemp(join(tmpdir(), "spfx-artifacts-workflow-"));
  temporaryRoots.push(repo);
  await cp(corpus, repo, { recursive: true });

  const packagePath = join(repo, "package.json");
  const packageJson = JSON.parse(await readFile(packagePath, "utf8")) as {
    scripts?: Record<string, string>;
  };
  packageJson.scripts ??= {};
  packageJson.scripts.build = "node build.mjs";
  await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
  await writeFile(join(repo, "build.mjs"), 'console.log("Build passed.");\n');

  await execFile("git", ["init", "--quiet", "--initial-branch=main", repo]);
  await execFile("git", ["-C", repo, "config", "user.name", "Workflow tests"]);
  await execFile("git", [
    "-C",
    repo,
    "config",
    "user.email",
    "workflow-tests@example.invalid",
  ]);
  await execFile("git", ["-C", repo, "add", "-A"]);
  await execFile("git", ["-C", repo, "commit", "--quiet", "-m", "fixture"]);
  await mkdir(join(repo, "node_modules"));

  const detected = await detectProject({ repo });
  const analysis = await analyzeProject({ repo });
  const triage = triageAnalysis(analysis);
  const approvedPlan = JSON.parse(
    await readFile(approvedPlanFixture, "utf8"),
  ) as PlanArtifact;
  approvedPlan.webpart = analysis.webpart;
  approvedPlan.filesToMoveToShared = analysis.uxFiles
    .map(({ path }) => path)
    .filter((path) => !path.startsWith("src/shared/"));
  approvedPlan.approvalHash = planApprovalHash(approvedPlan);

  const out = join(repo, ".spfx-copilot");
  await mkdir(out);
  await Promise.all(
    Object.entries({
      "detect.json": detected,
      "analysis.json": analysis,
      "triage.json": triage,
      "plan.json": approvedPlan,
    }).map(([name, value]) =>
      writeFile(join(out, name), `${JSON.stringify(value, null, 2)}\n`),
    ),
  );

  const baseline = await runBaseline({
    repo,
    out,
    webpart: detected.selectedWebpart!,
  });
  expect(baseline.build.status).toBe("passed");
  await expect(readFile(join(out, "baseline.json"), "utf8")).resolves.toContain(
    '"status": "passed"',
  );

  await extractSharedUx({ repo, out });
  await writeFile(join(out, "final-build.json"), "{}\n");
  await execFile("git", ["-C", repo, "add", "-A"]);
  await execFile("git", [
    "-C",
    repo,
    "commit",
    "--quiet",
    "-m",
    "refactor: extract shared UX",
  ]);

  const committedPaths = (
    await execFile("git", [
      "-C",
      repo,
      "show",
      "--format=",
      "--name-only",
      "HEAD",
    ])
  ).stdout
    .split(/\r?\n/)
    .filter(Boolean);
  expect(committedPaths.some((path) => path.startsWith(".spfx-copilot/"))).toBe(
    false,
  );
  await expect(
    execFile("git", ["-C", repo, "status", "--porcelain"]),
  ).resolves.toMatchObject({ stdout: "" });
});
