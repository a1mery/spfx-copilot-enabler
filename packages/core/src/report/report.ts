import type { AnalysisArtifact } from "../artifact-types/analysis.js";
import type { DetectArtifact } from "../artifact-types/detect.js";
import type {
  Commit,
  Override,
  Reason,
  RegressionCheck,
  ReportArtifact,
  Todo,
} from "../artifact-types/report.js";
import type { PlanArtifact } from "../artifact-types/plan.js";
import type { TriageArtifact } from "../artifact-types/triage.js";
import { validateReport } from "../schemas.js";

export interface BaselineResult {
  status: "Passed" | "Failed" | "Not run";
  details: string[];
}

export interface ReportInput {
  detect?: DetectArtifact;
  analysis?: AnalysisArtifact;
  triage?: TriageArtifact;
  plan?: PlanArtifact;
  baseline?: BaselineResult;
  regressionCheck?: RegressionCheck;
  todos?: Todo[];
  commits?: Commit[];
  branchDiffStat?: string;
}

const deploymentAndTestSteps = [
  "Upload the .sppkg package to the tenant App Catalog and deploy it.",
  "Have a tenant administrator approve the requested API access.",
  "Install the Copilot agent in the tenant.",
  "Test each Copilot tool and confirm the webpart still behaves as before.",
];

function failedStatus(input: ReportInput): ReportArtifact["status"] {
  if (!input.detect) return "Failed at Detect";
  if (!input.analysis) return "Failed at Analyze";
  if (!input.triage) return "Failed at Triage";

  const verdict = input.plan?.verdict ?? input.triage.verdict;
  if (verdict !== "Don't add" && !input.plan) return "Failed at Plan";
  if (input.baseline?.status === "Failed") return "Failed at Baseline";
  if (input.regressionCheck?.status === "Failed") return "Failed at Extract";
  if (verdict !== "Don't add" && input.baseline?.status !== "Passed") {
    return "Failed at Baseline";
  }
  return input.todos?.length ? "Ready with TODOs" : "Ready";
}

function reasonFromReview(triage: TriageArtifact): Reason[] {
  if (!triage.llmReview) return [];
  return [
    {
      description: `LLM review (${triage.llmReview.adjustment > 0 ? "+" : ""}${triage.llmReview.adjustment}): ${triage.llmReview.reason}`,
      evidence: triage.llmReview.evidence,
    },
  ];
}

function reportTools(input: ReportInput): ReportArtifact["tools"] {
  const tools = input.plan?.tools ?? input.triage?.tools ?? [];
  return tools.map((tool) => {
    const displayModes = [
      ...new Set(
        tool.displayModes.map((mode) =>
          mode === "inline" ? "Compact" : mode === "fullscreen" ? "Full" : mode,
        ),
      ),
    ] as ReportArtifact["tools"][number]["displayModes"];
    return { ...tool, displayModes };
  });
}

function reportOverrides(input: ReportInput): Override[] {
  if (!input.plan?.override) return [];
  return [{ kind: "Plan override", reason: input.plan.override.reason }];
}

export function createReport(input: ReportInput): ReportArtifact {
  const verdict = input.plan?.verdict ?? input.triage?.verdict ?? "Don't add";
  const triageReasons = input.triage
    ? [...input.triage.reasons, ...reasonFromReview(input.triage)].map(
        ({ description, evidence }) => ({ description, evidence }),
      )
    : [];
  const report: ReportArtifact = {
    schemaVersion: "1.0.0",
    status: failedStatus(input),
    verdict,
    score: input.triage?.score ?? 0,
    effort: input.triage?.effort ?? "Medium",
    reasons: triageReasons,
    tools: reportTools(input),
    propertyMapping:
      input.plan?.propertyMapping ?? input.triage?.propertyMapping ?? [],
    agentInstructions: input.plan?.agentInstructions ?? [],
    commits: input.commits ?? [],
    branchDiffStat: input.branchDiffStat ?? "",
    webpartRegressionCheck: input.regressionCheck ?? {
      status: "Not run",
      behaviorChanges: [],
    },
    todos: input.todos ?? [],
    buildStatus: input.baseline?.status ?? "Not run",
    deploymentAndTestSteps,
    overrides: reportOverrides(input),
  };
  if (!validateReport(report)) {
    throw new Error("Generated report does not match its schema.");
  }
  return report;
}

function lines(items: string[]): string {
  return items.length
    ? items.map((item) => `- ${item}`).join("\n")
    : "- None recorded.";
}

function evidenceLine(evidence: {
  file: string;
  startLine: number;
  endLine: number;
}): string {
  return `${evidence.file}:${evidence.startLine}-${evidence.endLine}`;
}

export function renderReport(
  report: ReportArtifact,
  buildDetails: string[] = [],
): string {
  const reasons = report.reasons.map(
    (reason) =>
      `${reason.description} (${reason.evidence.map(evidenceLine).join(", ")})`,
  );
  const tools = report.tools.map(
    (tool) =>
      `**${tool.name}** — ${tool.description}; modes: ${tool.displayModes.join(", ")}`,
  );
  const mappings = report.propertyMapping.map(
    (mapping) =>
      `| ${mapping.property} | ${mapping.category} | ${mapping.mapping} | ${mapping.evidence.map(evidenceLine).join(", ")} |`,
  );
  const commits = report.commits.length
    ? report.commits
        .map(
          (commit) =>
            `- \`${commit.hash.slice(0, 7)}\` ${commit.message}\n${
              commit.files.length
                ? commit.files.map((file) => `  - \`${file}\``).join("\n")
                : "  - No file changes reported."
            }`,
        )
        .join("\n")
    : "- None recorded.";
  const behaviorChanges = report.webpartRegressionCheck.behaviorChanges.map(
    (reason) =>
      `${reason.description} (${reason.evidence.map(evidenceLine).join(", ")})`,
  );
  const todos = report.todos.map(
    (todo) =>
      `**${todo.file}** — ${todo.reason} (${todo.evidence.map(evidenceLine).join(", ")})`,
  );

  return [
    "# SPFx Copilot Enabler report",
    "",
    "## Verdict",
    "",
    `**${report.verdict}** — ${report.status}`,
    "",
    "## Score and effort",
    "",
    `- Score: ${report.score}/100`,
    `- Effort: ${report.effort}`,
    lines(reasons),
    "",
    "## Tools, property mapping, and agent instructions",
    "",
    "### Tools",
    "",
    lines(tools),
    "",
    "### Property mapping",
    "",
    report.propertyMapping.length
      ? [
          "| Property | Category | Mapping | Evidence |",
          "| --- | --- | --- | --- |",
          ...mappings,
        ].join("\n")
      : "- None recorded.",
    "",
    "### Agent instructions",
    "",
    lines(report.agentInstructions),
    "",
    "## Commits",
    "",
    commits,
    "",
    "### Branch diff stat",
    "",
    report.branchDiffStat.trim() || "No branch diff stat available.",
    "",
    "## Webpart regression check",
    "",
    `Status: **${report.webpartRegressionCheck.status}**`,
    lines(behaviorChanges),
    "",
    "## TODOs",
    "",
    lines(todos),
    "",
    "## Build status",
    "",
    `**${report.buildStatus}**`,
    lines(buildDetails),
    "",
    "## Deployment and test steps",
    "",
    lines(report.deploymentAndTestSteps),
    "",
    "## Overrides",
    "",
    lines(report.overrides.map(({ kind, reason }) => `**${kind}:** ${reason}`)),
    "",
  ].join("\n");
}
