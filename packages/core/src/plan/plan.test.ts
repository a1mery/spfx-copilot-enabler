import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { AnalysisArtifact, Evidence } from "../artifact-types/analysis.js";
import type { DetectArtifact } from "../artifact-types/detect.js";
import type { PlanArtifact } from "../artifact-types/plan.js";
import type { TriageArtifact } from "../artifact-types/triage.js";
import { validatePlan } from "../schemas.js";
import { runPlanCommand } from "./cli.js";
import { approvePlan, assertValidPlan, initializePlan } from "./plan.js";

const evidence: [Evidence, ...Evidence[]] = [
  {
    file: "src/webparts/sample/SampleWebPart.manifest.json",
    startLine: 1,
    endLine: 1,
  },
];

const analysis: AnalysisArtifact = {
  schemaVersion: "1.0.0",
  webpart: "SampleWebPart",
  properties: [
    {
      name: "title",
      type: "string",
      control: "text",
      label: "Title",
      options: [],
      default: "Sample",
      unresolved: [],
      evidence,
    },
  ],
  dataAccess: [],
  apiPermissions: [],
  interactivity: [],
  hostCoupling: [],
  uxFiles: [
    {
      path: "src/webparts/sample/components/App.tsx",
      role: "component",
      evidence,
    },
  ],
  hostFiles: [],
  layeredComponents: [],
  metrics: {
    files: 1,
    lines: 1,
    components: 1,
    thirdPartyDependencies: [],
  },
};

const detect: DetectArtifact = {
  schemaVersion: "1.0.0",
  project: "sample",
  spfxVersion: "1.24.2",
  reactVersion: "18.3.1",
  fluentUiVersion: null,
  pnpjsVersion: null,
  selectedWebpart: "SampleWebPart",
  components: [
    {
      alias: "SampleWebPart",
      name: "Sample",
      type: "WebPart",
      evidence,
    },
    {
      alias: "other",
      name: "Other",
      type: "WebPart",
      evidence: [
        {
          file: "src/webparts/other/Other.manifest.json",
          startLine: 1,
          endLine: 1,
        },
      ],
    },
  ],
  teamsHosts: [
    { host: "TeamsTab", evidence },
    {
      host: "TeamsPersonalApp",
      evidence: [
        {
          file: "src/webparts/other/Other.manifest.json",
          startLine: 1,
          endLine: 1,
        },
      ],
    },
  ],
  copilotComponents: [],
};

function triage(
  verdict: TriageArtifact["verdict"] = "Add Copilot UX",
): TriageArtifact {
  return {
    schemaVersion: "1.0.0",
    webpart: "SampleWebPart",
    rubricVersion: "v1",
    score: verdict === "Don't add" ? 5 : 80,
    effort: "Low",
    verdict,
    reasons: [
      {
        signal: "Data access",
        points: 15,
        description: "Reads business data.",
        evidence,
      },
    ],
    llmReview: null,
    tools:
      verdict === "Don't add"
        ? []
        : [
            {
              name: "getSample",
              description: "Get the sample data.",
              inputSchema: {
                type: "object",
                properties: { title: { type: "string" } },
              },
              displayModes: ["inline"],
            },
          ],
    propertyMapping: [
      {
        property: "title",
        category: verdict === "Don't add" ? "webpartOnly" : "toolInput",
        mapping:
          verdict === "Don't add"
            ? "Keep the title only in SharePoint."
            : "Pass the title to the tool.",
        evidence,
      },
    ],
  };
}

function createPlan(verdict?: TriageArtifact["verdict"]): PlanArtifact {
  return initializePlan(triage(verdict), analysis, detect);
}

test("initializes an unapproved plan from triage and selected artifacts", () => {
  const plan = createPlan();

  expect(plan).toMatchObject({
    webpart: "SampleWebPart",
    verdict: "Add Copilot UX",
    tools: triage().tools,
    propertyMapping: triage().propertyMapping,
    approved: false,
    teamsHostsToRemove: ["TeamsTab"],
    filesToMoveToShared: ["src/webparts/sample/components/App.tsx"],
  });
  expect(validatePlan(plan)).toBe(true);
  expect(() => assertValidPlan(plan, triage(), analysis, detect)).not.toThrow();
});

