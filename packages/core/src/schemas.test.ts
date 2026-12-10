import { expect, test } from "vitest";
import {
  validateAnalysis,
  validateBaseline,
  validateDetect,
  validatePlan,
  validateReport,
  validateTriage,
} from "./schemas.js";

const evidence = [{ file: "src/webpart.ts", startLine: 1, endLine: 2 }];

const examples: {
  name: string;
  validate: (value: unknown) => boolean;
  valid: Record<string, unknown>;
  omittedRequiredField: string;
}[] = [
  {
    name: "detect",
    validate: validateDetect,
    omittedRequiredField: "components",
    valid: {
      schemaVersion: "1.0.0",
      project: "sample",
      spfxVersion: "1.24.2",
      reactVersion: "18.3.1",
      fluentUiVersion: "9.0.0",
      pnpjsVersion: null,
      selectedWebpart: "sample",
      components: [
        {
          alias: "sample",
          name: "Sample",
          type: "WebPart",
          evidence,
        },
      ],
      teamsHosts: [{ host: "TeamsTab", evidence }],
      copilotComponents: [],
    },
  },
  {
    name: "baseline",
    validate: validateBaseline,
    omittedRequiredField: "tests",
    valid: {
      schemaVersion: "1.0.0",
      webpart: "sample",
      branch: "copilot/sample",
      build: { status: "passed", exitCode: 0, output: "" },
      tests: { status: "not-run", exitCode: null, count: 0, output: "" },
    },
  },
  {
    name: "analysis",
    validate: validateAnalysis,
    omittedRequiredField: "properties",
    valid: {
      schemaVersion: "1.0.0",
      webpart: "sample",
      properties: [
        {
          name: "title",
          type: "string",
          control: "text",
          label: "Title",
          options: [],
          default: "Title",
          unresolved: [],
          evidence,
        },
      ],
      dataAccess: [
        {
          client: "fetch",
          endpoint: "/items",
          method: "GET",
          userScoped: false,
          evidence,
        },
      ],
      apiPermissions: [{ permission: "Sites.Read.All", evidence }],
      interactivity: [{ kind: "submit", description: "Save item", evidence }],
      hostCoupling: [{ kind: "displayMode", depth: 1, evidence }],
      uxFiles: [{ path: "src/shared/App.tsx", role: "component", evidence }],
      hostFiles: [{ path: "src/webpart.ts", role: "adapter", evidence }],
      layeredComponents: [{ name: "Panel", evidence }],
      metrics: {
        files: 2,
        lines: 20,
        components: 1,
        thirdPartyDependencies: ["@fluentui/react"],
      },
    },
  },
  {
    name: "triage",
    validate: validateTriage,
    omittedRequiredField: "rubricVersion",
    valid: {
      schemaVersion: "1.0.0",
      webpart: "sample",
      rubricVersion: "v1",
      score: 75,
      effort: "Medium",
      verdict: "Add with redesign",
      reasons: [
        {
          signal: "data access",
          points: 15,
          description: "Reads business data",
          evidence,
        },
      ],
      llmReview: null,
      tools: [],
      propertyMapping: [],
    },
  },
  {
    name: "plan",
    validate: validatePlan,
    omittedRequiredField: "approvedBy",
    valid: {
      schemaVersion: "1.0.0",
      webpart: "sample",
      verdict: "Don't add",
      tools: [
        {
          name: "getItems",
          description: "Retrieve items",
          inputSchema: { type: "object", properties: {} },
          displayModes: ["inline", "fullscreen"],
        },
      ],
      propertyMapping: [
        ...["toolInput", "hostDerived", "sharedDefault", "webpartOnly"].map(
          (category) => ({
            property: category,
            category,
            mapping: `Map as ${category}`,
            evidence,
          }),
        ),
      ],
      displayModeMapping: {
        Compact: "Inline Copilot and default webpart",
        Full: "Full screen Copilot and full-width webpart",
      },
      agent: {
        displayName: "Sample",
        shortDescription: "A sample agent.",
        fullDescription: "A sample agent for the selected webpart.",
        conversationStarters: [{ title: "Get started", text: "Help me." }],
        contactEmail: "maintainer@sample.test",
        publisher: {
          name: "Sample Publisher",
          websiteUrl: "https://publisher.example",
          privacyUrl: "https://publisher.example/privacy",
          termsOfUseUrl: "https://publisher.example/terms",
        },
      },
      agentInstructions: ["Use the selected tool to answer the user."],
      teamsHostsToRemove: ["TeamsTab"],
      filesToMoveToShared: ["src/webparts/sample/components/App.tsx"],
      approved: true,
      approvedBy: "reviewer@example.com",
      approvedAt: "2026-11-30T12:00:00Z",
      approvalHash: "0".repeat(64),
      override: { reason: "User explicitly approved the plan." },
    },
  },
  {
    name: "report",
    validate: validateReport,
    omittedRequiredField: "buildStatus",
    valid: {
      schemaVersion: "1.0.0",
      status: "Ready with TODOs",
      verdict: "Add Copilot UX",
      score: 80,
      effort: "Low",
      reasons: [{ description: "Good fit", evidence }],
      tools: [],
      propertyMapping: [],
      agentInstructions: ["Use the tool."],
      commits: [{ hash: "abc123", message: "refactor: extract UX", files: [] }],
      branchDiffStat: "1 file changed, 1 insertion(+)",
      webpartRegressionCheck: {
        status: "Passed",
        reviewer: "subagent",
        behaviorChanges: [],
      },
      todos: [
        {
          file: "src/TODO.ts",
          reason: "Review generated code",
          evidence,
          source: "agent",
        },
      ],
      buildStatus: "Passed",
      deploymentAndTestSteps: ["Install the agent."],
      overrides: [],
    },
  },
];

