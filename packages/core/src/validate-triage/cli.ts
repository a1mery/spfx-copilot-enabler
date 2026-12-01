import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { assertReviewedTriage } from "./validate.js";

interface CliOptions {
  repo?: string;
  out?: string;
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!value || !["--repo", "--out"].includes(key ?? "")) {
      throw new Error(
        "Usage: node validate-triage.mjs --repo <path> --out <dir>",
      );
    }
    if (key === "--repo") options.repo = value;
    else options.out = value;
  }
  if (!options.repo || !options.out) {
    throw new Error(
      "Usage: node validate-triage.mjs --repo <path> --out <dir>",
    );
  }
  return options;
}

async function main(): Promise<void> {
  try {
    const options = parseArgs(process.argv.slice(2));
    const output = resolve(options.out!);
    const analysis: unknown = JSON.parse(
      await readFile(resolve(output, "analysis.json"), "utf8"),
    );
    const reviewed: unknown = JSON.parse(
      await readFile(resolve(output, "triage.json"), "utf8"),
    );
    assertReviewedTriage(analysis, reviewed);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

await main();
