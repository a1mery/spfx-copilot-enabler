export interface AnalysisArtifact {
  schemaVersion: "1.0.0";
  webpart: string;
  properties: PropertyFinding[];
  dataAccess: DataAccessFinding[];
  apiPermissions: PermissionFinding[];
  interactivity: InteractivityFinding[];
  hostCoupling: HostCouplingFinding[];
  uxFiles: FileFinding[];
  hostFiles: FileFinding[];
  layeredComponents: LayeredComponentFinding[];
  metrics: {
    files: number;
    lines: number;
    components: number;
    thirdPartyDependencies: string[];
  };
}
export interface PropertyFinding {
  name: string;
  type: string;
  control: string;
  label: string | null;
  options: unknown[];
  default: unknown;
  unresolved: string[];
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
export interface DataAccessFinding {
  client:
    | "SPHttpClient"
    | "MSGraphClientV3"
    | "AadHttpClient"
    | "PnPjs"
    | "fetch";
  endpoint: string;
  method: string;
  userScoped: boolean;
  operation?: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface PermissionFinding {
  permission: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface InteractivityFinding {
  kind: string;
  description: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface HostCouplingFinding {
  kind: string;
  depth: number;
  uxDepth?: number;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface FileFinding {
  path: string;
  role: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
export interface LayeredComponentFinding {
  name: string;
  /**
   * @minItems 1
   */
  evidence: [Evidence, ...Evidence[]];
}
