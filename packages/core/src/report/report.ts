import type { AnalysisArtifact } from "../artifact-types/analysis.js";
import type { BaselineArtifact } from "../artifact-types/baseline.js";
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
import { isPlanApprovalHashValid } from "../plan/plan.js";
import { validateReport, type TodoOverride } from "../schemas.js";

export type AgentTodo = Omit<Todo, "source"> & { source?: Todo["source"] };
export type CheckTodo = Omit<Todo, "evidence" | "source" | "check"> & {
  source: "check";
  check: NonNullable<Todo["check"]>;
  evidence: Todo["evidence"][number][];
};

export interface ReportInput {
  detect?: DetectArtifact;
  analysis?: AnalysisArtifact;
  triage?: TriageArtifact;
  plan?: PlanArtifact;
  baseline?: BaselineArtifact;
  finalBuild?: BaselineArtifact["build"];
  regressionCheck?: RegressionCheck;
  todos?: AgentTodo[];
  checkTodos?: CheckTodo[];
  todoOverrides?: TodoOverride[];
  permissions?: { resource: string; scope: string }[];
  warnings?: string[];
  commits?: Commit[];
  branchDiffStat?: string;
}

function deploymentAndTestSteps(input: ReportInput): string[] {
  return [
    "Upload the .sppkg package to the tenant App Catalog and deploy it.",
    ...(input.permissions?.length
      ? [
          `Have a tenant administrator approve the requested API access: ${input.permissions.map(({ resource, scope }) => `${resource} / ${scope}`).join(", ")}.`,
        ]
      : []),
    "Install the Copilot agent in the tenant.",
    "Test each Copilot tool and confirm the webpart still behaves as before.",
  ];
}

function failedStatus(input: ReportInput): ReportArtifact["status"] {
  if (!input.detect) return "Failed at Detect";
  if (!input.analysis) return "Failed at Analyze";
  if (!input.triage) return "Failed at Triage";

  const verdict = input.plan?.verdict ?? input.triage.verdict;
  if (verdict === "Don't add" && !input.plan?.override) return "Not added";
  if (!input.plan?.approved || !isPlanApprovalHashValid(input.plan))
    return "Failed at Plan";
  if (!input.baseline || !baselinePassed(input.baseline))
    return "Failed at Baseline";
  if (!hasCommit(input.commits, /extract shared ux/i))
    return "Failed at Extract";
  if (input.regressionCheck?.status !== "Passed") return "Failed at Extract";
  if (!hasCommit(input.commits, /add copilot ux component/i))
    return "Failed at Copilot component";
  if (!input.finalBuild || !commandPassed(input.finalBuild))
    return "Failed at Generate";
  return input.todos?.length ? "Ready with TODOs" : "Ready";
}

function baselinePassed(baseline: BaselineArtifact): boolean {
  return (
    baseline.build.status === "passed" &&
    baseline.build.exitCode === 0 &&
    ((baseline.tests.status === "not-run" &&
      baseline.tests.exitCode === null &&
      baseline.tests.count === 0) ||
      (baseline.tests.status === "passed" && baseline.tests.exitCode === 0))
  );
}

function commandPassed(command: BaselineArtifact["build"]): boolean {
  return command.status === "passed" && command.exitCode === 0;
}

function hasCommit(
  commits: Commit[] | undefined,
  messagePattern: RegExp,
): boolean {
  return commits?.some(({ message }) => messagePattern.test(message)) ?? false;
}

function reasonFromReview(triage: TriageArtifact): Reason[] {
  if (!triage.llmReview) return [];
  return [
    {
      description: `LLM review by ${triage.llmReview.reviewer} (${triage.llmReview.adjustment > 0 ? "+" : ""}${triage.llmReview.adjustment}): ${triage.llmReview.reason}`,
      evidence: triage.llmReview.evidence,
    },
  ];
}

function reportTools(input: ReportInput): ReportArtifact["tools"] {
  const tools = input.plan?.tools ?? input.triage?.tools ?? [];
  return tools;
}

function reportOverrides(input: ReportInput): Override[] {
  return [
    ...(input.plan?.override
      ? [{ kind: "Plan override", reason: input.plan.override.reason }]
      : []),
    ...(input.todoOverrides ?? []).map(({ check, file, reason }) => ({
      kind: "TODO check override",
      check,
      file,
      reason,
    })),
  ];
}

