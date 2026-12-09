import { execFile as execFileCallback } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  Commit,
  RegressionCheck,
  Todo,
} from "../artifact-types/report.js";
import type { BaselineArtifact } from "../artifact-types/baseline.js";
import {
  validateAnalysis,
  validateBaseline,
  validateDetect,
  validatePlan,
  validateReportWarnings,
  validateTriage,
} from "../schemas.js";
import type { AnalysisArtifact } from "../artifact-types/analysis.js";
import type { DetectArtifact } from "../artifact-types/detect.js";
import type { PlanArtifact } from "../artifact-types/plan.js";
import type { TriageArtifact } from "../artifact-types/triage.js";
import { createReport, renderReport, type ReportInput } from "./report.js";

const execFile = promisify(execFileCallback);

interface CliOptions {
  repo?: string;
  out?: string;
}

interface GitContext {
  commits: Commit[];
  diffStat: string;
  warning?: string;
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!value || !["--repo", "--out"].includes(key ?? "")) {
      throw new Error("Usage: node report.mjs --repo <path> --out <dir>");
    }
    if (key === "--repo") options.repo = value;
    else options.out = value;
  }
  if (!options.repo || !options.out) {
    throw new Error("Usage: node report.mjs --repo <path> --out <dir>");
  }
  return options;
}

async function optionalJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function requiredArtifact<T>(
  path: string,
  validate: (value: unknown) => value is T,
): Promise<T | undefined> {
  const artifact = await optionalJson<unknown>(path);
  if (artifact === undefined) return undefined;
  if (!validate(artifact)) {
    throw new Error(`Input artifact ${path} does not match its schema.`);
  }
  return artifact;
}

async function git(repo: string, args: string[]): Promise<string | undefined> {
  try {
    const result = await execFile("git", args, {
      cwd: repo,
      maxBuffer: 1024 * 1024,
    });
    return result.stdout.trimEnd();
  } catch {
    return undefined;
  }
}

async function getGitContext(
  repo: string,
  baseline?: BaselineArtifact,
): Promise<GitContext> {
  const head = await git(repo, ["rev-parse", "HEAD"]);
  let branchBase = baseline?.baseCommit;
  let warning: string | undefined;
  if (branchBase) {
    const ancestor = await git(repo, [
      "merge-base",
      "--is-ancestor",
      branchBase,
      "HEAD",
    ]);
    if (ancestor === undefined) {
      throw new Error(
        `Baseline commit ${branchBase} is unavailable or not an ancestor of HEAD.`,
      );
    }
  } else {
    const upstream = await git(repo, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      "@{upstream}",
    ]);
    const defaultBranch = await git(repo, [
      "symbolic-ref",
      "--quiet",
      "--short",
      "refs/remotes/origin/HEAD",
    ]);
    for (const candidate of [
      upstream,
      defaultBranch,
      "origin/main",
      "origin/master",
      "main",
      "master",
    ]) {
      if (!head || !candidate || branchBase) continue;
      const candidateHead = await git(repo, ["rev-parse", candidate]);
      if (candidateHead && candidateHead !== head) {
        branchBase = await git(repo, ["merge-base", "HEAD", candidate]);
      }
    }
  }
  let diffBase = branchBase;
  if (!baseline?.baseCommit && !diffBase) {
    diffBase =
      (await git(repo, ["rev-parse", "--verify", "HEAD~2"])) ??
      (await git(repo, ["rev-parse", "--verify", "HEAD^"])) ??
      undefined;
  }
  if (!baseline?.baseCommit) {
    warning = branchBase
      ? `Baseline commit missing; branch diff and commit list use merge-base ${branchBase}.`
      : `Baseline commit missing and merge-base unavailable; branch diff ${
          diffBase ? `uses ${diffBase}` : "is unavailable"
        }, and the commit list is limited to the last two commits.`;
  }
  const diffStat = diffBase
    ? ((await git(repo, ["diff", "--stat", `${diffBase}...HEAD`])) ?? "")
    : "";
  const log = branchBase
    ? await git(repo, ["log", `${branchBase}..HEAD`, "--format=%H%x09%s"])
    : await git(repo, ["log", "-2", "--format=%H%x09%s"]);
  const commits: Commit[] = [];
  for (const entry of (log ?? "").split("\n").filter(Boolean)) {
    const [hash, ...messageParts] = entry.split("\t");
    const message = messageParts.join("\t") || "(no commit message)";
    if (
      !hash ||
      (!/extract shared ux/i.test(message) &&
        !/add copilot ux component/i.test(message))
    ) {
      continue;
    }
    const changes = await git(repo, [
      "diff",
      "--name-status",
      "-M",
      `${hash}^`,
      hash,
      "--",
    ]);
    commits.push({
      hash,
      message,
      files: (changes ?? "")
        .split("\n")
        .filter(Boolean)
        .map((change) => {
          const [status, ...paths] = change.split("\t");
          if (status?.startsWith("R") && paths.length === 2) {
            return `${status} ${paths[0]} → ${paths[1]}`;
          }
          return `${status ?? "?"} ${paths[0] ?? change}`;
        }),
    });
  }
  return { commits, diffStat, ...(warning ? { warning } : {}) };
}

