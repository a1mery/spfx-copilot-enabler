import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import type { AnalysisArtifact, Evidence } from "../artifact-types/analysis.js";
import type { TriageArtifact } from "../artifact-types/triage.js";
import { triageAnalysis } from "../triage/triage.js";
import { assertReviewedTriage } from "./validate.js";

const execFile = promisify(execFileCallback);
const evidence: [Evidence, ...Evidence[]] = [
  { file: "src/webparts/sample/Sample.tsx", startLine: 1, endLine: 2 },
];
const temporaryRoots: string[] = [];

function analysis(): AnalysisArtifact {
  return {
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
    dataAccess: [
      {
        client: "fetch",
        endpoint: "/items",
        method: "GET",
        userScoped: false,
        evidence,
      },
    ],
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
      thirdPartyDependencies: [],
    },
  };
}

function reviewedTriage(input = analysis()): TriageArtifact {
  const baseline = triageAnalysis(input);
  const score = Math.min(100, baseline.score + 15);
  return {
    ...baseline,
    score,
    verdict:
      score >= 65
        ? "Add Copilot UX"
        : score >= 40
          ? "Add with redesign"
          : "Don't add",
    llmReview: {
      reviewer: "subagent",
      adjustment: 15,
      reason: "The component answers a user question.",
      evidence,
    },
    tools: [
      {
        name: "getSample",
        description:
          "Use when the user asks for sample data. Don't use when they ask about configuration.",
        inputSchema: { type: "object", properties: {} },
        displayModes: ["inline", "fullscreen"],
      },
    ],
    propertyMapping: [
      {
        property: "title",
        category: "sharedDefault",
        mapping: "Use the shared component default.",
        evidence,
      },
    ],
  };
}

function nonAddAnalysis(): AnalysisArtifact {
  const input = analysis();
  input.properties = [];
  input.dataAccess = [];
  input.webpart = "LaunchButtonWebPart";
  return input;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("accepts a schema-valid review with a bounded adjustment and full mapping", () => {
  expect(() =>
    assertReviewedTriage(analysis(), reviewedTriage()),
  ).not.toThrow();
});

test("requires valid reviewer provenance for a review", () => {
  const reviewed = reviewedTriage();
  reviewed.llmReview!.reviewer = "self";
  expect(() => assertReviewedTriage(analysis(), reviewed)).not.toThrow();
  for (const reviewer of [undefined, "unknown"]) {
    const invalid = structuredClone(reviewed);
    (invalid.llmReview as unknown as Record<string, unknown>).reviewer =
      reviewer;
    expect(() => assertReviewedTriage(analysis(), invalid)).toThrow(
      "does not match its schema",
    );
  }
});

test("rejects score adjustments outside ±15", () => {
  const reviewed = reviewedTriage();
  reviewed.llmReview!.adjustment = 16;
  expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
    "Reviewed triage artifact does not match its schema.",
  );
});

test("schema rejects an empty LLM review reason", () => {
  const reviewed = reviewedTriage();
  reviewed.llmReview!.reason = "";
  expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
    "Reviewed triage artifact does not match its schema.",
  );
});

test("schema rejects LLM review without evidence", () => {
  const reviewed = reviewedTriage();
  reviewed.llmReview!.evidence = [] as never;
  expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
    "Reviewed triage artifact does not match its schema.",
  );
});

test("rejects score changes inconsistent with the review adjustment", () => {
  const reviewed = reviewedTriage();
  reviewed.score = Math.min(100, reviewed.score + 1);
  expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
    "Review score adjustment must be within ±15 points.",
  );
});

test("rejects changed rubric signals", () => {
  const reviewed = reviewedTriage();
  reviewed.reasons[0]!.points += 1;
  expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
    "Review must not change rubric signals or reasons.",
  );
});

test("requires every analyzed property to be mapped", () => {
  const reviewed = reviewedTriage();
  reviewed.propertyMapping = [];
  expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
    "Review must map every webpart property exactly once",
  );
});

test("requires at least one proposed tool", () => {
  const reviewed = reviewedTriage();
  reviewed.tools = [];
  expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
    "Review must propose between one and three tools.",
  );
});

test.each(["create", "save", "update", "delete", "remove"])(
  "rejects a tool whose name starts with %s",
  (prefix) => {
    const reviewed = reviewedTriage();
    reviewed.tools![0]!.name = `${prefix}Sample`;

    expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
      "Review must not propose create, save, update, delete, or remove tools.",
    );
  },
);

test("Don't add reviews pass without tools", () => {
  const input = nonAddAnalysis();
  const reviewed = reviewedTriage(input);
  reviewed.propertyMapping = [];
  delete reviewed.tools;

  expect(reviewed.verdict).toBe("Don't add");
  expect(() => assertReviewedTriage(input, reviewed)).not.toThrow();
});

test("Don't add reviews cannot propose tools", () => {
  const input = nonAddAnalysis();
  const reviewed = reviewedTriage(input);
  reviewed.propertyMapping = [];

  expect(reviewed.verdict).toBe("Don't add");
  expect(() => assertReviewedTriage(input, reviewed)).toThrow(
    "Don't add reviews must not propose tools.",
  );
});

test("toolInput property must appear in a tool input schema", () => {
  const reviewed = reviewedTriage();
  reviewed.propertyMapping![0]!.category = "toolInput";

  expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
    'Tool input property "title" is missing from every tool input schema.',
  );
});

test("accepts a toolInput property declared by a proposed tool", () => {
  const reviewed = reviewedTriage();
  reviewed.propertyMapping![0]!.category = "toolInput";
  reviewed.tools![0]!.inputSchema = {
    properties: { title: { type: "string" } },
  };

  expect(() => assertReviewedTriage(analysis(), reviewed)).not.toThrow();
});

test("toolInput property must match a property in the analysis", () => {
  const reviewed = reviewedTriage();
  reviewed.propertyMapping![0]!.category = "toolInput";
  reviewed.propertyMapping![0]!.property = "environmentId";
  reviewed.tools![0]!.inputSchema = {
    properties: { environmentId: { type: "string" } },
  };

  expect(() => assertReviewedTriage(analysis(), reviewed)).toThrow(
    'Tool input property "environmentId" has no matching property in the analysis.',
  );
});

test("validation CLI rejects an out-of-range reviewed adjustment", async () => {
  const root = await mkdtemp(join(tmpdir(), "spfx-validate-triage-"));
  temporaryRoots.push(root);
  const output = join(root, "artifacts");
  await mkdir(output);
  const input = analysis();
  const reviewed = reviewedTriage(input);
  reviewed.llmReview!.adjustment = 16;
  await writeFile(join(output, "analysis.json"), JSON.stringify(input));
  await writeFile(join(output, "triage.json"), JSON.stringify(reviewed));

  const cli = fileURLToPath(
    new URL(
      "../../../../plugin/skills/spfx-triage/scripts/validate-triage.mjs",
      import.meta.url,
    ),
  );
  await expect(
    execFile(process.execPath, [cli, "--repo", root, "--out", output]),
  ).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining(
      "Reviewed triage artifact does not match its schema.",
    ),
  });
  expect(await readFile(join(output, "triage.json"), "utf8")).toContain(
    '"adjustment":16',
  );
});
