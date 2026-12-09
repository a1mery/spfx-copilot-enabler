import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const agentDirectory = new URL(
  "../../../plugin/com.github.copilot/agents/",
  import.meta.url,
);

test("entry agent follows the full ordered workflow and requires explicit approval", async () => {
  const entry = await readFile(
    new URL("spfx-copilot-enabler.agent.md", agentDirectory),
    "utf8",
  );
  const stages = [
    "## 1. Detect",
    "## 2. Analyze",
    "## 3. Triage",
    "## 4. Plan and explicit approval",
    "## 5. Baseline",
    "## 6. Extract and regression review",
    "## 7. Generate and bounded build loop",
    "## 8. Report",
  ].map((stage) => entry.indexOf(stage));

  expect(stages.every((stage) => stage >= 0)).toBe(true);
  expect(stages).toEqual([...stages].sort((left, right) => left - right));
  expect(entry).toContain("`@triage-reviewer` as a read-only");
  expect(entry).toContain(
    'tools: ["read", "edit", "search", "execute", "agent"]',
  );
  expect(entry).toContain('agents: ["triage-reviewer", "regression-reviewer"]');
  expect(entry).toContain("never silently substitute self-review");
  expect(entry).toContain("do not\nsubstitute self-review");
  expect(entry).toContain("explicit `yes` in chat");
  expect(entry).toContain("Never approve on the user's behalf");
  expect(entry).toContain("`.github/skills/<skill-name>`");
  expect(entry).toContain("`scripts/<script>.mjs`");
  expect(entry).toContain("`@regression-reviewer` as a read-only");
  expect(entry).toMatch(/no more than\s+five build attempts/);
  expect(entry).not.toContain("HttpClientService");
  expect(entry).toContain("refactor: extract shared UX");
  expect(entry).toContain("feat: add Copilot UX component");
  expect(entry).toContain("final-build.json");
});

test("regression reviewer is read-only and returns report-compatible results", async () => {
  const reviewer = await readFile(
    new URL("regression-reviewer.agent.md", agentDirectory),
    "utf8",
  );

  expect(reviewer).toContain('tools: ["read", "search"]');
  expect(reviewer).toMatch(/Do not edit\s+files, run commands/);
  expect(reviewer).toContain('"status": "Passed"');
  expect(reviewer).toContain('"reviewer": "subagent"');
  expect(reviewer).toContain('"behaviorChanges": []');
  expect(reviewer).toContain("startLine");
  expect(reviewer).toContain("endLine");
});

test("triage reviewer identifies its provenance", async () => {
  const reviewer = await readFile(
    new URL("triage-reviewer.agent.md", agentDirectory),
    "utf8",
  );
  expect(reviewer).toContain("`llmReview.reviewer` to `subagent`");
});

test("agent and skill commit commands match and stop on staging errors or staged artifacts", async () => {
  const entry = await readFile(
    new URL("spfx-copilot-enabler.agent.md", agentDirectory),
    "utf8",
  );
  const skills = await Promise.all(
    ["spfx-extract-shared-ux", "spfx-copilot-adapter"].map((skill) =>
      readFile(
        new URL(`../../../plugin/skills/${skill}/SKILL.md`, import.meta.url),
        "utf8",
      ),
    ),
  );
  const instructions = [entry, ...skills];
  const commands = instructions.map((instruction) =>
    [...instruction.matchAll(/^[ \t]*(git add -A -- .*)$/gm)].map(
      (match) => match[1]!,
    ),
  );
  const command = (message: string) =>
    `git add -A -- . && git diff --cached --quiet -- .spfx-copilot/ && git commit -m "${message}"`;
  expect(commands).toEqual([
    [
      command("refactor: extract shared UX"),
      command("feat: add Copilot UX component"),
    ],
    [command("refactor: extract shared UX")],
    [command("feat: add Copilot UX component")],
  ]);
  const guidance =
    "If this command fails, run `git diff --cached --name-only -- .spfx-copilot/`; if it lists files, unstage them and stop.";
  expect(instructions.map((text) => text.split(guidance).length - 1)).toEqual([
    2, 1, 1,
  ]);
  const root = await mkdtemp(join(tmpdir(), "review-stage-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.test");
    await writeFile(join(root, "source.txt"), "initial");
    git("add", "source.txt");
    git("commit", "-qm", "initial");
    for (const command of commands.flat()) {
      const original = git("rev-parse", "HEAD");
      await writeFile(join(root, "source.txt"), `${original}\n`);
      const stagingFailure = spawnSync(
        "sh",
        [
          "-c",
          `git() { [ "$1" = add ] && return 1; command git "$@"; }\n${command}`,
        ],
        { cwd: root, encoding: "utf8" },
      );
      expect(stagingFailure.status).not.toBe(0);
      expect(git("rev-parse", "HEAD")).toBe(original);
      await mkdir(join(root, ".spfx-copilot"), { recursive: true });
      await writeFile(join(root, ".spfx-copilot", "artifact.json"), "{}");
      const stagedArtifact = spawnSync("sh", ["-c", command], {
        cwd: root,
        encoding: "utf8",
      });
      expect(stagedArtifact.status).not.toBe(0);
      expect(git("rev-parse", "HEAD")).toBe(original);
      git("reset", "-q", "--", ".spfx-copilot/artifact.json");
      await writeFile(join(root, ".gitignore"), ".spfx-copilot/\n");
      git("add", "-f", ".spfx-copilot/artifact.json");
      const ignoredStagedArtifact = spawnSync("sh", ["-c", command], {
        cwd: root,
        encoding: "utf8",
      });
      expect(ignoredStagedArtifact.status).not.toBe(0);
      expect(git("rev-parse", "HEAD")).toBe(original);
      git("reset", "-q", "--", ".spfx-copilot/artifact.json");
      git("reset", "-q", "--", ".gitignore");
      await rm(join(root, ".gitignore"));
      await rm(join(root, ".spfx-copilot"), { recursive: true, force: true });
      const success = spawnSync("sh", ["-c", command], {
        cwd: root,
        encoding: "utf8",
      });
      expect(success.status).toBe(0);
      expect(git("rev-parse", "HEAD")).not.toBe(original);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("skill instructions resolve scripts relative to plugin or repository skill folders", async () => {
  const skillDirectory = new URL("../../../plugin/skills/", import.meta.url);
  const entries = await readdir(skillDirectory, { withFileTypes: true });
  const instructions = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) =>
        readFile(new URL(`${entry.name}/SKILL.md`, skillDirectory), "utf8"),
      ),
  );

  expect(instructions.length).toBeGreaterThan(0);
  for (const instruction of instructions) {
    expect(instruction).toContain("`.github/skills/");
    expect(instruction).toContain("node scripts/");
    expect(instruction).not.toContain("plugin/skills/");
  }
});
