import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { approvePlan, assertValidPlan, initializePlan } from "./plan.js";

interface CliOptions {
  command?: string;
  out?: string;
  approvedBy?: string;
}

function usage(): string {
  return "Usage: node plan.mjs <init|validate|approve> --out <dir> [--by <identity>]";
}

function parseArgs(args: string[]): CliOptions {
  const command = args[0];
  if (!command || !["init", "validate", "approve"].includes(command)) {
    throw new Error(usage());
  }
  const options: CliOptions = { command };
  for (let index = 1; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!value || !["--out", "--repo", "--by"].includes(key ?? "")) {
      throw new Error(usage());
    }
    if (key === "--out") {
      if (options.out) throw new Error(usage());
      options.out = value;
    } else if (key === "--by") {
      if (options.approvedBy) throw new Error(usage());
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

export async function runPlanCommand(args: string[]): Promise<void> {
  const options = parseArgs(args);
  const output = resolve(options.out!);
  if (options.command === "init") {
    const [triage, analysis, detect] = await Promise.all([
      readArtifact(output, "triage.json"),
      readArtifact(output, "analysis.json"),
      readArtifact(output, "detect.json"),
    ]);
    const plan = initializePlan(triage, analysis, detect);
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
