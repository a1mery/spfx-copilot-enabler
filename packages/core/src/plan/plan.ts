import { createHash } from "node:crypto";
import type { AnalysisArtifact } from "../artifact-types/analysis.js";
import type { DetectArtifact } from "../artifact-types/detect.js";
import type { PlanArtifact } from "../artifact-types/plan.js";
import type { TriageArtifact } from "../artifact-types/triage.js";
import {
  validateAnalysis,
  validateDetect,
  validatePlan,
  validateTriage,
} from "../schemas.js";

export interface AgentPublisher {
  name: string;
  websiteUrl: string;
  privacyUrl: string;
  termsOfUseUrl: string;
}

const emptyPublisher: AgentPublisher = {
  name: "",
  websiteUrl: "",
  privacyUrl: "",
  termsOfUseUrl: "",
};

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && Boolean(url.hostname);
  } catch {
    return false;
  }
}

function selectedTeamsHosts(
  detect: DetectArtifact,
): DetectArtifact["teamsHosts"] {
  const selectedComponent = detect.components.find(
    ({ alias }) => alias === detect.selectedWebpart,
  );
  if (!selectedComponent) {
    throw new Error("Detect artifact has no component matching its selection.");
  }
  const selectedManifest = selectedComponent.evidence[0]!.file;
  return [
    ...new Map(
      detect.teamsHosts
        .filter(({ evidence }) =>
          evidence.some(({ file }) => file === selectedManifest),
        )
        .map((host) => [host.host, host]),
    ).values(),
  ];
}

