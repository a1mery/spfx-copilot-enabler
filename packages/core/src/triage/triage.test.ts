import { execFile as execFileCallback } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import type { AnalysisArtifact, Evidence } from "../artifact-types/analysis.js";
import { analyzeProject } from "../analyze/analyze.js";
import { detectProject } from "../detect/detect.js";
import rubric from "./rubric.v1.json" with { type: "json" };
import { triageAnalysis } from "./triage.js";

const execFile = promisify(execFileCallback);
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
const temporaryRoots: string[] = [];

async function cleanCorpusCopy(name: string, subfolder = ""): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "spfx-triage-"));
  temporaryRoots.push(root);
  const repo = join(root, subfolder);
  await cp(`${corpusRoot}/${name}`, repo, { recursive: true });
  await execFile("git", ["init", "--quiet", root]);
  await execFile("git", ["-C", root, "config", "user.name", "Triage tests"]);
  await execFile("git", [
    "-C",
    root,
    "config",
    "user.email",
    "triage-tests@example.invalid",
  ]);
  await execFile("git", ["-C", root, "add", "-A"]);
  await execFile("git", ["-C", root, "commit", "--quiet", "-m", "fixture"]);
  return repo;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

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
  const triage = triageAnalysis(input);
  expect(triage.score).toBe(85);
  expect(triage.verdict).toBe("Add Copilot UX");
  expect(triage.llmReview).toBeNull();
  expect(triage.reasons.map(({ points }) => points)).toEqual([
    15, 10, 10, 10, 5, -10, -5,
  ]);
  expect(triage.reasons.every((reason) => reason.evidence.length > 0)).toBe(
    true,
  );
  expect(
    triageAnalysis(
      analysis({
        webpart: "NavigationBannerWebPart",
        hostCoupling: [
          { kind: "displayMode", depth: 4, evidence },
          { kind: "iframe", depth: 0, evidence },
        ],
        uxFiles: [],
        metrics: {
          files: 2,
          lines: 20,
          components: 31,
          thirdPartyDependencies: [],
        },
      }),
    ).score,
  ).toBe(0);
  const directMutation = triageAnalysis(
    analysis({
      hostCoupling: [{ kind: "domManipulation", depth: 0, evidence }],
    }),
  );
  expect(
    directMutation.reasons.find(({ signal }) =>
      signal.includes("DOM manipulation"),
    )?.points,
  ).toBe(-10);
  expect(directMutation.effort).toBe("Low");
  expect(
    triageAnalysis(
      analysis({
        hostCoupling: [{ kind: "jQuery", depth: 0, evidence }],
      }),
    ).effort,
  ).toBe("High");
});

test("URLSearchParams.append in source does not produce a DOM triage signal", async () => {
  const repo = await mkdtemp(join(tmpdir(), "spfx-triage-urlparams-"));
  temporaryRoots.push(repo);
  await cp(`${corpusRoot}/teams-hosted`, repo, { recursive: true });
  const sourcePath = `${repo}/src/webparts/teamStatus/TeamStatus.tsx`;
  await writeFile(
    sourcePath,
    `${await readFile(sourcePath, "utf8")}\nnew URLSearchParams("?x=1").append("x", "2");\n`,
  );
  const artifact = triageAnalysis(await analyzeProject({ repo }));
  expect(
    artifact.reasons.some(({ signal }) => signal.includes("DOM manipulation")),
  ).toBe(false);
});

