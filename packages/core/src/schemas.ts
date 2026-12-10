import { Ajv, type ValidateFunction } from "ajv";
import addFormatsModule from "ajv-formats";
import analysisSchema from "../../../schemas/analysis.schema.json" with { type: "json" };
import baselineSchema from "../../../schemas/baseline.schema.json" with { type: "json" };
import detectSchema from "../../../schemas/detect.schema.json" with { type: "json" };
import planSchema from "../../../schemas/plan.schema.json" with { type: "json" };
import reportSchema from "../../../schemas/report.schema.json" with { type: "json" };
import triageSchema from "../../../schemas/triage.schema.json" with { type: "json" };
import type { AnalysisArtifact } from "./artifact-types/analysis.js";
import type { BaselineArtifact } from "./artifact-types/baseline.js";
import type { DetectArtifact } from "./artifact-types/detect.js";
import type { PlanArtifact } from "./artifact-types/plan.js";
import type { ReportArtifact } from "./artifact-types/report.js";
import type { Check } from "./artifact-types/report.js";
import type { TriageArtifact } from "./artifact-types/triage.js";

const ajv = new Ajv({ allErrors: true });
addFormatsModule.default(ajv);

const detectValidator: ValidateFunction<DetectArtifact> =
  ajv.compile<DetectArtifact>(detectSchema);
const analysisValidator: ValidateFunction<AnalysisArtifact> =
  ajv.compile<AnalysisArtifact>(analysisSchema);
const baselineValidator: ValidateFunction<BaselineArtifact> =
  ajv.compile<BaselineArtifact>(baselineSchema);
const triageValidator: ValidateFunction<TriageArtifact> =
  ajv.compile<TriageArtifact>(triageSchema);
const planValidator: ValidateFunction<PlanArtifact> =
  ajv.compile<PlanArtifact>(planSchema);
const reportValidator: ValidateFunction<ReportArtifact> =
  ajv.compile<ReportArtifact>(reportSchema);

export function validateDetect(value: unknown): value is DetectArtifact {
  return detectValidator(value);
}

export function validateAnalysis(value: unknown): value is AnalysisArtifact {
  return analysisValidator(value);
}

export function validateBaseline(value: unknown): value is BaselineArtifact {
  return baselineValidator(value);
}

export function validateTriage(value: unknown): value is TriageArtifact {
  return triageValidator(value);
}

export function validatePlan(value: unknown): value is PlanArtifact {
  return planValidator(value);
}

export function validateReport(value: unknown): value is ReportArtifact {
  return reportValidator(value);
}

const reportWarningsValidator = ajv.getSchema<string[]>(
  `${reportSchema.$id}#/properties/warnings`,
)!;

export function validateReportWarnings(value: unknown): value is string[] {
  return reportWarningsValidator(value) === true;
}

export interface TodoOverride {
  check: Check;
  file: string;
  reason: string;
}

const todoOverridesValidator = ajv.getSchema<TodoOverride[]>(
  `${reportSchema.$id}#/definitions/todoOverrides`,
)!;

export function validateTodoOverrides(value: unknown): value is TodoOverride[] {
  return todoOverridesValidator(value) === true;
}

export type {
  AnalysisArtifact,
  BaselineArtifact,
  DetectArtifact,
  PlanArtifact,
  ReportArtifact,
  TriageArtifact,
};
