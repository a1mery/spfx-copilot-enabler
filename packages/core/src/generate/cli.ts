import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generateCopilotComponent } from "./generate.js";

export async function runGenerateCommand(args: string[]): Promise<void> {
  const usage =
    "Usage: node generate.mjs --repo <project-path> --out <artifact-dir>";
  if (args.length !== 4) throw new Error(usage);
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!;
    const value = args[i + 1];
    if (!["--repo", "--out"].includes(key) || !value || options.has(key))
      throw new Error(usage);
    options.set(key, value);
  }
  if (!options.has("--repo") || !options.has("--out")) throw new Error(usage);
  const result = await generateCopilotComponent(
    options.get("--repo")!,
    options.get("--out")!,
  );
  for (const [name, version] of Object.entries(result.addedDependencies)) {
    console.log(`Added dependency: ${name}@${version}`);
  }
  if (Object.keys(result.addedDependencies).length)
    console.log(
      "Install the added dependencies and update the lockfile before building.",
    );
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    await runGenerateCommand(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