export function initializePlan(
  triage: unknown,
  analysis: unknown,
  detect: unknown,
  publisher: AgentPublisher = emptyPublisher,
): PlanArtifact {
  if (!validateTriage(triage)) {
    throw new Error("Input triage artifact does not match its schema.");
  }
  if (!validateAnalysis(analysis)) {
    throw new Error("Input analysis artifact does not match its schema.");
  }
  if (!validateDetect(detect)) {
    throw new Error("Input detect artifact does not match its schema.");
  }
  const reviewedTriage = triage as TriageArtifact;
  if (reviewedTriage.llmReview === null) {
    throw new Error(
      "Run the triage review (spfx-triage) before creating the plan.",
    );
  }
  const analyzed = analysis as AnalysisArtifact;
  const detected = detect as DetectArtifact;
  if (!detected.selectedWebpart) {
    throw new Error("Detect artifact has no selected webpart.");
  }
  const teamsHosts = selectedTeamsHosts(detected);
  if (
    reviewedTriage.webpart !== analyzed.webpart ||
    analyzed.webpart !== detected.selectedWebpart
  ) {
    throw new Error(
      "Triage and analysis artifacts must target the selected webpart.",
    );
  }

  const teamsHostsToRemove = [...new Set(teamsHosts.map(({ host }) => host))];
  const selectedComponent = detected.components.find(
    ({ alias }) => alias === detected.selectedWebpart,
  )!;

  const plan: PlanArtifact = {
    schemaVersion: "1.0.0",
    webpart: detected.selectedWebpart,
    verdict: reviewedTriage.verdict,
    tools: reviewedTriage.tools ?? [],
    propertyMapping: reviewedTriage.propertyMapping ?? [],
    displayModeMapping: {
      Compact: "Inline Copilot and default webpart",
      Full: "Full screen Copilot and full-width webpart",
    },
    agent: {
      displayName: selectedComponent.name,
      shortDescription: `Use ${selectedComponent.name} in Copilot.`.slice(
        0,
        100,
      ),
      fullDescription: `Help users interact with ${selectedComponent.name} using Copilot.`,
      conversationStarters: [
        {
          title: `Get started with ${selectedComponent.name}`,
          text: `Help me use ${selectedComponent.name}.`,
        },
      ],
      contactEmail: "copilot-agent@invalid.invalid",
      publisher: { ...publisher },
    },
    agentInstructions: [],
    teamsHostsToRemove,
    filesToMoveToShared: analyzed.uxFiles
      .map(({ path }) => path)
      .filter((path) => !path.startsWith("src/shared/")),
    approved: false,
  };
  if (!validatePlan(plan)) {
    throw new Error("Generated plan artifact does not match its schema.");
  }
  return plan;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolHasProperty(
  inputSchema: Record<string, unknown>,
  property: string,
): boolean {
  const properties = inputSchema.properties;
  return isRecord(properties) && Object.hasOwn(properties, property);
}

export function assertValidPlan(
  plan: unknown,
  triage: unknown,
  analysis: unknown,
  detect: unknown,
): asserts plan is PlanArtifact {
  if (
    isRecord(plan) &&
    isRecord(plan.agent) &&
    isRecord(plan.agent.publisher)
  ) {
    const publisher = plan.agent.publisher;
    if (
      typeof publisher.name === "string" &&
      typeof publisher.websiteUrl === "string" &&
      typeof publisher.privacyUrl === "string" &&
      typeof publisher.termsOfUseUrl === "string" &&
      (!publisher.name.trim() ||
        !isHttpsUrl(publisher.websiteUrl) ||
        !isHttpsUrl(publisher.privacyUrl) ||
        !isHttpsUrl(publisher.termsOfUseUrl))
    ) {
      throw new Error(
        "Provide a non-empty agent.publisher.name and valid HTTPS websiteUrl, privacyUrl, and termsOfUseUrl before validating the plan.",
      );
    }
  }
  if (!validatePlan(plan)) {
    throw new Error("Plan artifact does not match its schema.");
  }
  if (!validateTriage(triage)) {
    throw new Error("Input triage artifact does not match its schema.");
  }
  if (!validateAnalysis(analysis)) {
    throw new Error("Input analysis artifact does not match its schema.");
  }
  if (!validateDetect(detect)) {
    throw new Error("Input detect artifact does not match its schema.");
  }

  const artifact = plan as PlanArtifact;
  const reviewedTriage = triage as TriageArtifact;
  const analyzed = analysis as AnalysisArtifact;
  const detected = detect as DetectArtifact;
  if (artifact.webpart !== detected.selectedWebpart) {
    throw new Error("Plan does not target the selected webpart.");
  }
  if (
    artifact.verdict !== reviewedTriage.verdict ||
    reviewedTriage.webpart !== analyzed.webpart ||
    analyzed.webpart !== detected.selectedWebpart
  ) {
    throw new Error("Plan, triage, and analysis artifacts do not match.");
  }
  if (
    new Set(artifact.tools.map(({ name }) => name)).size !==
    artifact.tools.length
  ) {
    throw new Error("Tool names must be unique.");
  }
  if (artifact.override && artifact.tools.length === 0) {
    throw new Error("An override requires between one and three tools.");
  }
  if (
    (artifact.verdict !== "Don't add" || artifact.override) &&
    !artifact.agentInstructions.some((instruction) => instruction.trim())
  ) {
    throw new Error(
      "Plans that generate code require at least one non-empty agent instruction.",
    );
  }
  if (
    !artifact.agent.contactEmail.trim() ||
    artifact.agent.contactEmail.toLowerCase().endsWith(".invalid")
  ) {
    throw new Error(
      "Provide a real contact email in agent.contactEmail before validating the plan.",
    );
  }
  const properties = analyzed.properties.map(({ name }) => name);
  const mappedProperties = artifact.propertyMapping.map(
    ({ property }) => property,
  );
  if (
    new Set(mappedProperties).size !== mappedProperties.length ||
    properties.length !== mappedProperties.length ||
    properties.some((property) => !mappedProperties.includes(property))
  ) {
    throw new Error("Every webpart property must be mapped exactly once.");
  }
  if (
    reviewedTriage.propertyMapping &&
    (reviewedTriage.propertyMapping.length !== mappedProperties.length ||
      reviewedTriage.propertyMapping.some(
        ({ property }) => !mappedProperties.includes(property),
      ))
  ) {
    throw new Error("Plan property mappings must match the reviewed triage.");
  }

  for (const mapping of artifact.propertyMapping) {
    if (
      mapping.category === "toolInput" &&
      !artifact.tools.some(({ inputSchema }) =>
        toolHasProperty(inputSchema, mapping.property),
      )
    ) {
      throw new Error(
        `Tool input property "${mapping.property}" is missing from every tool input schema.`,
      );
    }
  }

  const expectedHosts = [
    ...new Set(selectedTeamsHosts(detected).map(({ host }) => host)),
  ].sort();
  const declaredHosts = [...artifact.teamsHostsToRemove].sort();
  if (
    expectedHosts.length !== declaredHosts.length ||
    expectedHosts.some((host, index) => host !== declaredHosts[index])
  ) {
    throw new Error(
      "Plan must confirm removal of every detected Teams host for the selected webpart.",
    );
  }
  if (artifact.verdict === "Don't add" && !artifact.override?.reason.trim()) {
    throw new Error(
      'A "Don\'t add" verdict requires an override reason before approval.',
    );
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function planApprovalHash(plan: PlanArtifact): string {
  const content: Record<string, unknown> = { ...plan };
  delete content.approved;
  delete content.approvedBy;
  delete content.approvedAt;
  delete content.approvalHash;
  return createHash("sha256").update(canonicalJson(content)).digest("hex");
}

export function isPlanApprovalHashValid(plan: PlanArtifact): boolean {
  return (
    Boolean(plan.approvalHash) && planApprovalHash(plan) === plan.approvalHash
  );
}

export function assertPlanApprovalHash(plan: PlanArtifact): void {
  if (!isPlanApprovalHashValid(plan)) {
    throw new Error(
      "Plan changed since approval. Review and approve the plan again.",
    );
  }
}

export function approvePlan(
  plan: unknown,
  triage: unknown,
  analysis: unknown,
  detect: unknown,
  approvedBy: string,
  approvedAt = new Date(),
): PlanArtifact {
  assertValidPlan(plan, triage, analysis, detect);
  if (!approvedBy.trim()) {
    throw new Error("Provide a non-empty approver identity.");
  }
  const approval: PlanArtifact = {
    ...plan,
    approved: true,
    approvedBy: approvedBy.trim(),
    approvedAt: approvedAt.toISOString(),
  };
  const approved: PlanArtifact = {
    ...approval,
    approvalHash: planApprovalHash(approval),
  };
  if (!validatePlan(approved)) {
    throw new Error("Approved plan artifact does not match its schema.");
  }
  return approved;
}
