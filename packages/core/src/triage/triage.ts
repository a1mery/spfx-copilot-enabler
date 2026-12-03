import rubric from "./rubric.v1.json" with { type: "json" };
import type { AnalysisArtifact, Evidence } from "../artifact-types/analysis.js";
import type { Reason, TriageArtifact } from "../artifact-types/triage.js";
import { validateTriage } from "../schemas.js";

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

function domEvidence(analysis: AnalysisArtifact): Evidence[] {
  return uniqueEvidence(
    ...analysis.hostCoupling
      .filter(({ kind }) =>
        ["dommanipulation", "jquery", "iframe"].includes(kind.toLowerCase()),
      )
      .map((finding) => finding.evidence),
    ...analysis.layeredComponents
      .filter(({ name }) => name.toLowerCase() === "iframe")
      .map(({ evidence }) => evidence),
  );
}

function terminalNameWords(name: string): string[] {
  // Match only the final PascalCase word of the final kebab segment. Thus
  // PendingApprovalsList matches "list", while ListPanel does not.
  const fileName = name.split("/").at(-1) ?? name;
  const withoutExtension = fileName.replace(/\.[^.]+$/, "");
  const segments = withoutExtension.split(/[-_ ]+/).filter(Boolean);
  const words = segments.flatMap(
    (segment) =>
      segment.match(/[A-Z]+(?=[A-Z][a-z]|\d|$)|[A-Z]?[a-z]+|\d+/g) ?? [],
  );
  if (
    words.at(-1)?.toLowerCase() === "part" &&
    words.at(-2)?.toLowerCase() === "web"
  ) {
    words.splice(-2);
  } else if (words.at(-1)?.toLowerCase() === "webpart") {
    words.pop();
  }
  return words.map((word) => word.toLowerCase());
}

function isTerminalNameMatch(
  name: string,
  words: ReadonlySet<string>,
  phrases: readonly string[][] = [],
): boolean {
  const tokens = terminalNameWords(name);
  const terminal = tokens.at(-1);
  return (
    (terminal !== undefined && words.has(terminal)) ||
    phrases.some((phrase) =>
      phrase.every(
        (word, index) => tokens.at(-(phrase.length - index)) === word,
      ),
    )
  );
}

function matchingNameEvidence(
  analysis: AnalysisArtifact,
  words: ReadonlySet<string>,
  phrases: readonly string[][] = [],
): Evidence[] {
  const evidence: Evidence[][] = [];
  if (isTerminalNameMatch(analysis.webpart, words, phrases)) {
    const host = analysis.hostFiles.find(({ role }) => role === "webpart");
    const manifest = analysis.hostFiles.find(({ role }) => role === "manifest");
    if (host) evidence.push(host.evidence);
    else if (manifest) evidence.push(manifest.evidence);
  }
  for (const file of analysis.uxFiles) {
    if (
      file.role === "component" &&
      isTerminalNameMatch(file.path, words, phrases)
    ) {
      evidence.push(file.evidence);
    }
  }
  return uniqueEvidence(...evidence);
}

function createReason(
  signalId: SignalId,
  evidence: Evidence[],
  description: string,
  heuristic = false,
): Reason | undefined {
  if (!evidence.length) return undefined;
  const definition = signalDefinitions.find(({ id }) => id === signalId);
  if (!definition) throw new Error(`Unknown rubric signal: ${signalId}`);
  return {
    signal: definition.name,
    points: pointsBySignal.get(signalId)!,
    description,
    evidence: evidence as [Evidence, ...Evidence[]],
    ...(heuristic ? { heuristic: true } : {}),
  };
}

function effortFor(analysis: AnalysisArtifact): TriageArtifact["effort"] {
  const uxPaths = new Set(
    analysis.uxFiles
      .filter(({ role }) => ["component", "hook", "service"].includes(role))
      .map(({ path }) => path),
  );
  const deepestCoupling = Math.max(
    0,
    ...analysis.hostCoupling.map(
      ({ depth, uxDepth, evidence }) =>
        uxDepth ?? (evidence.some(({ file }) => uxPaths.has(file)) ? depth : 0),
    ),
  );
  const webpartPaths = new Set(
    analysis.hostFiles
      .filter(({ role }) => role === "webpart")
      .map(({ path }) => path),
  );
  const highEffortDomCoupling = analysis.hostCoupling.some(
    ({ kind, evidence, uxDepth }) =>
      ["jquery", "iframe"].includes(kind.toLowerCase()) &&
      ((uxDepth ?? 0) > 0 ||
        evidence.some(({ file }) => !webpartPaths.has(file))),
  );
  const hasSeparatedUx =
    analysis.metrics.components > 0 &&
    analysis.uxFiles.some(({ role }) => role === "component");
  const hostOwnsComponents =
    analysis.metrics.components > 0 &&
    analysis.hostFiles.some(({ role }) => role === "webpart");

  // FR2.4 deep host coupling and jQuery/iframe usage, plus FR2.5 file split,
  // determine effort. The webpart's DOM mount alone is not a DOM rewrite.
  if (deepestCoupling >= 4 || highEffortDomCoupling) return "High";
  if (!hasSeparatedUx && hostOwnsComponents) return "High";
  if (
    deepestCoupling >= 2 ||
    analysis.hostCoupling.some(({ kind }) => kind === "contextService") ||
    !hasSeparatedUx ||
    analysis.layeredComponents.length > 0
  )
    return "Medium";
  return "Low";
}

export function triageAnalysis(analysis: AnalysisArtifact): TriageArtifact {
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
  const uxPaths = new Set(
    analysis.uxFiles
      .filter(({ role }) => ["component", "hook", "service"].includes(role))
      .map(({ path }) => path),
  );
  const pageCouplingEvidence = analysis.hostCoupling
    .filter(({ kind }) =>
      ["displayMode", "dynamicData", "pageContext", "section"].includes(kind),
    )
    .flatMap(({ uxDepth, evidence }) =>
      (uxDepth ?? 0) > 0
        ? evidence
        : evidence.filter(({ file }) => uxPaths.has(file)),
    );
  const answerEvidence = matchingNameEvidence(
    analysis,
    new Set([
      "approval",
      "approvals",
      "request",
      "requests",
      "task",
      "tasks",
      "dashboard",
      "report",
      "reports",
      "search",
      "directory",
      "inventory",
      "list",
      "detail",
      "details",
      "status",
      "profile",
    ]),
  );
  const navigationEvidence = matchingNameEvidence(
    analysis,
    new Set([
      "hero",
      "banner",
      "carousel",
      "navigation",
      "nav",
      "cta",
      "launch",
    ]),
    [["launch", "button"]],
  );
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
      "The final PascalCase or kebab-case name token indicates a data view that may answer a user question.",
      true,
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
      "The final PascalCase or kebab-case name token indicates a navigation or layout component.",
      true,
    ),
    createReason(
      "pageCoupling",
      pageCouplingEvidence,
      "The analysis found dependencies on page display mode, dynamic data, page context, or sections.",
    ),
    createReason(
      "directDomManipulation",
      domEvidence(analysis),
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
    effort: effortFor(analysis),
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
