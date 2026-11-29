export interface TriageArtifact {
  schemaVersion: "1.0.0";
  score: number;
  effort: "Low" | "Medium" | "High";
  verdict: "Add Copilot UX" | "Add with redesign" | "Don't add";
  reasons: Reason[];
  llmReview?: LlmReview;
  /**
   * @minItems 1
   * @maxItems 3
   */
  tools: [Tool] | [Tool, Tool] | [Tool, Tool, Tool];
  propertyMapping: PropertyMapping[];
}
export interface Reason {
  signal: string;
  points: number;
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
export interface LlmReview {
  adjustment: number;
  reason: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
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
