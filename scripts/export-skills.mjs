import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function files(dir) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === ".gitkeep") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await files(path)));
    else if (entry.isFile()) result.push(path);
    else throw new Error(`Unsupported source: ${path}`);
  }
  return result;
}

async function ensureAvailable(target, path) {
  const parts = relative(target, path).split(/[\\/]/);
  let current = target;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (index === parts.length - 1 || !info.isDirectory()) {
        throw new Error(
          `Destination already exists or is not a directory: ${current}`,
        );
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

async function main() {
  if (process.argv.length !== 3) {
    throw new Error("Usage: npm run export-skills -- <target-repo>");
  }
  const target = resolve(process.argv[2]);
  if (!(await stat(target)).isDirectory())
    throw new Error("Target must be a directory");
  const skills = join(root, "plugin/skills");
  const agents = join(root, "plugin/com.github.copilot/agents");
  const copies = [
    ...(await files(skills)).map((path) => [
      path,
      join(target, ".github/skills", relative(skills, path)),
    ]),
    ...(await files(agents)).map((path) => [
      path,
      join(target, ".github/agents", relative(agents, path)),
    ]),
    [
      join(root, "plugin/com.github.copilot/hooks/branch-guard.mjs"),
      join(target, ".github/hooks/branch-guard.mjs"),
    ],
    [
      join(root, "scripts/exported-hooks.json"),
      join(target, ".github/hooks/spfx-copilot-enabler.json"),
    ],
  ];
  for (const [, destination] of copies)
    await ensureAvailable(target, destination);
  for (const [source, destination] of copies) {
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination, constants.COPYFILE_EXCL);
  }
  console.log(`Exported ${copies.length} files to ${join(target, ".github")}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
