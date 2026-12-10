export type Check =
  | "dark-theme"
  | "blocking-dialog"
  | "site-context"
  | "unregistered-icons";

export interface ReportArtifact {
  schemaVersion: "1.0.0";
  status:
    | "Not added"
    | "Ready"
    | "Ready with TODOs"
    | "Failed at Detect"
    | "Failed at Analyze"
    | "Failed at Triage"
    | "Failed at Plan"
    | "Failed at Baseline"
    | "Failed at Extract"
    | "Failed at Copilot component"
    | "Failed at Generate"
    | "Failed at Report";
  verdict: "Add Copilot UX" | "Add with redesign" | "Don't add";
  score: number | null;
  triageReviewer?: "subagent" | "self";
  effort: "Low" | "Medium" | "High" | null;
  reasons: Reason[];
  tools: Tool[];
  propertyMapping: PropertyMapping[];
  agentInstructions: string[];
  commits: Commit[];
  branchDiffStat: string;
  webpartRegressionCheck: RegressionCheck;
  warnings?: string[];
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
  displayModes: ["inline" | "fullscreen", ...("inline" | "fullscreen")[]];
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
  reviewer?: "subagent" | "self";
  scope?: "extraction" | "full-branch";
  behaviorChanges: Reason[];
}
export interface Todo {
  file: string;
  reason: string;
  source: "agent" | "check";
  check?: Check;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface Override {
  kind: string;
  reason: string;
  check?: Check;
  file?: string;
}
