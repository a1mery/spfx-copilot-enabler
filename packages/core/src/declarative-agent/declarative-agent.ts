import { createHash } from "node:crypto";
import {
  access,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { Ajv } from "ajv";
import addFormatsModule from "ajv-formats";
import copilotArtifactsSchema from "../../../../schemas/copilot-artifacts.schema.json" with { type: "json" };
import type { PlanArtifact } from "../artifact-types/plan.js";
import { assertPlanApprovalHash } from "../plan/plan.js";
import { validatePlan, validateReportWarnings } from "../schemas.js";

type JsonRecord = Record<string, unknown>;

interface ComponentManifest {
  path: string;
  text: string;
  value: JsonRecord;
}

const ignoredDirectories = new Set([
  ".git",
  ".spfx-copilot",
  "dist",
  "lib",
  "lib-commonjs",
  "node_modules",
  "release",
  "sharepoint",
  "temp",
]);
const teamsDeveloperNameMaxLength = 32;
const copilotArtifactAjv = new Ajv({ allErrors: true });
addFormatsModule.default(copilotArtifactAjv);
const validateCopilotArtifact = copilotArtifactAjv.compile(
  copilotArtifactsSchema,
);
const validatePublisherUrl = copilotArtifactAjv.getSchema(
  `${copilotArtifactsSchema.$id}#/definitions/publisherUrl`,
)!;
const validateContactEmail = copilotArtifactAjv.getSchema(
  `${copilotArtifactsSchema.$id}#/definitions/plugin/properties/contact_email`,
)!;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripJsonComments(text: string): string {
  let output = "";
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    const next = text[index + 1];
    if (lineComment) {
      if (character === "\n") {
        lineComment = false;
        output += character;
      } else {
        output += " ";
      }
    } else if (blockComment) {
      if (character === "*" && next === "/") {
        output += "  ";
        index += 1;
        blockComment = false;
      } else {
        output += character === "\n" ? "\n" : " ";
      }
    } else if (inString) {
      output += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
      output += character;
    } else if (character === "/" && next === "/") {
      lineComment = true;
      output += "  ";
      index += 1;
    } else if (character === "/" && next === "*") {
      blockComment = true;
      output += "  ";
      index += 1;
    } else {
      output += character;
    }
  }
  return output;
}

function parseJsonWithComments(text: string): unknown {
  return JSON.parse(stripJsonComments(text)) as unknown;
}

async function findManifestFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = await Promise.all(
    entries
      .filter(
        (entry) => !entry.isDirectory() || !ignoredDirectories.has(entry.name),
      )
      .map(async (entry) => {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) return findManifestFiles(path);
        return entry.isFile() && entry.name.endsWith(".manifest.json")
          ? [path]
          : [];
      }),
  );
  return paths.flat().sort();
}

function normalizedAlias(alias: string): string {
  return alias.replace(/(?:WebPart|CopilotComponent)$/i, "").toLowerCase();
}

