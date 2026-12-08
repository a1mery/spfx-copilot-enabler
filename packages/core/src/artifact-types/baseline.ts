export interface BaselineArtifact {
  schemaVersion: "1.0.0";
  webpart: string;
  branch: string;
  baseCommit?: string;
  build: CommandResult;
  tests: {
    status: "passed" | "failed" | "not-run";
    exitCode: number | null;
    count: number;
    output: string;
  };
}
export interface CommandResult {
  status: "passed" | "failed";
  exitCode: number;
  output: string;
}
