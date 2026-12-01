import { expect, test } from "vitest";
import type { AnalysisArtifact } from "../artifact-types/analysis.js";
import type { DetectArtifact } from "../artifact-types/detect.js";
import type {
  Evidence,
  ReportArtifact,
  Todo,
} from "../artifact-types/report.js";
import type { PlanArtifact } from "../artifact-types/plan.js";
import type { TriageArtifact } from "../artifact-types/triage.js";
import { validateReport } from "../schemas.js";
import { createReport, renderReport } from "./report.js";

const evidence: [Evidence, ...Evidence[]] = [
  { file: "src/webparts/sample/Sample.tsx", startLine: 3, endLine: 5 },
];

const detect: DetectArtifact = {
  schemaVersion: "1.0.0",
  project: "sample",
  spfxVersion: "1.24.2",
  reactVersion: "18.3.1",
  fluentUiVersion: "9.0.0",
  pnpjsVersion: null,
  selectedWebpart: "sample",
  components: [{ alias: "sample", name: "Sample", type: "WebPart", evidence }],
  teamsHosts: [],
  copilotComponents: [],
};

const analysis: AnalysisArtifact = {
  schemaVersion: "1.0.0",
  webpart: "SampleWebPart",
  properties: [],
  dataAccess: [],
  apiPermissions: [],
  interactivity: [],
  hostCoupling: [],
  uxFiles: [],
  hostFiles: [],
  layeredComponents: [],
  metrics: {
    files: 1,
    lines: 5,
    components: 1,
    thirdPartyDependencies: [],
  },
};

function triage(verdict: TriageArtifact["verdict"]): TriageArtifact {
  return {
    schemaVersion: "1.0.0",
    webpart: "SampleWebPart",
    rubricVersion: "v1",
    score: verdict === "Don't add" ? 5 : 80,
    effort: "Medium",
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
    tools: [
      {
        name: "getItems",
        description: "Retrieve items.",
        inputSchema: { type: "object", properties: {} },
        displayModes: ["inline", "fullscreen"],
      },
    ],
    propertyMapping: [],
  };
}

const plan: PlanArtifact = {
  schemaVersion: "1.0.0",
  webpart: "SampleWebPart",
  verdict: "Add Copilot UX",
  tools: [
    {
      name: "getItems",
      description: "Retrieve items.",
      inputSchema: { type: "object", properties: {} },
      displayModes: ["inline", "fullscreen"],
    },
  ],
  propertyMapping: [],
  displayModeMapping: {
    Compact: "Inline",
    Full: "Full screen",
  },
  agentInstructions: ["Use getItems to answer the user."],
  teamsHostsToRemove: [],
  filesToMoveToShared: [],
  approved: true,
  approvedBy: "reviewer",
  approvedAt: "2026-11-30T12:00:00Z",
};

function snapshot(report: ReportArtifact) {
  return {
    json: report,
    markdown: renderReport(report, ["Build output follows."]),
  };
}

test("Don't add report snapshot", () => {
  const report = createReport({
    detect,
    analysis,
    triage: triage("Don't add"),
    commits: [
      {
        hash: "abcdef1234567890",
        message: "feat: assess sample",
        files: ["src/webparts/sample/Sample.tsx"],
      },
    ],
    branchDiffStat: "1 file changed, 5 insertions(+)",
  });

  expect(report.status).toBe("Ready");
  expect(report.buildStatus).toBe("Not run");
  expect(validateReport(report)).toBe(true);
  expect(snapshot(report)).toMatchSnapshot();
});

test("baseline failure report snapshot", () => {
  const report = createReport({
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
    plan,
    baseline: { status: "Failed", details: ["npm test failed."] },
    regressionCheck: { status: "Not run", behaviorChanges: [] },
  });

  expect(report.status).toBe("Failed at Baseline");
  expect(validateReport(report)).toBe(true);
  expect(snapshot(report)).toMatchSnapshot();
});

test("Ready with TODOs report snapshot", () => {
  const todos: Todo[] = [
    {
      file: "src/copilot/Tool.ts",
      reason: "Confirm the generated error message.",
      evidence,
    },
  ];
  const report = createReport({
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
    plan,
    baseline: { status: "Passed", details: [] },
    regressionCheck: { status: "Passed", behaviorChanges: [] },
    todos,
  });

  expect(report.status).toBe("Ready with TODOs");
  expect(snapshot(report)).toMatchSnapshot();
});

test("regression failure is named and prevents a Ready status", () => {
  const report = createReport({
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
    plan,
    baseline: { status: "Passed", details: [] },
    regressionCheck: { status: "Failed", behaviorChanges: [] },
  });

  expect(report.status).toBe("Failed at Extract");
  expect(validateReport(report)).toBe(true);
});

test.each([
  [{}, "Failed at Detect"],
  [{ detect }, "Failed at Analyze"],
  [{ detect, analysis }, "Failed at Triage"],
  [{ detect, analysis, triage: triage("Add Copilot UX") }, "Failed at Plan"],
  [
    { detect, analysis, triage: triage("Add Copilot UX"), plan },
    "Failed at Baseline",
  ],
] as const)(
  "partial report identifies the next incomplete stage",
  (input, status) => {
    expect(createReport(input).status).toBe(status);
  },
);