test.each(examples)("$name accepts a valid artifact", ({ validate, valid }) => {
  expect(validate(valid)).toBe(true);
});

test.each(examples)(
  "$name rejects an unsupported schema version",
  ({ validate, valid }) => {
    expect(validate({ ...valid, schemaVersion: "2.0.0" })).toBe(false);
  },
);

test.each(examples)(
  "$name rejects an artifact missing a required field",
  ({ validate, valid, omittedRequiredField }) => {
    const invalid = Object.fromEntries(
      Object.entries(valid).filter(([key]) => key !== omittedRequiredField),
    );
    expect(validate(invalid)).toBe(false);
  },
);

test("report cannot be ready when its build failed", () => {
  const report = examples.find((example) => example.name === "report")!;
  expect(
    report.validate({
      ...report.valid,
      buildStatus: "Failed",
      status: "Ready",
    }),
  ).toBe(false);
});

test("report cannot be ready before a build for an add verdict", () => {
  const report = examples.find((example) => example.name === "report")!;
  expect(
    report.validate({
      ...report.valid,
      buildStatus: "Not run",
      status: "Ready",
    }),
  ).toBe(false);
});

test("report accepts unavailable scoring and the Not added status", () => {
  const report = examples.find((example) => example.name === "report")!;
  expect(
    report.validate({
      ...report.valid,
      status: "Not added",
      verdict: "Don't add",
      score: null,
      effort: null,
      buildStatus: "Not run",
      tools: [
        {
          name: "getItems",
          description: "Retrieve items",
          inputSchema: { type: "object", properties: {} },
          displayModes: ["inline", "fullscreen"],
        },
      ],
    }),
  ).toBe(true);
});

test("plan rejects approval without approver identity", () => {
  const plan = examples.find((example) => example.name === "plan")!;
  const missingApprover = Object.fromEntries(
    Object.entries(plan.valid).filter(([key]) => key !== "approvedBy"),
  );
  expect(plan.validate(missingApprover)).toBe(false);
});

test("plan rejects approval without an approval timestamp", () => {
  const plan = examples.find((example) => example.name === "plan")!;
  const missingTimestamp = Object.fromEntries(
    Object.entries(plan.valid).filter(([key]) => key !== "approvedAt"),
  );
  expect(plan.validate(missingTimestamp)).toBe(false);
});

test("plan rejects approval without a content hash", () => {
  const plan = examples.find((example) => example.name === "plan")!;
  const missingHash = Object.fromEntries(
    Object.entries(plan.valid).filter(([key]) => key !== "approvalHash"),
  );
  expect(plan.validate(missingHash)).toBe(false);
});

test("plan constrains agent descriptions and conversation starters but defers publisher format checks", () => {
  const plan = examples.find((example) => example.name === "plan")!;
  const agent = plan.valid.agent as Record<string, unknown>;
  expect(
    plan.validate({
      ...plan.valid,
      agent: { ...agent, shortDescription: "x".repeat(101) },
    }),
  ).toBe(false);
  expect(
    plan.validate({
      ...plan.valid,
      agent: {
        ...agent,
        conversationStarters: Array.from({ length: 7 }, (_, index) => ({
          title: `Starter ${index}`,
          text: `Use starter ${index}.`,
        })),
      },
    }),
  ).toBe(false);
  expect(
    plan.validate({
      ...plan.valid,
      agent: { ...agent, contactEmail: "not-an-email" },
    }),
  ).toBe(true);
  expect(
    plan.validate({
      ...plan.valid,
      agent: {
        ...agent,
        publisher: {
          ...(agent.publisher as Record<string, unknown>),
          privacyUrl: "http://publisher.example/privacy",
        },
      },
    }),
  ).toBe(true);
});

test("plan rejects an invalid approval timestamp", () => {
  const plan = examples.find((example) => example.name === "plan")!;
  expect(plan.validate({ ...plan.valid, approvedAt: "not-a-date" })).toBe(
    false,
  );
});

test("plan rejects an approved Don't add verdict without an override", () => {
  const plan = examples.find((example) => example.name === "plan")!;
  const missingOverride = Object.fromEntries(
    Object.entries(plan.valid).filter(([key]) => key !== "override"),
  );
  expect(plan.validate(missingOverride)).toBe(false);
});

test("plan rejects Compact and Full tool display modes", () => {
  const plan = examples.find((example) => example.name === "plan")!;
  expect(
    plan.validate({
      ...plan.valid,
      tools: [
        {
          name: "getItems",
          description: "Retrieve items",
          inputSchema: { type: "object", properties: {} },
          displayModes: ["Compact"],
        },
      ],
    }),
  ).toBe(false);
});