function reportTodos(input: ReportInput): Todo[] {
  const checks = [...(input.checkTodos ?? [])].sort(
    (a, b) =>
      a.file.localeCompare(b.file, "en") ||
      a.check.localeCompare(b.check, "en"),
  );
  const seen = new Set<string>();
  const todos: Todo[] = [];
  for (const check of checks) {
    const key = JSON.stringify([check.file, check.check]);
    if (seen.has(key)) continue;
    if (
      input.todoOverrides?.some(
        (override) =>
          override.file === check.file && override.check === check.check,
      )
    )
      continue;
    seen.add(key);
    if (!check.evidence.length)
      throw new Error("Check TODO requires evidence.");
    todos.push({ ...check, evidence: check.evidence as Todo["evidence"] });
  }
  for (const agent of input.todos ?? []) {
    const key = agent.check && JSON.stringify([agent.file, agent.check]);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    todos.push({ ...agent, source: "agent" });
  }
  return todos;
}

export function createReport(input: ReportInput): ReportArtifact {
  const todos = reportTodos(input);
  const verdict = input.plan?.verdict ?? input.triage?.verdict ?? "Don't add";
  const warnings = [...(input.warnings ?? [])];
  if (input.triage?.llmReview?.reviewer === "self") {
    warnings.push(
      "Triage was self-reviewed, not independently reviewed by a subagent.",
    );
  }
  if (input.regressionCheck?.reviewer === "self") {
    warnings.push(
      "Regression was self-reviewed, not independently reviewed by a subagent.",
    );
  }
  const triageReasons = input.triage
    ? [...input.triage.reasons, ...reasonFromReview(input.triage)].map(
        ({ description, evidence }) => ({ description, evidence }),
      )
    : [];
  const report: ReportArtifact = {
    schemaVersion: "1.0.0",
    status: failedStatus({ ...input, todos }),
    verdict,
    score: input.triage?.score ?? null,
    ...(input.triage?.llmReview
      ? { triageReviewer: input.triage.llmReview.reviewer }
      : {}),
    effort: input.triage?.effort ?? null,
    reasons: triageReasons,
    tools: reportTools(input),
    propertyMapping:
      input.plan?.propertyMapping ?? input.triage?.propertyMapping ?? [],
    agentInstructions: input.plan?.agentInstructions ?? [],
    commits: (input.commits ?? []).filter(
      ({ message }) =>
        /extract shared ux/i.test(message) ||
        /add copilot ux component/i.test(message),
    ),
    branchDiffStat: input.branchDiffStat ?? "",
    webpartRegressionCheck: input.regressionCheck ?? {
      status: "Not run",
      behaviorChanges: [],
    },
    todos,
    ...(warnings.length ? { warnings } : {}),
    buildStatus: input.finalBuild
      ? commandPassed(input.finalBuild)
        ? "Passed"
        : "Failed"
      : input.baseline
        ? commandPassed(input.baseline.build)
          ? "Passed"
          : "Failed"
        : "Not run",
    deploymentAndTestSteps: deploymentAndTestSteps(input),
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
    ...(report.triageReviewer
      ? [
          `Triage review: **${report.triageReviewer === "self" ? "Self-review — not independent" : "subagent"}**`,
        ]
      : []),
    "",
    "## Score and effort",
    "",
    `- Score: ${report.score === null ? "Not available" : `${report.score}/100`}`,
    `- Effort: ${report.effort ?? "Not available"}`,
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
    `Status: **${report.webpartRegressionCheck.status}**${report.webpartRegressionCheck.reviewer === "self" ? " — **Self-review — not independent**" : ""}`,
    ...(report.webpartRegressionCheck.reviewer
      ? [`Reviewer: **${report.webpartRegressionCheck.reviewer}**`]
      : []),
    ...(report.webpartRegressionCheck.scope
      ? [`Scope: **${report.webpartRegressionCheck.scope}**`]
      : []),
    lines(behaviorChanges),
    "",
    ...(report.warnings?.length
      ? ["## Warnings", "", lines(report.warnings), ""]
      : []),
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
    lines(
      report.overrides.map(
        ({ kind, reason, check, file }) =>
          `**${kind}:** ${check && file ? `${check} — ${file}: ` : ""}${reason}`,
      ),
    ),
    "",
  ].join("\n");
}