test("rejects a detected selection without a matching webpart component", () => {
  expect(() =>
    initializePlan(triage(), analysis, {
      ...detect,
      selectedWebpart: "missing",
    }),
  ).toThrow("Detect artifact has no component matching its selection.");
});

test("rejects triage and analysis artifacts for another selected webpart", () => {
  expect(() =>
    initializePlan(triage(), analysis, {
      ...detect,
      selectedWebpart: "other",
    }),
  ).toThrow("Triage and analysis artifacts must target the selected webpart.");
});

test("requires unique tool names and one mapping per analyzed property", () => {
  const duplicateTools = createPlan();
  duplicateTools.tools = [duplicateTools.tools[0]!, duplicateTools.tools[0]!];
  expect(() =>
    assertValidPlan(duplicateTools, triage(), analysis, detect),
  ).toThrow("Tool names must be unique.");

  const missingProperty = createPlan();
  missingProperty.propertyMapping = [];
  expect(() =>
    assertValidPlan(missingProperty, triage(), analysis, detect),
  ).toThrow("Every webpart property must be mapped exactly once.");
});

test("requires toolInput properties in tool schemas and all selected Teams hosts", () => {
  const missingInput = createPlan();
  missingInput.tools[0]!.inputSchema = { type: "object", properties: {} };
  expect(() =>
    assertValidPlan(missingInput, triage(), analysis, detect),
  ).toThrow(
    'Tool input property "title" is missing from every tool input schema.',
  );

  const missingHost = createPlan();
  missingHost.teamsHostsToRemove = [];
  expect(() =>
    assertValidPlan(missingHost, triage(), analysis, detect),
  ).toThrow("Plan must confirm removal of every detected Teams host");
});

test("approves only valid plans and requires a Don't add override", () => {
  const unapproved = createPlan();
  const timestamp = new Date("2026-12-01T12:00:00.000Z");
  const approved = approvePlan(
    unapproved,
    triage(),
    analysis,
    detect,
    "Reviewer",
    timestamp,
  );
  expect(approved).toMatchObject({
    approved: true,
    approvedBy: "Reviewer",
    approvedAt: timestamp.toISOString(),
  });
  expect(validatePlan(approved)).toBe(true);

  const dontAdd = createPlan("Don't add");
  expect(validatePlan(dontAdd)).toBe(true);
  expect(() =>
    approvePlan(dontAdd, triage("Don't add"), analysis, detect, "Reviewer"),
  ).toThrow('A "Don\'t add" verdict requires an override reason');
  dontAdd.override = { reason: "The user explicitly requests an override." };
  expect(
    approvePlan(dontAdd, triage("Don't add"), analysis, detect, "Reviewer")
      .approved,
  ).toBe(true);
});

test("CLI initializes, validates, and approves plan.json", async () => {
  const output = await mkdtemp(join(tmpdir(), "spfx-plan-"));
  try {
    await Promise.all([
      writeFile(join(output, "triage.json"), JSON.stringify(triage())),
      writeFile(join(output, "analysis.json"), JSON.stringify(analysis)),
      writeFile(join(output, "detect.json"), JSON.stringify(detect)),
    ]);

    await runPlanCommand(["init", "--repo", "/unused", "--out", output]);
    const initialized = JSON.parse(
      await readFile(join(output, "plan.json"), "utf8"),
    ) as PlanArtifact;
    expect(initialized.approved).toBe(false);

    await runPlanCommand(["validate", "--out", output]);
    await runPlanCommand(["approve", "--out", output, "--by", "Reviewer"]);
    const approved = JSON.parse(
      await readFile(join(output, "plan.json"), "utf8"),
    ) as PlanArtifact;
    expect(approved).toMatchObject({
      approved: true,
      approvedBy: "Reviewer",
    });
    expect(Number.isNaN(Date.parse(approved.approvedAt!))).toBe(false);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