test("ListPanel does not match while PendingApprovalsList matches the terminal token", () => {
  const listPanel = triageAnalysis(
    analysis({
      webpart: "ListPanelWebPart",
      uxFiles: [
        { path: "src/components/ListPanel.tsx", role: "component", evidence },
      ],
    }),
  );
  const pendingApprovalsList = triageAnalysis(
    analysis({
      webpart: "PendingApprovalsListWebPart",
      uxFiles: [
        {
          path: "src/components/PendingApprovalsList.tsx",
          role: "component",
          evidence,
        },
      ],
    }),
  );
  const launchButton = triageAnalysis(
    analysis({ webpart: "LaunchButtonWebPart" }),
  );
  expect(
    listPanel.reasons.some(
      ({ signal }) => signal === "Output answers a question",
    ),
  ).toBe(false);
  expect(
    pendingApprovalsList.reasons.find(
      ({ signal }) => signal === "Output answers a question",
    ),
  ).toMatchObject({ heuristic: true, points: 10 });
  expect(
    launchButton.reasons.find(
      ({ signal }) => signal === "Navigation or layout role",
    ),
  ).toMatchObject({ heuristic: true, points: -20 });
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
  const input = JSON.parse(
    await readFile(
      `${corpusRoot}/webpart-only-good/expected/analysis.json`,
      "utf8",
    ),
  ) as AnalysisArtifact;
  const triage = triageAnalysis(input);
  expect(triage.score).toBe(90);
  expect(triage.verdict).toBe("Add Copilot UX");
  expect(triage.effort).toBe("Low");
});

test.each(["pageContext", "displayMode", "dynamicData", "section"])(
  "page coupling ignores adapter-only %s but counts UX use and propagation",
  (kind) => {
    const adapterEvidence: [Evidence, ...Evidence[]] = [
      {
        file: "src/webparts/sample/SampleWebPart.ts",
        startLine: 10,
        endLine: 10,
      },
    ];
    const hasPageCoupling = (input: AnalysisArtifact) =>
      triageAnalysis(input).reasons.some(
        ({ signal }) => signal === "Coupled to the page",
      );
    expect(
      hasPageCoupling(
        analysis({
          hostCoupling: [
            { kind, depth: 2, uxDepth: 0, evidence: adapterEvidence },
          ],
        }),
      ),
    ).toBe(false);
    expect(
      hasPageCoupling(
        analysis({ hostCoupling: [{ kind, depth: 0, uxDepth: 0, evidence }] }),
      ),
    ).toBe(true);
    expect(
      hasPageCoupling(
        analysis({
          hostCoupling: [
            { kind, depth: 1, uxDepth: 1, evidence: adapterEvidence },
          ],
        }),
      ),
    ).toBe(true);
  },
);

test.each(["component", "hook", "service"] as const)(
  "page coupling counts %s evidence even without propagated UX depth",
  (role) => {
    const triage = triageAnalysis(
      analysis({
        uxFiles: [{ path: evidence[0].file, role, evidence }],
        hostCoupling: [{ kind: "pageContext", depth: 0, uxDepth: 0, evidence }],
      }),
    );
    expect(triage.reasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ signal: "Coupled to the page" }),
      ]),
    );
  },
);

test("effort excludes adapter-only depth but counts context-dependent UX services", () => {
  const adapter = {
    kind: "context",
    depth: 4,
    uxDepth: 0,
    evidence,
  };
  expect(triageAnalysis(analysis({ hostCoupling: [adapter] })).effort).toBe(
    "Low",
  );
  expect(
    triageAnalysis(
      analysis({
        hostCoupling: [
          {
            kind: "context",
            depth: 4,
            evidence: [
              {
                file: "src/webparts/sample/SampleWebPart.ts",
                startLine: 1,
                endLine: 1,
              },
            ],
          },
        ],
      }),
    ).effort,
  ).toBe("Low");
  expect(
    triageAnalysis(
      analysis({
        hostCoupling: [
          adapter,
          { kind: "contextService", depth: 0, uxDepth: 1, evidence },
        ],
      }),
    ).effort,
  ).toBe("Medium");
});

