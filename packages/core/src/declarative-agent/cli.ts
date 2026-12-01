import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generateDeclarativeAgent } from "./declarative-agent.js";

interface CliOptions {
  repo?: string;
  out?: string;
}

function usage(): string {
  return "Usage: node declarative-agent.mjs --repo <project-path> --out <artifact-dir>";
}

function parseArgs(args: string[]): CliOptions {
  if (args.length !== 4) throw new Error(usage());
  const options: CliOptions = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!value || !["--repo", "--out"].includes(key ?? "")) {
      throw new Error(usage());
    }
    if (key === "--repo") {
      if (options.repo) throw new Error(usage());
      options.repo = value;
    } else {
      if (options.out) throw new Error(usage());
      options.out = value;
    }
  }
  if (!options.repo || !options.out) throw new Error(usage());
  return options;
}

export async function runDeclarativeAgentCommand(
  args: string[],
): Promise<void> {
  const options = parseArgs(args);
  await generateDeclarativeAgent(options.repo!, options.out!);
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    await runDeclarativeAgentCommand(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
