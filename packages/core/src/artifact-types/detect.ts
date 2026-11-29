export interface DetectArtifact {
  schemaVersion: "1.0.0";
  project: string;
  spfxVersion: string;
  reactVersion: string;
  fluentUiVersion: string | null;
  pnpjsVersion: string | null;
  selectedWebpart?: string | null;
  components: Component[];
  teamsHosts: TeamsHost[];
  copilotComponents: CopilotComponent[];
}
export interface Component {
  alias: string;
  name: string;
  type: "WebPart" | "Extension" | "Library";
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
export interface TeamsHost {
  host: "TeamsTab" | "TeamsPersonalApp" | "TeamsMeetingApp";
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface CopilotComponent {
  name: string;
  targetWebpart: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
