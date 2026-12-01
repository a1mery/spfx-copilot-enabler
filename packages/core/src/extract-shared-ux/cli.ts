import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { extractSharedUx } from "./extract.js";

interface CliOptions {
  repo?: string;
  out?: string;
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (
      !value ||
      !["--repo", "--out"].includes(key ?? "") ||
      (key && key in options)
    ) {
      throw new Error(
        "Usage: node extract-shared-ux.mjs --repo <path> --out <dir>",
      );
    }
    if (key === "--repo") options.repo = value;
    else options.out = value;
  }
  if (!options.repo || !options.out) {
    throw new Error(
      "Usage: node extract-shared-ux.mjs --repo <path> --out <dir>",
    );
  }
  return options;
}

export async function runExtractSharedUxCommand(args: string[]): Promise<void> {
  const options = parseArgs(args);
  await extractSharedUx({ repo: options.repo!, out: options.out! });
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  void runExtractSharedUxCommand(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