function camelCaseIdentifier(alias: string): string {
  const words = alias
    .replace(/(?:WebPart|CopilotComponent)$/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
  return words
    .map((word, index) =>
      index === 0 ? word : `${word[0]!.toUpperCase()}${word.slice(1)}`,
    )
    .join("");
}

function truncateCodePoints(value: string, maxLength: number): string {
  return Array.from(value).slice(0, maxLength).join("");
}

function usablePublisherUrl(value: string): boolean {
  if (!validatePublisherUrl(value)) return false;
  try {
    return Boolean(new URL(value).hostname);
  } catch {
    return false;
  }
}

async function resolvePublisher(repo: string, agent: PlanArtifact["agent"]) {
  let solution: JsonRecord = {};
  try {
    const config = parseJsonWithComments(
      await readFile(resolve(repo, "config/package-solution.json"), "utf8"),
    );
    if (isRecord(config) && isRecord(config.solution))
      solution = config.solution;
  } catch {
    // Publisher metadata is optional even if the package configuration cannot be read.
  }
  const packageDeveloper = isRecord(solution.developer)
    ? solution.developer
    : {};
  const fallbackFields: string[] = [];
  function choose(
    field: string,
    planValue: string | undefined,
    usable: (value: string) => boolean = Boolean,
  ): string | undefined {
    for (const candidate of [planValue, packageDeveloper[field]]) {
      if (typeof candidate !== "string") continue;
      const value = candidate.trim();
      if (usable(value)) return value;
    }
    fallbackFields.push(field);
  }
  const name =
    choose("name", agent.publisher?.name) ??
    ((typeof solution.name === "string" && solution.name.trim()) ||
      agent.displayName.trim() ||
      "Copilot agent");
  const placeholderUrl = "https://www.example.com";
  const developer = {
    name: truncateCodePoints(name, teamsDeveloperNameMaxLength),
    websiteUrl:
      choose("websiteUrl", agent.publisher?.websiteUrl, usablePublisherUrl) ??
      placeholderUrl,
    privacyUrl:
      choose("privacyUrl", agent.publisher?.privacyUrl, usablePublisherUrl) ??
      placeholderUrl,
    termsOfUseUrl:
      choose(
        "termsOfUseUrl",
        agent.publisher?.termsOfUseUrl,
        usablePublisherUrl,
      ) ?? placeholderUrl,
  };
  const contactEmail = choose(
    "contactEmail",
    agent.contactEmail,
    (value) =>
      validateContactEmail(value) && !value.toLowerCase().endsWith(".invalid"),
  );
  const warnings = fallbackFields.length
    ? [
        `Publisher metadata uses placeholders — replace before publishing to your org app catalog. Affected fields: ${fallbackFields.join(", ")}.${contactEmail ? "" : " Contact email was omitted."}`,
      ]
    : [];
  return { developer, contactEmail, warnings };
}

function manifestTools(value: JsonRecord): {
  name: string;
  description: string;
}[] {
  if (!Array.isArray(value.tools) || value.tools.length === 0) {
    throw new Error("The matching Copilot component has no tools.");
  }
  return value.tools.map((tool) => {
    if (!isRecord(tool) || typeof tool.name !== "string" || !tool.name) {
      throw new Error("The Copilot component contains an invalid tool.");
    }
    const description = isRecord(tool.description)
      ? tool.description.default
      : tool.description;
    if (typeof description !== "string" || !description) {
      throw new Error(
        `Copilot component tool "${tool.name}" has no default description.`,
      );
    }
    return { name: tool.name, description };
  });
}

function stableUuid(namespace: string, value: string): string {
  const namespaceBytes = Buffer.from(namespace.replaceAll("-", ""), "hex");
  const bytes = createHash("sha1")
    .update(namespaceBytes)
    .update(value)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const contents = Buffer.concat([name, data]);
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  contents.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(contents), 8 + data.length);
  return chunk;
}

function makeIcon(outline: boolean): Buffer {
  const width = outline ? 32 : 192;
  const height = width;
  const rowLength = width * 4 + 1;
  const pixels = Buffer.alloc(rowLength * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = y * rowLength + 1 + x * 4;
      const visible =
        !outline || x < 3 || y < 3 || x >= width - 3 || y >= height - 3;
      if (!visible) continue;
      pixels[offset] = outline ? 255 : 7;
      pixels[offset + 1] = outline ? 255 : 95;
      pixels[offset + 2] = outline ? 255 : 206;
      pixels[offset + 3] = 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function isWithinDirectory(directory: string, path: string): boolean {
  const relativePath = relative(directory, path);
  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !isAbsolute(relativePath))
  );
}

