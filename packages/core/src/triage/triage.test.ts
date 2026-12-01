import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import type { AnalysisArtifact, Evidence } from "../artifact-types/analysis.js";
import rubric from "./rubric.v1.json" with { type: "json" };
import { triageAnalysis, triageProject } from "./triage.js";

const evidence: [Evidence, ...Evidence[]] = [
  { file: "src/webparts/sample/Sample.tsx", startLine: 1, endLine: 1 },
];

function analysis(overrides: Partial<AnalysisArtifact> = {}): AnalysisArtifact {
  return {
    schemaVersion: "1.0.0",
    webpart: "SampleWebPart",
    properties: [],
    dataAccess: [],
    apiPermissions: [],
    interactivity: [],
    hostCoupling: [],
    uxFiles: [{ path: evidence[0]!.file, role: "component", evidence }],
    hostFiles: [
      {
        path: "src/webparts/sample/SampleWebPart.ts",
        role: "webpart",
        evidence,
      },
    ],
    layeredComponents: [],
    metrics: {
      files: 2,
      lines: 20,
      components: 1,
      thirdPartyDependencies: ["react"],
    },
    ...overrides,
  };
}

const corpusRoot = fileURLToPath(
  new URL("../../../../corpus/", import.meta.url),
);

test("rubric v1 contains every spec signal and its point weight", () => {
  expect(rubric.version).toBe("v1");
  expect(rubric.signals.map(({ points }) => points)).toEqual([
    15, 10, 10, 10, 5, -25, -20, -10, -10, -5,
  ]);
  expect(rubric.signals).toHaveLength(10);
});

test("applies detected signals with evidence and clamps its score", () => {
  const input = analysis({
    webpart: "ApprovalListWebPart",
    properties: [
      {
        name: "status",
        type: "string",
        control: "dropdown",
        label: null,
        options: [],
        default: null,
        unresolved: [],
        evidence,
      },
    ],
    dataAccess: [
      {
        client: "fetch",
        endpoint: "/me/approvals",
        method: "GET",
        userScoped: true,
        evidence,
      },
      {
        client: "fetch",
        endpoint: "/me/approvals",
        method: "POST",
        userScoped: true,
        evidence,
      },
    ],
    interactivity: [{ kind: "submit", description: "Approve item", evidence }],
    hostCoupling: [{ kind: "displayMode", depth: 2, evidence }],
    metrics: {
      files: 2,
      lines: 20,
      components: 31,
      thirdPartyDependencies: ["react"],
    },
  });
  const triage = triageAnalysis(input, [
    {
      path: evidence[0]!.file,
      text: "const frame = document.createElement('iframe');",
    },
  ]);
  expect(triage.score).toBe(75);
  expect(triage.verdict).toBe("Add Copilot UX");
  expect(triage.llmReview).toBeNull();
  expect(triage.reasons.map(({ points }) => points)).toEqual([
    15, 10, 10, 10, 5, -10, -10, -5,
  ]);
  expect(triage.reasons.every((reason) => reason.evidence.length > 0)).toBe(
    true,
  );
  expect(
    triageAnalysis(
      analysis({
        webpart: "NavigationBannerWebPart",
        hostCoupling: [{ kind: "displayMode", depth: 4, evidence }],
        uxFiles: [],
        metrics: {
          files: 2,
          lines: 20,
          components: 31,
          thirdPartyDependencies: [],
        },
      }),
      [{ path: evidence[0]!.file, text: "element.innerHTML = '<iframe />';" }],
    ).score,
  ).toBe(0);
  const directMutation = triageAnalysis(analysis(), [
    {
      path: evidence[0]!.file,
      text: 'document.getElementById("message")!.textContent = "Updated";',
    },
  ]);
  expect(
    directMutation.reasons.find(({ signal }) =>
      signal.includes("DOM manipulation"),
    )?.points,
  ).toBe(-10);
  expect(directMutation.effort).toBe("High");
});

test("CTA and approvals corpus cases receive the expected score outcomes", async () => {
  const cta = JSON.parse(
    await readFile(`${corpusRoot}/cta-button/expected/analysis.json`, "utf8"),
  ) as AnalysisArtifact;
  const approvals = JSON.parse(
    await readFile(
      `${corpusRoot}/approvals-list/expected/analysis.json`,
      "utf8",
    ),
  ) as AnalysisArtifact;
  expect(triageAnalysis(cta).verdict).toBe("Don't add");
  expect(triageAnalysis(approvals).score).toBeGreaterThanOrEqual(65);
});

