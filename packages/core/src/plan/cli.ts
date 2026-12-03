import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  approvePlan,
  assertValidPlan,
  initializePlan,
  type AgentPublisher,
} from "./plan.js";

interface CliOptions {
  command?: string;
  out?: string;
  repo?: string;
  approvedBy?: string;
}

function usage(): string {
  return "Usage: node plan.mjs <init|validate|approve> --out <dir> [--repo <project-path>] [--by <identity>]";
}

function parseArgs(args: string[]): CliOptions {
  const command = args[0];
  if (!command || !["init", "validate", "approve"].includes(command)) {
    throw new Error(usage());
  }
  const options: CliOptions = { command };
  const seen = new Set<string>();
  for (let index = 1; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!value || !["--out", "--repo", "--by"].includes(key ?? "")) {
      throw new Error(usage());
    }
    if (seen.has(key!)) throw new Error(usage());
    seen.add(key!);
    if (key === "--out") {
      options.out = value;
    } else if (key === "--repo") {
      options.repo = value;
    } else if (key === "--by") {
      options.approvedBy = value;
    }
  }
  if (!options.out || (command === "approve" && !options.approvedBy)) {
    throw new Error(usage());
  }
  if (command !== "approve" && options.approvedBy) {
    throw new Error(usage());
  }
  return options;
}

async function readArtifact(output: string, name: string): Promise<unknown> {
  return JSON.parse(await readFile(resolve(output, name), "utf8")) as unknown;
}

async function publisherFromRepo(repo?: string): Promise<AgentPublisher> {
  const publisher: AgentPublisher = {
    name: "",
    websiteUrl: "",
    privacyUrl: "",
    termsOfUseUrl: "",
  };
  if (!repo) return publisher;
  let value: unknown;
  try {
    value = JSON.parse(
      await readFile(resolve(repo, "config/package-solution.json"), "utf8"),
    ) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return publisher;
    throw error;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return publisher;
  }
  const solution = (value as Record<string, unknown>).solution;
  if (
    typeof solution !== "object" ||
    solution === null ||
    Array.isArray(solution)
  ) {
    return publisher;
  }
  const developer = (solution as Record<string, unknown>).developer;
  if (
    typeof developer !== "object" ||
    developer === null ||
    Array.isArray(developer)
  ) {
    return publisher;
  }
  for (const key of Object.keys(publisher) as (keyof AgentPublisher)[]) {
    const candidate = (developer as Record<string, unknown>)[key];
    if (typeof candidate === "string") publisher[key] = candidate;
  }
  return publisher;
}

export async function runPlanCommand(args: string[]): Promise<void> {
  const options = parseArgs(args);
  const output = resolve(options.out!);
  if (options.command === "init") {
    const [triage, analysis, detect] = await Promise.all([
      readArtifact(output, "triage.json"),
      readArtifact(output, "analysis.json"),
      readArtifact(output, "detect.json"),
    ]);
    const publisher = await publisherFromRepo(options.repo);
    const plan = initializePlan(triage, analysis, detect, publisher);
    await mkdir(output, { recursive: true });
    await writeFile(
      resolve(output, "plan.json"),
      `${JSON.stringify(plan, null, 2)}\n`,
      "utf8",
    );
    return;
  }

  const [plan, triage, analysis, detect] = await Promise.all([
    readArtifact(output, "plan.json"),
    readArtifact(output, "triage.json"),
    readArtifact(output, "analysis.json"),
    readArtifact(output, "detect.json"),
  ]);
  if (options.command === "validate") {
    assertValidPlan(plan, triage, analysis, detect);
    return;
  }

  const approved = approvePlan(
    plan,
    triage,
    analysis,
    detect,
    options.approvedBy!,
  );
  await writeFile(
    resolve(output, "plan.json"),
    `${JSON.stringify(approved, null, 2)}\n`,
    "utf8",
  );
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    await runPlanCommand(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