async function writeProjectFile(
  repo: string,
  path: string,
  contents: string,
): Promise<void> {
  const projectRoot = await realpath(repo);
  const filePath = resolve(repo, path);
  const parent = dirname(filePath);
  await mkdir(parent, { recursive: true });
  if (!isWithinDirectory(projectRoot, await realpath(parent))) {
    throw new Error(`Generated file path escapes the project: ${path}`);
  }
  try {
    if ((await lstat(filePath)).isSymbolicLink()) {
      throw new Error(`Generated file must not be a symbolic link: ${path}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await writeFile(filePath, contents, "utf8");
}

async function writeProjectAsset(
  repo: string,
  path: string,
  contents: Buffer,
): Promise<void> {
  const projectRoot = await realpath(repo);
  const filePath = resolve(repo, path);
  const parent = dirname(filePath);
  await mkdir(parent, { recursive: true });
  if (!isWithinDirectory(projectRoot, await realpath(parent))) {
    throw new Error(`Generated file path escapes the project: ${path}`);
  }
  try {
    const stats = await lstat(filePath);
    if (stats.isSymbolicLink()) {
      throw new Error(`Generated file must not be a symbolic link: ${path}`);
    }
    if (!stats.isFile()) {
      throw new Error(`Generated asset is not a file: ${path}`);
    }
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    await writeFile(filePath, contents, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stats = await lstat(filePath);
    if (stats.isSymbolicLink()) {
      throw new Error(`Generated file must not be a symbolic link: ${path}`);
    }
    if (!stats.isFile()) {
      throw new Error(`Generated asset is not a file: ${path}`);
    }
  }
}

async function existingCopilotAgents(repo: string): Promise<JsonRecord[]> {
  const path = resolve(repo, "config/copilot-agent.json");
  try {
    await access(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  if ((await lstat(path)).isSymbolicLink()) {
    throw new Error(
      "Existing config/copilot-agent.json must not be a symbolic link.",
    );
  }
  const value: unknown = JSON.parse(await readFile(path, "utf8"));
  if (
    !validateCopilotArtifact(value) ||
    !isRecord(value) ||
    !Array.isArray(value.agents) ||
    !value.agents.every(isRecord)
  ) {
    throw new Error("Existing config/copilot-agent.json is invalid.");
  }
  return value.agents;
}

function replaceSupportedHosts(
  text: string,
  value: JsonRecord,
  removals: Set<string>,
): string {
  if (removals.size === 0) return text;
  const hosts = value.supportedHosts;
  if (
    !Array.isArray(hosts) ||
    !hosts.every((host) => typeof host === "string")
  ) {
    throw new Error(
      "The selected webpart manifest has no supportedHosts array.",
    );
  }
  const sanitized = stripJsonComments(text);
  const property = /"supportedHosts"\s*:/g;
  const match = property.exec(sanitized);
  if (!match) {
    throw new Error("Could not locate supportedHosts in the webpart manifest.");
  }
  const start = sanitized.indexOf("[", match.index + match[0].length);
  if (start < 0) {
    throw new Error(
      "The selected webpart manifest has an invalid supportedHosts array.",
    );
  }
  let inString = false;
  let escaped = false;
  let depth = 0;
  let end = -1;
  for (let index = start; index < sanitized.length; index += 1) {
    const character = sanitized[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
    } else if (character === "[") {
      depth += 1;
    } else if (character === "]") {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  if (end < 0) {
    throw new Error(
      "The selected webpart manifest has an invalid supportedHosts array.",
    );
  }
  const remaining = hosts.filter((host) => !removals.has(host));
  const originalArray = text.slice(start, end + 1);
  const lineStart = text.lastIndexOf("\n", start) + 1;
  const propertyIndent = text.slice(lineStart, start).match(/^\s*/)?.[0] ?? "";
  const formattedArray = originalArray.includes("\n")
    ? JSON.stringify(remaining, null, 2)
        .split("\n")
        .map((line, index) => (index === 0 ? line : `${propertyIndent}${line}`))
        .join("\n")
    : JSON.stringify(remaining);
  return `${text.slice(0, start)}${formattedArray}${text.slice(end + 1)}`;
}

function jsonFile(
  path: string,
  value: unknown,
): { path: string; contents: string } {
  if (!validateCopilotArtifact(value)) {
    throw new Error(
      `Generated JSON does not match the Copilot schema: ${path}`,
    );
  }
  return { path, contents: `${JSON.stringify(value, null, 2)}\n` };
}

export async function generateDeclarativeAgent(
  repoPath: string,
  outputPath: string,
): Promise<void> {
  const repo = resolve(repoPath);
  const output = resolve(outputPath);
  const planValue: unknown = JSON.parse(
    await readFile(resolve(output, "plan.json"), "utf8"),
  );
  if (!validatePlan(planValue)) {
    throw new Error("Plan artifact does not match its schema.");
  }
  const plan = planValue as PlanArtifact;
  if (!plan.approved) {
    throw new Error("Approve plan.json before generating the Copilot agent.");
  }
  assertPlanApprovalHash(plan);
  if (plan.verdict === "Don't add" && !plan.override?.reason.trim()) {
    throw new Error('A "Don\'t add" plan requires an approved override.');
  }

  const manifestPaths = await findManifestFiles(repo);
  const manifests = await Promise.all(
    manifestPaths.map(async (path): Promise<ComponentManifest> => {
      const text = await readFile(path, "utf8");
      const value = parseJsonWithComments(text);
      if (!isRecord(value)) {
        throw new Error(`Invalid component manifest: ${relative(repo, path)}.`);
      }
      return { path, text, value };
    }),
  );
  const matchingWebparts = manifests.filter(
    ({ value }) =>
      value.componentType === "WebPart" &&
      typeof value.alias === "string" &&
      normalizedAlias(value.alias) === normalizedAlias(plan.webpart),
  );
  if (matchingWebparts.length !== 1) {
    throw new Error(
      `Expected one webpart manifest for "${plan.webpart}", found ${matchingWebparts.length}.`,
    );
  }
  const matchingComponents = manifests.filter(
    ({ value }) =>
      value.componentType === "CopilotComponent" &&
      typeof value.alias === "string" &&
      normalizedAlias(value.alias) === normalizedAlias(plan.webpart),
  );
  if (matchingComponents.length !== 1) {
    throw new Error(
      `Expected one Copilot component manifest for "${plan.webpart}", found ${matchingComponents.length}.`,
    );
  }
  const component = matchingComponents[0]!;
  const componentId = component.value.id;
  if (
    typeof componentId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      componentId,
    )
  ) {
    throw new Error("The Copilot component manifest has an invalid id.");
  }
  const tools = manifestTools(component.value);
  const planToolNames = plan.tools.map(({ name }) => name).sort();
  const componentToolNames = tools.map(({ name }) => name).sort();
  if (
    new Set(planToolNames).size !== planToolNames.length ||
    new Set(componentToolNames).size !== componentToolNames.length ||
    planToolNames.length !== componentToolNames.length ||
    planToolNames.some((name, index) => name !== componentToolNames[index])
  ) {
    throw new Error(
      "Plan tool names must exactly match the Copilot component manifest.",
    );
  }

  const agent = plan.agent;
  const namespace = camelCaseIdentifier(plan.webpart);
  const agentId = `${namespace}Agent`;
  const actionId = `${namespace}Action`;
  const instruction = [
    `You are the ${agent.displayName} agent, backed by an interactive SPFx Copilot Component.`,
    ...plan.agentInstructions,
  ].join("\n\n");
  const appId = stableUuid(componentId, plan.webpart);
  const generatedAgent = {
    $schema:
      "https://developer.microsoft.com/json-schemas/copilot/declarative-agent/v1.8/schema.json",
    version: "v1.8",
    name: agent.displayName,
    description: agent.fullDescription,
    instructions: "$[file('instruction.txt')]",
    conversation_starters: agent.conversationStarters,
    actions: [{ id: actionId, file: "ai-plugin.json" }],
  };
  const { developer, contactEmail, warnings } = await resolvePublisher(
    repo,
    agent,
  );
  const plugin = {
    $schema:
      "https://developer.microsoft.com/json-schemas/copilot/plugin/v2.4/schema.json",
    schema_version: "v2.4",
    namespace,
    name_for_human: agent.displayName,
    description_for_human: agent.shortDescription,
    description_for_model: tools
      .map(
        ({ name, description: toolDescription }) =>
          `${name}: ${toolDescription}`,
      )
      .join(" "),
    ...(contactEmail ? { contact_email: contactEmail } : {}),
  };
  const teamsManifest = {
    $schema:
      "https://developer.microsoft.com/json-schemas/teams/v1.29/MicrosoftTeams.schema.json",
    manifestVersion: "1.29",
    version: "1.0.0",
    id: appId,
    developer,
    icons: { color: "color.png", outline: "outline.png" },
    name: {
      short: agent.displayName.slice(0, 30),
      full: agent.displayName.slice(0, 100),
    },
    description: {
      short: agent.shortDescription.slice(0, 80),
      full: agent.fullDescription.slice(0, 4000),
    },
    accentColor: "#075FCE",
    copilotAgents: {
      declarativeAgents: [{ id: agentId, file: "declarativeAgent.json" }],
    },
    permissions: ["identity"],
    validDomains: [],
  };
  const generatedAgentConfig = {
    name: { default: agent.displayName },
    description: { default: agent.fullDescription },
    components: [componentId],
  };
  const existingAgents = await existingCopilotAgents(repo);
  const matchingAgentIndexes = existingAgents
    .map((agent, index) =>
      Array.isArray(agent.components) && agent.components.includes(componentId)
        ? index
        : -1,
    )
    .filter((index) => index >= 0);
  if (matchingAgentIndexes.length > 1) {
    throw new Error(
      "Existing Copilot agent configuration contains the component more than once.",
    );
  }
  const copilotAgents = [...existingAgents];
  if (matchingAgentIndexes.length === 0) {
    copilotAgents.push(generatedAgentConfig);
  } else {
    const index = matchingAgentIndexes[0]!;
    const currentAgent = copilotAgents[index]!;
    const currentName = isRecord(currentAgent.name) ? currentAgent.name : {};
    const currentDescription = isRecord(currentAgent.description)
      ? currentAgent.description
      : {};
    const currentComponents = Array.isArray(currentAgent.components)
      ? currentAgent.components
      : [];
    copilotAgents[index] = {
      ...currentAgent,
      name: { ...currentName, default: agent.displayName },
      description: { ...currentDescription, default: agent.fullDescription },
      components: [...new Set([...currentComponents, componentId])],
    };
  }
  const copilotConfig = {
    $schema:
      "../node_modules/@microsoft/spfx-heft-plugins/lib-commonjs/plugins/copilotAgentPlugin/copilot-agent.schema.json",
    agents: copilotAgents,
  };
  const files = [
    jsonFile("copilot/declarativeAgent.json", generatedAgent),
    jsonFile("copilot/ai-plugin.json", plugin),
    jsonFile("copilot/manifest.json", teamsManifest),
    jsonFile("config/copilot-agent.json", copilotConfig),
  ];

  const removalSet = new Set(plan.teamsHostsToRemove);
  const generatedFiles = [
    ...files,
    {
      path: "copilot/instruction.txt",
      contents: `${instruction}\n`,
    },
    {
      path: "copilot/color.png",
      contents: makeIcon(false),
    },
    {
      path: "copilot/outline.png",
      contents: makeIcon(true),
    },
  ];
  const modifiedWebpartManifest = replaceSupportedHosts(
    matchingWebparts[0]!.text,
    matchingWebparts[0]!.value,
    removalSet,
  );
  await Promise.all(
    generatedFiles.map(({ path, contents }) =>
      typeof contents === "string"
        ? writeProjectFile(repo, path, contents)
        : writeProjectAsset(repo, path, contents),
    ),
  );

  if (modifiedWebpartManifest !== matchingWebparts[0]!.text) {
    await writeProjectFile(
      repo,
      relative(repo, matchingWebparts[0]!.path),
      modifiedWebpartManifest,
    );
  }
  if (!validateReportWarnings(warnings)) {
    throw new Error(
      "Generated publisher warnings do not match the report schema.",
    );
  }
  await writeFile(
    resolve(output, "publisher-warnings.json"),
    `${JSON.stringify(warnings, null, 2)}\n`,
    "utf8",
  );
}
