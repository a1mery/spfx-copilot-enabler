import { expect, test } from "vitest";
import { decideBranchGuard } from "../plugin/com.github.copilot/hooks/branch-guard.mjs";

const cwd = "/workspace/repo";
const decide = (toolName, toolArgs, branch) =>
  decideBranchGuard({ toolName, toolArgs, branch, cwd });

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

test("allows analysis artifact writes on any branch", () => {
  expect(
    decide("create", { path: ".spfx-copilot/analysis.json" }, "main"),
  ).toBeNull();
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
