import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";

const root = resolve(".");
const script = join(root, "scripts/export-skills.mjs");
const fixtures = [];

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "spfx-export-"));
  fixtures.push(dir);
  return dir;
}

async function files(dir) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === ".gitkeep") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await files(path)));
    else result.push(path);
  }
  return result.sort();
}

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

test("exports exactly the portable skills, agents and working branch hook", async () => {
  const target = await fixture();
  execFileSync("git", ["init", "--quiet", "--initial-branch=main"], {
    cwd: target,
  });
  execFileSync(process.execPath, [script, target]);
  for (const [source, destination] of [
    ["plugin/skills", ".github/skills"],
    ["plugin/com.github.copilot/agents", ".github/agents"],
  ]) {
    const sourceDir = join(root, source);
    const destDir = join(target, destination);
    const sourceFiles = await files(sourceDir);
    expect(
      (await files(destDir)).map((path) => relative(destDir, path)),
    ).toEqual(sourceFiles.map((path) => relative(sourceDir, path)));
    for (const path of sourceFiles) {
      const digest = (data) => createHash("sha256").update(data).digest("hex");
      expect(
        digest(await readFile(join(destDir, relative(sourceDir, path)))),
      ).toBe(digest(await readFile(path)));
    }
  }
  const hookDir = join(target, ".github/hooks");
  expect((await readdir(hookDir)).sort()).toEqual([
    "branch-guard.mjs",
    "spfx-copilot-enabler.json",
  ]);
  const config = JSON.parse(
    await readFile(join(hookDir, "spfx-copilot-enabler.json"), "utf8"),
  );
  const hook = config.hooks.preToolUse[0];
  const result = spawnSync(hook.command, {
    cwd: target,
    shell: true,
    encoding: "utf8",
    input: JSON.stringify({
      toolName: "edit",
      toolArgs: { path: "src/App.tsx" },
      cwd: target,
    }),
  });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).permissionDecision).toBe("deny");
});

test("refuses collisions without overwriting existing files", async () => {
  const target = await fixture();
  await mkdir(join(target, ".github/hooks"), { recursive: true });
  const existing = join(target, ".github/hooks/branch-guard.mjs");
  await writeFile(existing, "keep");
  const result = spawnSync(process.execPath, [script, target], {
    encoding: "utf8",
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Destination already exists");
  expect(await readFile(existing, "utf8")).toBe("keep");
  expect(await readdir(join(target, ".github"))).toEqual(["hooks"]);
});

test("rejects missing arguments and non-existent targets", async () => {
  for (const args of [[], [join(await fixture(), "missing")], [".", "extra"]]) {
    expect(spawnSync(process.execPath, [script, ...args]).status).not.toBe(0);
  }
});

test("refuses symlinked destination directories", async () => {
  const target = await fixture();
  const other = await fixture();
  await symlink(other, join(target, ".github"), "dir");
  const result = spawnSync(process.execPath, [script, target], {
    encoding: "utf8",
  });
  expect(result.status).not.toBe(0);
  expect(await readdir(other)).toEqual([]);
});
