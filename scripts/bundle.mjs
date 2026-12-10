import { build } from "esbuild";
import { readdir, readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

export const STEP_SKILLS = {
  detect: "spfx-analyze",
  analyze: "spfx-analyze",
  triage: "spfx-triage",
  "validate-triage": "spfx-triage",
  plan: "spfx-plan",
  "extract-shared-ux": "spfx-extract-shared-ux",
  generate: "spfx-copilot-adapter",
  "declarative-agent": "spfx-copilot-adapter",
  report: "spfx-report",
  baseline: "spfx-baseline",
};

async function entries(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function committedBundles(root) {
  const paths = [];
  const skills = "plugin/skills";
  for (const skill of await entries(join(root, skills))) {
    if (!skill.isDirectory()) continue;
    const scripts = `${skills}/${skill.name}/scripts`;
    for (const file of await entries(join(root, scripts))) {
      if (file.isFile() && file.name.endsWith(".mjs")) {
        paths.push(`${scripts}/${file.name}`);
      }
    }
  }
  return paths.sort();
}

export async function bundleSteps({ root, check = false }) {
  const expected = new Map();
  const source = join(root, "packages/core/src");
  const steps = (await entries(source)).sort((a, b) =>
    a.name.localeCompare(b.name, "en"),
  );
  for (const step of steps) {
    if (!step.isDirectory()) continue;
    const files = await entries(join(source, step.name));
    if (!files.some((file) => file.isFile() && file.name === "cli.ts"))
      continue;
    const skill = Object.hasOwn(STEP_SKILLS, step.name)
      ? STEP_SKILLS[step.name]
      : undefined;
    if (!skill) throw new Error(`No skill mapping for step: ${step.name}`);
    const output = `plugin/skills/${skill}/scripts/${step.name}.mjs`;
    const result = await build({
      absWorkingDir: root,
      entryPoints: [`packages/core/src/${step.name}/cli.ts`],
      outfile: output,
      bundle: true,
      packages: "bundle",
      platform: "node",
      target: "node22",
      format: "esm",
      minify: ["analyze", "extract-shared-ux", "generate", "report"].includes(
        step.name,
      ),
      charset: "utf8",
      legalComments: "inline",
      banner: {
        js: [
          'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
          ...(["analyze", "extract-shared-ux", "generate", "report"].includes(
            step.name,
          )
            ? [
                'import { fileURLToPath as __fileURLToPath } from "node:url"; import { dirname as __dirnameOf } from "node:path"; const __filename = __fileURLToPath(import.meta.url); const __dirname = __dirnameOf(__filename);',
              ]
            : []),
        ].join(" "),
      },
      write: false,
    });
    expected.set(output, result.outputFiles[0].contents);
  }

  const existing = await committedBundles(root);
  const differences = [];
  for (const path of new Set([...expected.keys(), ...existing])) {
    const generated = expected.get(path);
    let committed;
    try {
      committed = await readFile(join(root, path));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!generated || !committed || !committed.equals(generated)) {
      differences.push(path);
    }
  }
  if (check) {
    if (differences.length) {
      throw new Error(
        `Bundles are out of date:\n${differences.sort().join("\n")}`,
      );
    }
    return;
  }
  for (const path of existing) {
    if (!expected.has(path)) await rm(join(root, path));
  }
  for (const [path, contents] of expected) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.error("Usage: node scripts/bundle.mjs [--check]");
    process.exitCode = 1;
  } else {
    try {
      await bundleSteps({
        root: fileURLToPath(new URL("../", import.meta.url)),
        check: args[0] === "--check",
      });
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
