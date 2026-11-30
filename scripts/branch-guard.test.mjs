import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { decideBranchGuard } from "../plugin/com.github.copilot/hooks/branch-guard.mjs";

const cwd = "/workspace/repo";
const hookPath = join(
  process.cwd(),
  "plugin/com.github.copilot/hooks/branch-guard.mjs",
);
const decide = (toolName, toolArgs, branch) =>
  decideBranchGuard({ toolName, toolArgs, branch, cwd });

async function runHookWithEvent(event) {
  const root = await mkdtemp(join(tmpdir(), "spfx-guard-event-"));
  try {
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], {
      cwd: root,
    });
    const result = spawnSync(process.execPath, [hookPath], {
      cwd: root,
      encoding: "utf8",
      input: JSON.stringify({ ...event, cwd: root }),
    });
    return {
      result,
      cleanup: () => rm(root, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

test("allows edits on copilot branches", () => {
  expect(decide("edit", { path: "src/App.tsx" }, "copilot/example")).toBeNull();
});

test("denies edits on other branches with an explanation", () => {
  expect(decide("edit", { path: "src/App.tsx" }, "main")).toEqual({
    permissionDecision: "deny",
    permissionDecisionReason: expect.stringContaining(
      'current branch "main" does not start with "copilot/"',
    ),
  });
});

test.each([
  "replace_string_in_file",
  "multi_replace_string_in_file",
  "create_file",
  "insert_edit_into_file",
])("blocks VS Code edit tool %s outside a copilot branch", (toolName) => {
  expect(decide(toolName, { path: "src/App.tsx" }, "main")).toMatchObject({
    permissionDecision: "deny",
  });
});

test("blocks unknown tool names that indicate a file edit", () => {
  expect(
    decide("custom_rename_resource", { path: "src/App.tsx" }, "main"),
  ).toMatchObject({ permissionDecision: "deny" });
});

test("allows analysis artifact writes on any branch", () => {
  expect(
    decide("create", { path: ".spfx-copilot/analysis.json" }, "main"),
  ).toBeNull();
});

test("parses stringified tool arguments before checking artifact paths", () => {
  expect(
    decide("create_file", '{"path":".spfx-copilot/analysis.json"}', "main"),
  ).toBeNull();
});

test("checks nested replacement targets for the artifact exception", () => {
  expect(
    decide(
      "multi_replace_string_in_file",
      { replacements: [{ filePath: ".spfx-copilot/analysis.json" }] },
      "main",
    ),
  ).toBeNull();
});

test("denies malformed stringified tool arguments", () => {
  expect(decide("editFiles", "{not-json", "main")).toMatchObject({
    permissionDecision: "deny",
  });
});

test("does not allow a mixed artifact and source edit on another branch", () => {
  expect(
    decide(
      "editFiles",
      { files: [".spfx-copilot/analysis.json", "src/App.tsx"] },
      "main",
    ),
  ).toMatchObject({ permissionDecision: "deny" });
});

test("does not allow paths that escape the artifact directory", () => {
  expect(
    decide("edit", { path: ".spfx-copilot/../src/App.tsx" }, "main"),
  ).toMatchObject({ permissionDecision: "deny" });
});

test("leaves non-edit tools unaffected", () => {
  expect(decide("read_file", { path: "src/App.tsx" }, "main")).toBeNull();
});

test("denies edits when the branch is detached", () => {
  expect(
    decide("apply_patch", { input: "*** Update File: src/App.tsx" }, ""),
  ).toMatchObject({ permissionDecision: "deny" });
});

test("appends the raw hook event when debug logging is enabled", async () => {
  const root = await mkdtemp(join(tmpdir(), "spfx-guard-"));
  const logPath = join(root, "events.jsonl");
  const rawEvent =
    '{"toolName":"edit","toolArgs":{"path":"src/App.tsx"},"cwd":"/workspace/repo"}';

  try {
    const result = spawnSync(process.execPath, [hookPath], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, SPFX_GUARD_LOG: logPath },
      input: rawEvent,
    });

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      permissionDecision: "deny",
    });
    expect(await readFile(logPath, "utf8")).toBe(`${rawEvent}\n`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reads snake_case VS Code tool payloads", async () => {
  const { result, cleanup } = await runHookWithEvent({
    tool_name: "edit",
    tool_input: '{"path":"src/App.tsx"}',
  });

  try {
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining(
        'current branch "main" does not start with "copilot/"',
      ),
    });
  } finally {
    await cleanup();
  }
});

test("denies events without a tool name", async () => {
  const { result, cleanup } = await runHookWithEvent({
    tool_input: { path: "src/App.tsx" },
  });

  try {
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      permissionDecision: "deny",
      permissionDecisionReason:
        "The branch guard could not identify the tool name, so the file edit was blocked.",
    });
  } finally {
    await cleanup();
  }
});
