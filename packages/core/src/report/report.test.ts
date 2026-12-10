import { expect, test } from "vitest";
import type { AnalysisArtifact } from "../artifact-types/analysis.js";
import type { BaselineArtifact } from "../artifact-types/baseline.js";
import type { DetectArtifact } from "../artifact-types/detect.js";
import type {
  Commit,
  Evidence,
  ReportArtifact,
} from "../artifact-types/report.js";
import type { PlanArtifact } from "../artifact-types/plan.js";
import type { TriageArtifact } from "../artifact-types/triage.js";
import { planApprovalHash } from "../plan/plan.js";
import { validateReport } from "../schemas.js";
import {
  createReport,
  renderReport,
  type AgentTodo,
  type CheckTodo,
  type ReportInput,
} from "./report.js";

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
  agent: {
    displayName: "Personal Links",
    shortDescription: "Personal links agent.",
    fullDescription: "A personal links agent for the selected webpart.",
    conversationStarters: [{ title: "Get started", text: "Help me." }],
    contactEmail: "maintainer@sample.test",
    publisher: {
      name: "Sample Publisher",
      websiteUrl: "https://publisher.example",
      privacyUrl: "https://publisher.example/privacy",
      termsOfUseUrl: "https://publisher.example/terms",
    },
  },
  agentInstructions: ["Use getItems to answer the user."],
  teamsHostsToRemove: [],
  filesToMoveToShared: [],
  approved: true,
  approvedBy: "reviewer",
  approvedAt: "2026-11-30T12:00:00Z",
};
plan.approvalHash = planApprovalHash(plan);

const passedBaseline: BaselineArtifact = {
  schemaVersion: "1.0.0",
  webpart: "SampleWebPart",
  branch: "copilot/sample",
  build: { status: "passed", exitCode: 0, output: "Build passed." },
  tests: {
    status: "passed",
    exitCode: 0,
    count: 12,
    output: "12 tests passed.",
  },
};

function generatedCommits(): Commit[] {
  return [
    {
      hash: "abcdef1234567890",
      message: "refactor: extract shared UX",
      files: ["src/shared/App.tsx"],
    },
    {
      hash: "fedcba0987654321",
      message: "feat: add Copilot UX component",
      files: ["src/copilotComponents/Sample.tsx"],
    },
  ];
}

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

  expect(report.status).toBe("Not added");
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
    baseline: {
      ...passedBaseline,
      build: { status: "failed", exitCode: 1, output: "Build failed." },
      tests: {
        status: "not-run",
        exitCode: null,
        count: 0,
        output: "Tests skipped.",
      },
    },
    regressionCheck: { status: "Not run", behaviorChanges: [] },
    commits: generatedCommits(),
  });

  expect(report.status).toBe("Failed at Baseline");
  expect(validateReport(report)).toBe(true);
  expect(snapshot(report)).toMatchSnapshot();
});

test("Ready with TODOs report snapshot", () => {
  const todos: AgentTodo[] = [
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
    baseline: passedBaseline,
    regressionCheck: {
      status: "Passed",
      reviewer: "subagent",
      behaviorChanges: [],
    },
    commits: generatedCommits(),
    finalBuild: { status: "passed", exitCode: 0, output: "Build passed." },
    todos,
  });

  expect(report.status).toBe("Ready with TODOs");
  expect(snapshot(report)).toMatchSnapshot();
});

