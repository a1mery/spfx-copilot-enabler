export type PlanArtifact = {
  [k: string]: unknown;
} & {
  schemaVersion: "1.0.0";
  webpart: string;
  verdict: "Add Copilot UX" | "Add with redesign" | "Don't add";
  /**
   * @minItems 0
   * @maxItems 3
   */
  tools: [] | [Tool] | [Tool, Tool] | [Tool, Tool, Tool];
  propertyMapping: PropertyMapping[];
  displayModeMapping: DisplayModeMapping;
  agent: Agent;
  agentInstructions: string[];
  teamsHostsToRemove: ("TeamsTab" | "TeamsPersonalApp" | "TeamsMeetingApp")[];
  filesToMoveToShared: string[];
  approved: boolean;
  approvedBy?: string;
  approvedAt?: string;
  approvalHash?: string;
  override?: Override;
};
export type PublisherUrl = "" | HttpsUrl;
export type HttpsUrl = string;
export type PublisherUrl1 = string;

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
export interface Evidence {
  file: string;
  startLine: number;
  endLine: number;
}
export interface DisplayModeMapping {
  Compact: string;
  Full: string;
}
export interface Agent {
  displayName: string;
  shortDescription: string;
  fullDescription: string;
  /**
   * @minItems 1
   * @maxItems 6
   */
  conversationStarters:
    | [
        {
          title: string;
          text: string;
        },
      ]
    | [
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
      ]
    | [
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
      ]
    | [
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
      ]
    | [
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
      ]
    | [
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
        {
          title: string;
          text: string;
        },
      ];
  contactEmail: string;
  publisher: {
    name: string;
    websiteUrl: PublisherUrl & PublisherUrl1;
    privacyUrl: PublisherUrl & PublisherUrl1;
    termsOfUseUrl: PublisherUrl & PublisherUrl1;
  };
}
export interface Override {
  reason: string;
}
