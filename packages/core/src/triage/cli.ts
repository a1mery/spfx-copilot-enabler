import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { validateAnalysis } from "../schemas.js";
import { triageAnalysis } from "./triage.js";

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
      throw new Error("Usage: node triage.mjs --repo <path> --out <dir>");
    }
    if (key === "--repo") options.repo = value;
    else options.out = value;
  }
  if (!options.repo || !options.out) {
    throw new Error("Usage: node triage.mjs --repo <path> --out <dir>");
  }
  return options;
}

async function main(): Promise<void> {
  try {
    const options = parseArgs(process.argv.slice(2));
    const output = resolve(options.out!);
    const parsed: unknown = JSON.parse(
      await readFile(resolve(output, "analysis.json"), "utf8"),
    );
    if (!validateAnalysis(parsed)) {
      throw new Error("Input analysis artifact does not match its schema.");
    }
    const artifact = triageAnalysis(parsed);
    await mkdir(output, { recursive: true });
    await writeFile(
      resolve(output, "triage.json"),
      `${JSON.stringify(artifact, null, 2)}\n`,
      "utf8",
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

await main();
