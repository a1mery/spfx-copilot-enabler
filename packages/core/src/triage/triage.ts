import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import rubric from "./rubric.v1.json" with { type: "json" };
import type { AnalysisArtifact, Evidence } from "../artifact-types/analysis.js";
import type { Reason, TriageArtifact } from "../artifact-types/triage.js";
import { validateAnalysis, validateTriage } from "../schemas.js";

type SignalId =
  | "businessDataAccess"
  | "configurableInputs"
  | "actions"
  | "questionAnswering"
  | "userScopedData"
  | "presentationOnly"
  | "navigationLayout"
  | "pageCoupling"
  | "directDomManipulation"
  | "largeComponentSet";

interface SourceFile {
  path: string;
  text: string;
}

const signalDefinitions = rubric.signals as {
  id: SignalId;
  name: string;
  points: number;
}[];
const pointsBySignal = new Map(
  signalDefinitions.map(({ id, points }) => [id, points]),
);

function uniqueEvidence(...groups: Evidence[][]): Evidence[] {
  const result: Evidence[] = [];
  const seen = new Set<string>();
  for (const evidence of groups.flat()) {
    const key = `${evidence.file}:${evidence.startLine}:${evidence.endLine}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(evidence);
    }
  }
  return result;
}

function firstEvidence(analysis: AnalysisArtifact): Evidence[] {
  return (
    analysis.uxFiles.find(({ role }) => role === "component")?.evidence ??
    analysis.uxFiles[0]?.evidence ??
    analysis.hostFiles.find(({ role }) => role === "webpart")?.evidence ??
    analysis.hostFiles[0]?.evidence ??
    analysis.properties[0]?.evidence ??
    []
  );
}

function sourceMatches(sourceFiles: SourceFile[], pattern: RegExp): Evidence[] {
  return sourceFiles.flatMap(({ path, text }) =>
    text
      .split(/\r?\n/)
      .flatMap((line, index) =>
        pattern.test(line)
          ? [{ file: path, startLine: index + 1, endLine: index + 1 }]
          : [],
      ),
  );
}

function hasDirectDomSignal(
  analysis: AnalysisArtifact,
  sourceFiles: SourceFile[],
): Evidence[] {
  return uniqueEvidence(
    ...analysis.hostCoupling
      .filter((finding) => finding.kind.toLowerCase() === "jquery")
      .map((finding) => finding.evidence),
    sourceMatches(
      sourceFiles,
      /\b(?:innerHTML|outerHTML|textContent|innerText)\s*=|\.(?:append|appendChild|insertBefore|insertAdjacentElement|insertAdjacentHTML|insertAdjacentText|removeChild|replaceChildren|replaceWith|setAttribute)\s*\(|\bdocument\s*\.\s*(?:createElement|getElementById|querySelector(?:All)?)\s*\(|\bquerySelector(?:All)?\s*\(|<iframe\b|\bfrom\s*["']jquery["']|require\(["']jquery["']\)/i,
    ),
  );
}

function createReason(
  signalId: SignalId,
  evidence: Evidence[],
  description: string,
): Reason | undefined {
  if (!evidence.length) return undefined;
  const definition = signalDefinitions.find(({ id }) => id === signalId);
  if (!definition) throw new Error(`Unknown rubric signal: ${signalId}`);
  return {
    signal: definition.name,
    points: pointsBySignal.get(signalId)!,
    description,
    evidence: evidence as [Evidence, ...Evidence[]],
  };
}

function effortFor(
  analysis: AnalysisArtifact,
  directDomEvidence: Evidence[],
): TriageArtifact["effort"] {
  const deepestCoupling = Math.max(
    0,
    ...analysis.hostCoupling.map(({ depth }) => depth),
  );
  const hasSeparatedUx =
    analysis.metrics.components > 0 &&
    analysis.uxFiles.some(({ role }) => role === "component");
  const hostOwnsComponents =
    analysis.metrics.components > 0 &&
    analysis.hostFiles.some(({ role }) => role === "webpart");

  // FR2.4 depth and direct DOM coupling require High; FR2.5 file separation is
  // Low when UX files are already outside the host, otherwise host-owned logic is High.
  if (deepestCoupling >= 4 || directDomEvidence.length > 0) return "High";
  if (!hasSeparatedUx && hostOwnsComponents) return "High";
  if (deepestCoupling >= 2 || !hasSeparatedUx) return "Medium";
  return "Low";
}

export function triageAnalysis(
  analysis: AnalysisArtifact,
  sourceFiles: SourceFile[] = [],
): TriageArtifact {
  const dataEvidence = analysis.dataAccess.flatMap(({ evidence }) => evidence);
  const propertyEvidence = analysis.properties.flatMap(
    ({ evidence }) => evidence,
  );
  const actionEvidence = uniqueEvidence(
    analysis.interactivity.flatMap(({ evidence }) => evidence),
    analysis.dataAccess
      .filter(({ method }) => !["GET", "HEAD"].includes(method.toUpperCase()))
      .flatMap(({ evidence }) => evidence),
  );
  const userScopedEvidence = analysis.dataAccess
    .filter(({ userScoped }) => userScoped)
    .flatMap(({ evidence }) => evidence);
  const pageCouplingEvidence = analysis.hostCoupling
    .filter(({ kind }) =>
      ["displayMode", "dynamicData", "pageContext", "section"].includes(kind),
    )
    .flatMap(({ evidence }) => evidence);
  const directDomEvidence = hasDirectDomSignal(analysis, sourceFiles);
  const names = [
    analysis.webpart,
    ...analysis.uxFiles.map(({ path }) => path),
  ].join(" ");
  const answerEvidence =
    /approval|request|task|dashboard|report|search|directory|inventory|list|detail|status|profile/i.test(
      names,
    )
      ? firstEvidence(analysis)
      : [];
  const navigationEvidence =
    /hero|banner|carousel|navigation|nav[-_ ]?bar|call[-_ ]?to[-_ ]?action|\bcta\b|launch[-_ ]?button/i.test(
      names,
    )
      ? firstEvidence(analysis)
      : [];
  const reasons = [
    createReason(
      "businessDataAccess",
      dataEvidence,
      "The analysis found calls that read or write M365 or business data.",
    ),
    createReason(
      "configurableInputs",
      propertyEvidence,
      "The webpart exposes configurable properties that can become tool inputs.",
    ),
    createReason(
      "actions",
      actionEvidence,
      "The analysis found interactive actions or non-read data calls.",
    ),
    createReason(
      "questionAnswering",
      answerEvidence,
      "The webpart or UX file names indicate a data view that answers a user question.",
    ),
    createReason(
      "userScopedData",
      userScopedEvidence,
      "The analysis found data access scoped to the signed-in user.",
    ),
    createReason(
      "presentationOnly",
      dataEvidence.length === 0 ? firstEvidence(analysis) : [],
      "No data-access calls were found in the analyzed webpart.",
    ),
    createReason(
      "navigationLayout",
      navigationEvidence,
      "The webpart or UX file names indicate a navigation or layout component.",
    ),
    createReason(
      "pageCoupling",
      pageCouplingEvidence,
      "The analysis found dependencies on page display mode, dynamic data, page context, or sections.",
    ),
    createReason(
      "directDomManipulation",
      directDomEvidence,
      "The analysis found direct DOM manipulation, jQuery, or an iframe embed.",
    ),
    createReason(
      "largeComponentSet",
      analysis.metrics.components > 30 ? firstEvidence(analysis) : [],
      "The analyzed webpart contains more than 30 components.",
    ),
  ].filter((reason): reason is Reason => reason !== undefined);
  const score = Math.max(
    0,
    Math.min(
      100,
      50 + reasons.reduce((total, reason) => total + reason.points, 0),
    ),
  );
  const artifact: TriageArtifact = {
    schemaVersion: "1.0.0",
    webpart: analysis.webpart,
    rubricVersion: rubric.version,
    score,
    effort: effortFor(analysis, directDomEvidence),
    verdict:
      score >= 65
        ? "Add Copilot UX"
        : score >= 40
          ? "Add with redesign"
          : "Don't add",
    reasons,
    llmReview: null,
  };
  if (!validateTriage(artifact)) {
    throw new Error("Generated triage artifact does not match its schema.");
  }
  return artifact;
}

export async function triageProject(options: {
  repo: string;
  analysisFile: string;
}): Promise<TriageArtifact> {
  const repo = resolve(options.repo);
  const parsedAnalysis: unknown = JSON.parse(
    await readFile(options.analysisFile, "utf8"),
  );
  if (!validateAnalysis(parsedAnalysis)) {
    throw new Error("Input analysis artifact does not match its schema.");
  }
  const analysis = parsedAnalysis;
  const paths = [
    ...new Set([
      ...analysis.uxFiles.map(({ path }) => path),
      ...analysis.hostFiles.map(({ path }) => path),
    ]),
  ].filter((path) => /\.(?:tsx?|jsx?|html?)$/i.test(path));
  const sourceFiles = await Promise.all(
    paths.map(async (path) => {
      const absolute = resolve(repo, path);
      if (absolute === repo || !absolute.startsWith(`${repo}${sep}`)) {
        throw new Error(
          `Analysis returned a file outside the repository: ${path}`,
        );
      }
      return { path, text: await readFile(absolute, "utf8") };
    }),
  );
  return triageAnalysis(analysis, sourceFiles);
}

export type { SourceFile };
