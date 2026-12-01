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
import {
  validateAnalysis,
  validateDetect,
  validatePlan,
  validateTriage,
} from "../schemas.js";
import type { AnalysisArtifact } from "../artifact-types/analysis.js";
import type { DetectArtifact } from "../artifact-types/detect.js";
import type { PlanArtifact } from "../artifact-types/plan.js";
import type { TriageArtifact } from "../artifact-types/triage.js";
import {
  createReport,
  renderReport,
  type BaselineResult,
  type ReportInput,
} from "./report.js";

const execFile = promisify(execFileCallback);

interface CliOptions {
  repo?: string;
  out?: string;
}

interface GitContext {
  commits: Commit[];
  diffStat: string;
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

async function getGitContext(repo: string): Promise<GitContext> {
  const log = await git(repo, ["log", "-2", "--format=%H%x09%s"]);
  const commits: Commit[] = [];
  for (const entry of (log ?? "").split("\n").filter(Boolean)) {
    const [hash, ...messageParts] = entry.split("\t");
    if (!hash) continue;
    const files = await git(repo, ["show", "--format=", "--name-only", hash]);
    commits.push({
      hash,
      message: messageParts.join("\t") || "(no commit message)",
      files: (files ?? "").split("\n").filter(Boolean),
    });
  }

  const head = await git(repo, ["rev-parse", "HEAD"]);
  const upstream = await git(repo, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{upstream}",
  ]);
  let base: string | undefined;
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
    if (!head || !candidate || base) continue;
    const candidateHead = await git(repo, ["rev-parse", candidate]);
    if (candidateHead && candidateHead !== head) {
      base = await git(repo, ["merge-base", "HEAD", candidate]);
    }
  }
  if (!base) {
    base =
      (await git(repo, ["rev-parse", "--verify", "HEAD~2"])) ??
      (await git(repo, ["rev-parse", "--verify", "HEAD^"])) ??
      undefined;
  }
  const diffStat = base
    ? ((await git(repo, ["diff", "--stat", `${base}...HEAD`])) ?? "")
    : "";
  return { commits, diffStat };
}

function baselineResult(value: unknown): BaselineResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Input baseline.json must contain an object.");
  }
  const record = value as Record<string, unknown>;
  const status = record.status ?? record.buildStatus;
  if (status !== "Passed" && status !== "Failed" && status !== "Not run") {
    throw new Error(
      'Input baseline.json must have status "Passed", "Failed", or "Not run".',
    );
  }
  const details = record.errors ?? record.details ?? [];
  if (
    !Array.isArray(details) ||
    !details.every((item) => typeof item === "string")
  ) {
    throw new Error("Input baseline.json errors/details must be strings.");
  }
  return { status, details };
}

function regressionCheck(value: unknown): RegressionCheck {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Input regression.json must contain an object.");
  }
  const record = value as Record<string, unknown>;
  if (
    !["Passed", "Failed", "Not run"].includes(String(record.status)) ||
    !Array.isArray(record.behaviorChanges)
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
    baselineInput,
    regressionInput,
    todos,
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
    optionalJson<unknown>(resolve(output, "baseline.json")),
    optionalJson<unknown>(resolve(output, "regression.json")),
    optionalJson<Todo[]>(resolve(output, "todos.json")),
  ]);
  if (todos !== undefined && !Array.isArray(todos)) {
    throw new Error("Input todos.json must contain an array.");
  }
  const gitContext = await getGitContext(repo);
  const baseline =
    baselineInput !== undefined ? baselineResult(baselineInput) : undefined;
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
    ...(regression ? { regressionCheck: regression } : {}),
    ...(todos ? { todos } : {}),
    commits: gitContext.commits,
    branchDiffStat: gitContext.diffStat,
  };
  const report = createReport(input);
  const markdown = renderReport(report, baseline?.details ?? []);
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
