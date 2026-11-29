export interface PlanArtifact {
  schemaVersion: "1.0.0";
  /**
   * @minItems 1
   * @maxItems 3
   */
  tools: [Tool] | [Tool, Tool] | [Tool, Tool, Tool];
  propertyMapping: PropertyMapping[];
  displayModeMapping: DisplayModeMapping;
  agentInstructions: string[];
  teamsHostsToRemove: ("TeamsTab" | "TeamsPersonalApp" | "TeamsMeetingApp")[];
  filesToMoveToShared: string[];
  approved: boolean;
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
export interface Evidence {
  file: string;
  startLine: number;
  endLine: number;
}
export interface DisplayModeMapping {
  Compact: string;
  Full: string;
}
