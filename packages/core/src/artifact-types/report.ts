export interface ReportArtifact {
  schemaVersion: "1.0.0";
  status:
    | "Ready"
    | "Ready with TODOs"
    | "Failed at Detect"
    | "Failed at Analyze"
    | "Failed at Triage"
    | "Failed at Plan"
    | "Failed at Baseline"
    | "Failed at Extract"
    | "Failed at Copilot component"
    | "Failed at Report";
  verdict: "Add Copilot UX" | "Add with redesign" | "Don't add";
  score: number;
  effort: "Low" | "Medium" | "High";
  reasons: Reason[];
  tools: Tool[];
  propertyMapping: PropertyMapping[];
  agentInstructions: string[];
  commits: Commit[];
  branchDiffStat: string;
  webpartRegressionCheck: RegressionCheck;
  todos: Todo[];
  buildStatus: "Passed" | "Failed" | "Not run";
  deploymentAndTestSteps: string[];
  overrides: Override[];
}
export interface Reason {
  description: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface Evidence {
  file: string;
  startLine: number;
  endLine: number;
}
export interface Tool {
  name: string;
  description: string;
  inputSchema: {
    [k: string]: unknown;
  };
  /**
   * @minItems 1
   */
  displayModes: ["Compact" | "Full", ...("Compact" | "Full")[]];
}
export interface PropertyMapping {
  property: string;
  category: "toolInput" | "hostDerived" | "sharedDefault" | "webpartOnly";
  mapping: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface Commit {
  hash: string;
  message: string;
  files: string[];
}
export interface RegressionCheck {
  status: "Passed" | "Failed" | "Not run";
  behaviorChanges: Reason[];
}
export interface Todo {
  file: string;
  reason: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface Override {
  kind: string;
  reason: string;
}