test("My Approvals scores 75 with Medium effort", async () => {
  const input = JSON.parse(
    await readFile(
      `${corpusRoot}/realistic-my-approvals/expected/analysis.json`,
      "utf8",
    ),
  ) as AnalysisArtifact;
  expect(triageAnalysis(input)).toMatchObject({
    score: 75,
    effort: "Medium",
    verdict: "Add Copilot UX",
  });
  expect(input.hostCoupling).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "contextService", uxDepth: 1 }),
      expect.objectContaining({ kind: "displayMode", uxDepth: 1 }),
    ]),
  );
  expect(
    triageAnalysis({
      ...input,
      hostCoupling: input.hostCoupling.filter(
        ({ kind }) => kind !== "displayMode",
      ),
    }).effort,
  ).toBe("Medium");
});

test.each([
  "approvals-list",
  "cta-button",
  "deep-context",
  "fluent-v8",
  "realistic-my-approvals",
  "webpart-only-good",
])("matches the %s triage corpus artifact", async (name) => {
  const analysisArtifact = JSON.parse(
    await readFile(`${corpusRoot}/${name}/expected/analysis.json`, "utf8"),
  ) as AnalysisArtifact;
  const actual = triageAnalysis(analysisArtifact);
  const expected = JSON.parse(
    await readFile(`${corpusRoot}/${name}/expected/triage.json`, "utf8"),
  ) as unknown;
  expect(actual).toEqual(expected);
});

test("detect → analyze → triage matches verdicts across all eleven corpus cases", async () => {
  const expectedVerdicts: Record<string, string> = {
    "already-dual": "stopped at detect",
    "webpart-only-good": "Add Copilot UX",
    "approvals-list": "Add Copilot UX",
    "cta-button": "Don't add",
    "teams-hosted": "Don't add",
    "multi-webpart": "Don't add",
    "too-old": "stopped at detect",
    "deep-context": "Don't add",
    "fluent-v8": "Don't add",
    "dom-jquery": "Don't add",
    "realistic-my-approvals": "Add Copilot UX",
  };
  const actualVerdicts: Record<string, string> = {};
  for (const [name, expectedVerdict] of Object.entries(expectedVerdicts)) {
    const repo = await cleanCorpusCopy(
      name,
      name === "webpart-only-good" ? "samples/app" : "",
    );
    if (expectedVerdict === "stopped at detect") {
      await expect(detectProject({ repo })).rejects.toThrow();
      actualVerdicts[name] = "stopped at detect";
      continue;
    }
    const options =
      name === "multi-webpart"
        ? { repo, webpart: "AnnouncementsWebPart" }
        : name === "realistic-my-approvals"
          ? { repo, webpart: "MyApprovalsWebPart" }
          : { repo };
    const detected = await detectProject(options);
    if (name === "realistic-my-approvals") {
      const expectedDetect = JSON.parse(
        await readFile(`${corpusRoot}/${name}/expected/detect.json`, "utf8"),
      ) as unknown;
      expect(detected).toEqual(expectedDetect);
    }
    const analysisArtifact = await analyzeProject(options);
    expect(detected.selectedWebpart).toBe(analysisArtifact.webpart);
    const triageArtifact = triageAnalysis(analysisArtifact);
    const expectedAnalysis = JSON.parse(
      await readFile(`${corpusRoot}/${name}/expected/analysis.json`, "utf8"),
    ) as AnalysisArtifact;
    expect(analysisArtifact).toEqual(expectedAnalysis);
    expect(triageArtifact.verdict).toBe(expectedVerdict);
    const expectedTriage = JSON.parse(
      await readFile(`${corpusRoot}/${name}/expected/triage.json`, "utf8"),
    ) as unknown;
    expect(triageArtifact).toEqual(expectedTriage);
    actualVerdicts[name] = triageArtifact.verdict;
  }
  const matches = Object.entries(expectedVerdicts).filter(
    ([name, expected]) => actualVerdicts[name] === expected,
  );
  expect(matches.length).toBeGreaterThanOrEqual(8);
  expect(actualVerdicts).toEqual(expectedVerdicts);
}, 30_000);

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
