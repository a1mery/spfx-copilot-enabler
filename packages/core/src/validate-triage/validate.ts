import { isDeepStrictEqual } from "node:util";
import type { AnalysisArtifact } from "../artifact-types/analysis.js";
import type { TriageArtifact } from "../artifact-types/triage.js";
import { validateAnalysis, validateTriage } from "../schemas.js";
import { triageAnalysis } from "../triage/triage.js";

function expectedVerdict(score: number): TriageArtifact["verdict"] {
  if (score >= 65) return "Add Copilot UX";
  if (score >= 40) return "Add with redesign";
  return "Don't add";
}

export function assertReviewedTriage(
  analysis: unknown,
  reviewed: unknown,
): asserts analysis is AnalysisArtifact {
  if (!validateAnalysis(analysis)) {
    throw new Error("Input analysis artifact does not match its schema.");
  }
  if (!validateTriage(reviewed)) {
    throw new Error("Reviewed triage artifact does not match its schema.");
  }

  const baseline = triageAnalysis(analysis);
  const artifact = reviewed as TriageArtifact;
  const review = artifact.llmReview;

  if (!review) {
    throw new Error("Reviewed triage artifact must include an LLM review.");
  }
  if (
    artifact.schemaVersion !== baseline.schemaVersion ||
    artifact.webpart !== baseline.webpart ||
    artifact.rubricVersion !== baseline.rubricVersion ||
    artifact.effort !== baseline.effort
  ) {
    throw new Error("Review changed immutable triage fields.");
  }
  if (!isDeepStrictEqual(artifact.reasons, baseline.reasons)) {
    throw new Error("Review must not change rubric signals or reasons.");
  }

  const expectedScore = Math.max(
    0,
    Math.min(100, baseline.score + review.adjustment),
  );
  if (
    Math.abs(artifact.score - baseline.score) > 15 ||
    artifact.score !== expectedScore
  ) {
    throw new Error("Review score adjustment must be within ±15 points.");
  }
  if (artifact.verdict !== expectedVerdict(artifact.score)) {
    throw new Error("Reviewed verdict does not match the reviewed score.");
  }

  const properties = analysis.properties.map(({ name }) => name);
  const mappings = artifact.propertyMapping ?? [];
  for (const mapping of mappings) {
    if (
      mapping.category === "toolInput" &&
      !properties.includes(mapping.property)
    ) {
      throw new Error(
        `Tool input property "${mapping.property}" has no matching property in the analysis.`,
      );
    }
  }
  if (
    mappings.length !== properties.length ||
    mappings.some(({ property }, index) => property !== properties[index])
  ) {
    throw new Error(
      "Review must map every webpart property exactly once, in analysis order.",
    );
  }

  const tools = artifact.tools ?? [];
  if (artifact.verdict === "Don't add" && tools.length > 0) {
    throw new Error("Don't add reviews must not propose tools.");
  }
  if (artifact.verdict !== "Don't add" && tools.length === 0) {
    throw new Error("Review must propose between one and three tools.");
  }
  const mutationTools = tools.filter(({ name }) =>
    /^(create|save|update|delete|remove)/i.test(name),
  );
  if (mutationTools.length > 1) {
    throw new Error(
      "Review must not propose multiple create, save, update, delete, or remove tools.",
    );
  }

  for (const mapping of artifact.propertyMapping ?? []) {
    if (mapping.category === "toolInput") {
      if (
        !tools.some(({ inputSchema }) => {
          const properties = inputSchema.properties;
          return (
            typeof properties === "object" &&
            properties !== null &&
            !Array.isArray(properties) &&
            Object.hasOwn(properties, mapping.property)
          );
        })
      ) {
        throw new Error(
          `Tool input property "${mapping.property}" is missing from every tool input schema.`,
        );
      }
    }
  }
}
