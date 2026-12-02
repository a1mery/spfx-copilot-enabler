import type { Tool } from "../../artifact-types/plan.js";

type JsonObject = Record<string, unknown>;

function object(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function zod(value: unknown): string {
  if (!object(value)) throw new Error("Unsupported tool input schema.");
  const allowed = new Set([
    "type",
    "properties",
    "required",
    "items",
    "description",
    "enum",
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "additionalProperties",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error("Unsupported tool input schema keyword.");
  }
  const typedKeywords: Record<string, string[]> = {
    properties: ["object"],
    required: ["object"],
    additionalProperties: ["object"],
    items: ["array"],
    enum: ["string"],
  };
  for (const [key, types] of Object.entries(typedKeywords)) {
    if (value[key] !== undefined && !types.includes(String(value.type)))
      throw new Error(`Unsupported ${key} for schema type.`);
  }
  if (
    value.enum !== undefined &&
    (!Array.isArray(value.enum) ||
      value.minLength !== undefined ||
      value.maxLength !== undefined)
  )
    throw new Error("Unsupported enum schema.");
  let result: string;
  if (Array.isArray(value.enum)) {
    if (
      !value.enum.length ||
      value.enum.some((item) => typeof item !== "string")
    ) {
      throw new Error("Only non-empty string enums are supported.");
    }
    result = `z.enum(${JSON.stringify(value.enum)})`;
  } else if (value.type === "object") {
    if (value.properties !== undefined && !object(value.properties)) {
      throw new Error("Invalid tool input properties.");
    }
    if (
      value.required !== undefined &&
      (!Array.isArray(value.required) ||
        value.required.some((key) => typeof key !== "string"))
    ) {
      throw new Error("Invalid required tool inputs.");
    }
    const properties = (value.properties ?? {}) as JsonObject;
    if (
      Object.keys(properties).some((key) =>
        ["__proto__", "constructor", "prototype"].includes(key),
      )
    )
      throw new Error("Unsafe tool input name.");
    const required = (value.required ?? []) as string[];
    if (required.some((key) => !Object.hasOwn(properties, key))) {
      throw new Error("Required tool input is missing from properties.");
    }
    result = `z.object({${Object.entries(properties)
      .map(
        ([key, schema]) =>
          `${JSON.stringify(key)}: ${zod(schema)}${required.includes(key) ? "" : ".optional()"}`,
      )
      .join(", ")}})`;
    if (value.additionalProperties === true) result += ".passthrough()";
    else if (value.additionalProperties === false) result += ".strict()";
    else if (value.additionalProperties !== undefined)
      throw new Error("Unsupported additionalProperties schema.");
  } else if (value.type === "array") {
    result = `z.array(${zod(value.items)})`;
  } else if (value.type === "string" || value.type === "boolean") {
    result = `z.${value.type}()`;
  } else if (value.type === "number" || value.type === "integer") {
    result = `z.number()${value.type === "integer" ? ".int()" : ""}`;
  } else {
    throw new Error("Unsupported tool input schema type.");
  }
  for (const [keyword, method] of [
    ["minimum", "min"],
    ["maximum", "max"],
    ["minLength", "min"],
    ["maxLength", "max"],
  ] as const) {
    if (value[keyword] !== undefined) {
      if (
        typeof value[keyword] !== "number" ||
        !Number.isFinite(value[keyword])
      )
        throw new Error(`Invalid ${keyword}.`);
      if (
        (keyword.endsWith("Length") && value.type !== "string") ||
        (!keyword.endsWith("Length") &&
          value.type !== "number" &&
          value.type !== "integer")
      )
        throw new Error(`Unsupported ${keyword}.`);
      result += `.${method}(${value[keyword]})`;
    }
  }
  if (value.description !== undefined) {
    if (typeof value.description !== "string")
      throw new Error("Invalid schema description.");
    result += `.describe(${JSON.stringify(value.description)})`;
  }
  return result;
}

export function propertiesSource(name: string, tools: Tool[]): string {
  const schemas = tools.map((tool, index) => {
    if (tool.inputSchema.type !== "object")
      throw new Error("Tool input schema must be an object.");
    return `const propertiesSchema${index} = ${zod(tool.inputSchema)};`;
  });
  return `import { z } from "zod/v3";
import zodToJsonSchema from "zod-to-json-schema";

${schemas.join("\n")}

export type I${name}CopilotComponentProperties = ${tools.map((_, index) => `${tools.length === 1 ? `z.infer<typeof propertiesSchema${index}>` : `Partial<z.infer<typeof propertiesSchema${index}>>`}`).join(" & ")};
${tools.map((_, index) => `export const toolSchema${index} = zodToJsonSchema(propertiesSchema${index});`).join("\n")}
export default toolSchema0;
`;
}