function finalBuildResult(value: unknown): BaselineArtifact["build"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Input final-build.json must contain an object.");
  }
  const record = value as Record<string, unknown>;
  if (
    (record.status !== "passed" && record.status !== "failed") ||
    !Number.isInteger(record.exitCode) ||
    typeof record.output !== "string" ||
    (record.status === "passed" && record.exitCode !== 0) ||
    (record.status === "failed" && record.exitCode === 0)
  ) {
    throw new Error(
      'Input final-build.json must contain status "passed" or "failed", an integer exitCode, and output.',
    );
  }
  return {
    status: record.status,
    exitCode: record.exitCode as number,
    output: record.output,
  };
}

function regressionCheck(value: unknown): RegressionCheck {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Input regression.json must contain an object.");
  }
  const record = value as Record<string, unknown>;
  if (
    !["Passed", "Failed", "Not run"].includes(String(record.status)) ||
    !Array.isArray(record.behaviorChanges) ||
    (record.scope !== undefined &&
      !["extraction", "full-branch"].includes(String(record.scope)))
  ) {
    throw new Error("Input regression.json has an invalid regression check.");
  }
  return value as RegressionCheck;
}

export async function generateReport(
  repoPath: string,
  outputPath: string,
): Promise<void> {
  const repo = resolve(repoPath);
  const output = resolve(outputPath);
  const [
    detect,
    analysis,
    triage,
    plan,
    baseline,
    regressionInput,
    todos,
    finalBuildInput,
    warnings,
  ] = await Promise.all([
    requiredArtifact<DetectArtifact>(
      resolve(output, "detect.json"),
      validateDetect,
    ),
    requiredArtifact<AnalysisArtifact>(
      resolve(output, "analysis.json"),
      validateAnalysis,
    ),
    requiredArtifact<TriageArtifact>(
      resolve(output, "triage.json"),
      validateTriage,
    ),
    requiredArtifact<PlanArtifact>(resolve(output, "plan.json"), validatePlan),
    requiredArtifact<BaselineArtifact>(
      resolve(output, "baseline.json"),
      validateBaseline,
    ),
    optionalJson<unknown>(resolve(output, "regression.json")),
    optionalJson<Todo[]>(resolve(output, "todos.json")),
    optionalJson<unknown>(resolve(output, "final-build.json")),
    optionalJson<unknown>(resolve(output, "publisher-warnings.json")),
  ]);
  if (todos !== undefined && !Array.isArray(todos)) {
    throw new Error("Input todos.json must contain an array.");
  }
  if (warnings !== undefined && !validateReportWarnings(warnings)) {
    throw new Error(
      "Input publisher-warnings.json does not match the report schema.",
    );
  }
  const gitContext = await getGitContext(repo, baseline);
  const finalBuild =
    finalBuildInput !== undefined
      ? finalBuildResult(finalBuildInput)
      : undefined;
  const regression =
    regressionInput !== undefined
      ? regressionCheck(regressionInput)
      : undefined;
  const input: ReportInput = {
    ...(detect ? { detect } : {}),
    ...(analysis ? { analysis } : {}),
    ...(triage ? { triage } : {}),
    ...(plan ? { plan } : {}),
    ...(baseline ? { baseline } : {}),
    ...(finalBuild ? { finalBuild } : {}),
    ...(regression ? { regressionCheck: regression } : {}),
    ...(todos ? { todos } : {}),
    ...(warnings || gitContext.warning
      ? {
          warnings: [
            ...(warnings ?? []),
            ...(gitContext.warning ? [gitContext.warning] : []),
          ],
        }
      : {}),
    commits: gitContext.commits,
    branchDiffStat: gitContext.diffStat,
  };
  const report = createReport(input);
  const buildDetails = finalBuild
    ? [finalBuild.output]
    : baseline
      ? [baseline.build.output, baseline.tests.output].filter(Boolean)
      : [];
  const markdown = renderReport(report, buildDetails);
  await mkdir(output, { recursive: true });
  await Promise.all([
    writeFile(
      resolve(output, "report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    ),
    writeFile(resolve(output, "report.md"), markdown, "utf8"),
  ]);
}

async function main(): Promise<void> {
  try {
    const options = parseArgs(process.argv.slice(2));
    await generateReport(options.repo!, options.out!);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  await main();
}