test("check TODOs win deduplication and only explicit matching overrides dismiss them", () => {
  const check: CheckTodo = {
    file: "src/shared/App.tsx",
    reason: "A blocking dialog may not work.",
    evidence,
    source: "check",
    check: "blocking-dialog",
  };
  const agent: AgentTodo = { ...check, evidence, reason: "Agent duplicate." };
  const input: ReportInput = {
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
    plan,
    baseline: passedBaseline,
    regressionCheck: {
      status: "Passed",
      reviewer: "subagent",
      behaviorChanges: [],
    },
    commits: generatedCommits(),
    finalBuild: { status: "passed", exitCode: 0, output: "" },
    todos: [agent, { file: "other.ts", reason: "Other", evidence }],
    checkTodos: [check, check],
  };
  const report = createReport(input);
  expect(report.status).toBe("Ready with TODOs");
  expect(report.todos).toEqual([
    check,
    { file: "other.ts", reason: "Other", evidence, source: "agent" },
  ]);
  const overridden = createReport({
    ...input,
    todoOverrides: [
      { file: check.file, check: "dark-theme", reason: "Wrong check" },
      { file: check.file, check: "blocking-dialog", reason: "Accepted risk" },
    ],
  });
  expect(overridden.todos).toEqual([
    { ...agent, source: "agent" },
    { file: "other.ts", reason: "Other", evidence, source: "agent" },
  ]);
  expect(renderReport(overridden)).toContain(
    "blocking-dialog — src/shared/App.tsx: Accepted risk",
  );
  expect(validateReport(overridden)).toBe(true);
});

test("API approval deployment step is conditional on permissions", () => {
  expect(renderReport(createReport({}))).not.toContain("requested API access");
  const report = createReport({
    permissions: [{ resource: "Microsoft Graph", scope: "Sites.Read.All" }],
  });
  expect(renderReport(report)).toContain(
    "approve the requested API access: Microsoft Graph / Sites.Read.All",
  );
});

test("publisher warnings are visible without changing Ready status", () => {
  const warning =
    "Publisher metadata uses placeholders — replace before publishing to your org app catalog.";
  const report = createReport({
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
    plan,
    baseline: passedBaseline,
    regressionCheck: {
      status: "Passed",
      reviewer: "subagent",
      behaviorChanges: [],
    },
    commits: generatedCommits(),
    finalBuild: { status: "passed", exitCode: 0, output: "Build passed." },
    warnings: [warning],
  });

  expect(report.status).toBe("Ready");
  expect(report.todos).toEqual([]);
  expect(report.warnings).toEqual([warning]);
  expect(renderReport(report)).toContain(`## Warnings\n\n- ${warning}`);
});

test("regression failure is named and prevents a Ready status", () => {
  const report = createReport({
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
    plan,
    baseline: passedBaseline,
    regressionCheck: {
      status: "Failed",
      reviewer: "subagent",
      behaviorChanges: [],
    },
    commits: generatedCommits(),
  });

  expect(report.status).toBe("Failed at Extract");
  expect(validateReport(report)).toBe(true);
});

test("reports the scope of a full-branch regression review", () => {
  const report = createReport({
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
    plan,
    baseline: passedBaseline,
    regressionCheck: {
      status: "Passed",
      reviewer: "subagent",
      behaviorChanges: [],
      scope: "full-branch",
    },
    commits: generatedCommits(),
    finalBuild: { status: "passed", exitCode: 0, output: "Build passed." },
  });

  expect(renderReport(report)).toContain("Scope: **full-branch**");
  expect(renderReport(report)).toContain("Reviewer: **subagent**");
});

test("self-reviews are disclosed without hiding existing warnings", () => {
  const reviewedTriage = triage("Add Copilot UX");
  reviewedTriage.llmReview = {
    reviewer: "self",
    adjustment: 0,
    reason: "Score is appropriate.",
    evidence,
  };
  const report = createReport({
    triage: reviewedTriage,
    regressionCheck: {
      status: "Passed",
      reviewer: "self",
      behaviorChanges: [],
    },
    warnings: ["Existing warning."],
  });
  expect(report.warnings).toEqual([
    "Existing warning.",
    "Triage was self-reviewed, not independently reviewed by a subagent.",
    "Regression was self-reviewed, not independently reviewed by a subagent.",
  ]);
  expect(renderReport(report)).toContain("LLM review by self");
  expect(renderReport(report)).toContain(
    "Triage review: **Self-review — not independent**",
  );
  expect(renderReport(report)).toContain(
    "Status: **Passed** — **Self-review — not independent**",
  );
  expect(renderReport(report)).toContain("Reviewer: **self**");
  expect(renderReport(report)).toContain("Regression was self-reviewed");
});

