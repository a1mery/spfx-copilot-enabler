import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { validateBaseline } from "../schemas.js";
import { runBaseline } from "./baseline.js";

interface CliOptions {
  repo?: string;
  out?: string;
  webpart?: string;
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (
      !value ||
      !["--repo", "--out", "--webpart"].includes(key ?? "") ||
      (key && key in options)
    ) {
      throw new Error(
        "Usage: node baseline.mjs --repo <path> --out <dir> --webpart <alias>",
      );
    }
    if (key === "--repo") options.repo = value;
    else if (key === "--out") options.out = value;
    else options.webpart = value;
  }
  if (!options.repo || !options.out || !options.webpart) {
    throw new Error(
      "Usage: node baseline.mjs --repo <path> --out <dir> --webpart <alias>",
    );
  }
  return options;
}

async function main(): Promise<void> {
  try {
    const options = parseArgs(process.argv.slice(2));
    const artifact = await runBaseline({
      repo: options.repo!,
      webpart: options.webpart!,
    });
    if (!validateBaseline(artifact)) {
      throw new Error("Baseline artifact does not match its schema.");
    }
    const output = resolve(options.out!);
    await mkdir(output, { recursive: true });
    await writeFile(
      resolve(output, "baseline.json"),
      `${JSON.stringify(artifact, null, 2)}\n`,
      "utf8",
    );
    if (
      artifact.build.status === "failed" ||
      artifact.tests.status === "failed"
    ) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

await main();
