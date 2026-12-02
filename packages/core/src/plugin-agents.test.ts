import { readdir, readFile } from "node:fs/promises";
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
  expect(reviewer).toContain('"behaviorChanges": []');
  expect(reviewer).toContain("startLine");
  expect(reviewer).toContain("endLine");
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