test("completed regression reviews require valid reviewer provenance", () => {
  const report = createReport({
    regressionCheck: {
      status: "Passed",
      reviewer: "subagent",
      behaviorChanges: [],
    },
  });
  for (const reviewer of [undefined, "unknown"]) {
    const invalid = structuredClone(report);
    (
      invalid.webpartRegressionCheck as unknown as Record<string, unknown>
    ).reviewer = reviewer;
    expect(validateReport(invalid)).toBe(false);
  }
  report.webpartRegressionCheck.reviewer = "self";
  expect(validateReport(report)).toBe(true);
});

test("final build failure is Failed at Generate report snapshot", () => {
  const report = createReport({
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
    plan,
    baseline: passedBaseline,
    regressionCheck: {
      status: "Passed",
      reviewer: "subagent",
      behaviorChanges: [],
    },
    commits: generatedCommits(),
    finalBuild: { status: "failed", exitCode: 1, output: "Build failed." },
  });

  expect(report.status).toBe("Failed at Generate");
  expect(report.buildStatus).toBe("Failed");
  expect(snapshot(report)).toMatchSnapshot();
});

test("changed plan approval prevents a Ready report", () => {
  const changedPlan = {
    ...plan,
    agentInstructions: ["Changed after approval."],
  };
  const report = createReport({
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
    plan: changedPlan,
    baseline: passedBaseline,
    regressionCheck: {
      status: "Passed",
      reviewer: "subagent",
      behaviorChanges: [],
    },
    commits: generatedCommits(),
    finalBuild: { status: "passed", exitCode: 0, output: "Build passed." },
  });

  expect(report.status).toBe("Failed at Plan");
  expect(validateReport(report)).toBe(true);
});

test("partial report leaves score and effort unavailable and preserves tool modes", () => {
  const report = createReport({
    detect,
    analysis,
    triage: triage("Add Copilot UX"),
  });

  expect(report.score).toBe(80);
  expect(report.effort).toBe("Medium");
  expect(report.tools[0]?.displayModes).toEqual(["inline", "fullscreen"]);

  const partial = createReport({});
  expect(partial.score).toBeNull();
  expect(partial.effort).toBeNull();
  expect(renderReport(partial)).toContain("Score: Not available");
  expect(renderReport(partial)).toContain("Effort: Not available");
});

test.each([
  [
    "plan approval",
    { plan: { ...plan, approved: false } },
    undefined,
    "Failed at Plan",
  ],
  [
    "baseline test failure",
    {
      baseline: {
        ...passedBaseline,
        tests: {
          status: "failed" as const,
          exitCode: 1,
          count: 12,
          output: "Tests failed.",
        },
      },
    },
    undefined,
    "Failed at Baseline",
  ],
  [
    "baseline exit code",
    {
      baseline: {
        ...passedBaseline,
        build: { status: "passed" as const, exitCode: 1, output: "Failed." },
      },
    },
    undefined,
    "Failed at Baseline",
  ],
  ["regression check", {}, "regressionCheck", "Failed at Extract"],
  [
    "extract commit",
    { commits: generatedCommits().slice(1) },
    undefined,
    "Failed at Extract",
  ],
  [
    "Copilot component commit",
    { commits: generatedCommits().slice(0, 1) },
    undefined,
    "Failed at Copilot component",
  ],
  ["final build result", {}, "finalBuild", "Failed at Generate"],
  [
    "final build exit code",
    {
      finalBuild: { status: "passed" as const, exitCode: 1, output: "Failed." },
    },
    undefined,
    "Failed at Generate",
  ],
] as const)(
  "does not report Ready when the %s is missing or failed",
  (_stage, overrides, missingField, status) => {
    const input: ReportInput = {
      detect,
      analysis,
      triage: triage("Add Copilot UX"),
      plan,
      baseline: passedBaseline,
      regressionCheck: {
        status: "Passed",
        reviewer: "subagent",
        behaviorChanges: [],
      },
      commits: generatedCommits(),
      finalBuild: { status: "passed", exitCode: 0, output: "Build passed." },
      ...overrides,
    };
    if (missingField) delete input[missingField];
    const report = createReport(input);
    expect(report.status).toBe(status);
  },
);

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