test("verdict thresholds and separation effort reflect score, coupling, and file split", () => {
  const atForty = analysis({
    webpart: "NavigationWebPart",
    dataAccess: [
      {
        client: "fetch",
        endpoint: "/me/items",
        method: "GET",
        userScoped: true,
        evidence,
      },
    ],
    hostCoupling: [{ kind: "pageContext", depth: 0, evidence }],
  });
  expect(triageAnalysis(atForty).score).toBe(40);
  expect(triageAnalysis(atForty).verdict).toBe("Add with redesign");

  const atSixtyFive = analysis({
    properties: [
      {
        name: "status",
        type: "string",
        control: "dropdown",
        label: null,
        options: [],
        default: null,
        unresolved: [],
        evidence,
      },
    ],
    dataAccess: [
      {
        client: "fetch",
        endpoint: "/me/items",
        method: "GET",
        userScoped: true,
        evidence,
      },
    ],
    hostCoupling: [{ kind: "displayMode", depth: 0, evidence }],
    metrics: {
      files: 2,
      lines: 20,
      components: 31,
      thirdPartyDependencies: [],
    },
  });
  expect(triageAnalysis(atSixtyFive).score).toBe(65);
  expect(triageAnalysis(atSixtyFive).verdict).toBe("Add Copilot UX");
  expect(triageAnalysis(analysis()).effort).toBe("Low");
  expect(
    triageAnalysis(
      analysis({ hostCoupling: [{ kind: "context", depth: 4, evidence }] }),
    ).effort,
  ).toBe("High");
  expect(
    triageAnalysis(
      analysis({ hostCoupling: [{ kind: "context", depth: 2, evidence }] }),
    ).effort,
  ).toBe("Medium");
  expect(triageAnalysis(analysis({ uxFiles: [] })).effort).toBe("High");
});

test("webpart-only-good has an Add verdict and Low effort", async () => {
  const analysisFile = `${corpusRoot}/webpart-only-good/expected/analysis.json`;
  const triage = await triageProject({
    repo: `${corpusRoot}/webpart-only-good`,
    analysisFile,
  });
  expect(triage.score).toBeGreaterThanOrEqual(65);
  expect(triage.verdict).toBe("Add Copilot UX");
  expect(triage.effort).toBe("Low");
});

test.each([
  "approvals-list",
  "cta-button",
  "deep-context",
  "fluent-v8",
  "webpart-only-good",
])("matches the %s triage corpus artifact", async (name) => {
  const actual = await triageProject({
    repo: `${corpusRoot}/${name}`,
    analysisFile: `${corpusRoot}/${name}/expected/analysis.json`,
  });
  const expected = JSON.parse(
    await readFile(`${corpusRoot}/${name}/expected/triage.json`, "utf8"),
  ) as unknown;
  expect(actual).toEqual(expected);
});

test("corpus verdicts match for eight scored cases; two fixtures stop before triage", async () => {
  for (const name of ["already-dual", "too-old"]) {
    await expect(
      readFile(`${corpusRoot}/${name}/expected/analysis.json`, "utf8"),
    ).rejects.toThrow();
  }
  const analyzedCases = [
    "approvals-list",
    "cta-button",
    "deep-context",
    "fluent-v8",
    "webpart-only-good",
  ];
  const actual = await Promise.all(
    analyzedCases.map(async (name) => {
      const artifact = await triageProject({
        repo: `${corpusRoot}/${name}`,
        analysisFile: `${corpusRoot}/${name}/expected/analysis.json`,
      });
      return artifact.verdict;
    }),
  );
  const isolatedCases = [
    {
      name: "teams-hosted",
      webpart: "TeamStatusWebPart",
      file: "src/webparts/teamStatus/TeamStatus.tsx",
      source: await readFile(
        `${corpusRoot}/teams-hosted/src/webparts/teamStatus/TeamStatus.tsx`,
        "utf8",
      ),
    },
    {
      name: "multi-webpart",
      webpart: "QuickTasksWebPart",
      file: "src/webparts/quickTasks/QuickTasks.tsx",
      source: await readFile(
        `${corpusRoot}/multi-webpart/src/webparts/quickTasks/QuickTasks.tsx`,
        "utf8",
      ),
    },
    {
      name: "dom-jquery",
      webpart: "LegacyDomWebPart",
      file: "src/webparts/legacyDom/LegacyDom.ts",
      source: await readFile(
        `${corpusRoot}/dom-jquery/src/webparts/legacyDom/LegacyDom.ts`,
        "utf8",
      ),
    },
  ];
  const isolatedResults = isolatedCases.map(({ webpart, file, source }) => {
    const sourceEvidence: [Evidence, ...Evidence[]] = [
      { file, startLine: 1, endLine: 1 },
    ];
    const result = triageAnalysis(
      analysis({
        webpart,
        uxFiles: [{ path: file, role: "component", evidence: sourceEvidence }],
        hostFiles: [
          {
            path: "src/webparts/manifest.json",
            role: "manifest",
            evidence: sourceEvidence,
          },
        ],
      }),
      [{ path: file, text: source }],
    );
    return {
      verdict: result.verdict,
      domPoints: result.reasons.find(({ signal }) =>
        signal.includes("DOM manipulation"),
      )?.points,
    };
  });
  const actualVerdicts = [
    ...actual,
    ...isolatedResults.map(({ verdict }) => verdict),
  ];
  expect(actualVerdicts).toEqual([
    "Add Copilot UX",
    "Don't add",
    "Don't add",
    "Don't add",
    "Add Copilot UX",
    "Don't add",
    "Don't add",
    "Don't add",
  ]);
  expect(isolatedResults[2]?.domPoints).toBe(-10);
  expect(actualVerdicts).toHaveLength(8);
});

test("triage output is byte-stable for the same analysis and rubric version", () => {
  const input = analysis({
    webpart: "ApprovalListWebPart",
    dataAccess: [
      {
        client: "fetch",
        endpoint: "/me/approvals",
        method: "GET",
        userScoped: true,
        evidence,
      },
    ],
  });
  expect(JSON.stringify(triageAnalysis(input))).toBe(
    JSON.stringify(triageAnalysis(input)),
  );
});
