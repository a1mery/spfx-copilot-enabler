import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, relative, sep } from "node:path";
import { Ajv } from "ajv";
import addFormatsModule from "ajv-formats";
import manifestSchema from "../../../../schemas/copilot-component.schema.json" with { type: "json" };
import projectSchema from "../../../../schemas/generated-project.schema.json" with { type: "json" };
import { assertPlanApprovalHash } from "../plan/plan.js";
import { validatePlan } from "../schemas.js";
import { adapterPropNames, adapterSource } from "./templates/adapter.js";
import { propertiesSource } from "./templates/properties.js";
import { validateAppProps } from "./validateAppProps.js";

const ajv = new Ajv({ allErrors: true });
addFormatsModule.default(ajv);
const validateManifest = ajv.compile(manifestSchema);
ajv.addSchema(projectSchema);
const validateConfig = ajv.getSchema(
  `${projectSchema.$id}#/definitions/config`,
)!;
const validatePackage = ajv.getSchema(
  `${projectSchema.$id}#/definitions/package`,
)!;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function noSymlinks(root: string, path: string): Promise<void> {
  let current = root;
  for (const segment of relative(root, path).split(sep)) {
    current = resolve(current, segment);
    if (!(await exists(current))) return;
    if ((await lstat(current)).isSymbolicLink())
      throw new Error(`Refusing symbolic link: ${current}`);
  }
}

export async function generateCopilotComponent(
  repoPath: string,
  outPath: string,
): Promise<{ files: string[]; addedDependencies: Record<string, string> }> {
  const repo = resolve(repoPath);
  const plan: unknown = JSON.parse(
    await readFile(resolve(outPath, "plan.json"), "utf8"),
  );
  if (!validatePlan(plan))
    throw new Error("Plan artifact does not match its schema.");
  if (!plan.approved)
    throw new Error(
      "Approve plan.json before generating the Copilot component.",
    );
  assertPlanApprovalHash(plan);
  if (plan.verdict === "Don't add" && !plan.override?.reason.trim())
    throw new Error("An approved override is required.");
  if (
    !plan.tools.length ||
    new Set(plan.tools.map((tool) => tool.name)).size !== plan.tools.length
  )
    throw new Error("A plan requires unique tools.");
  const name = plan.webpart
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join("")
    .replace(/WebPart$/, "");
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name))
    throw new Error("Invalid webpart name.");
  const folder = name[0]!.toLowerCase() + name.slice(1);
  const directory = resolve(repo, "src/copilotComponents", folder);
  await noSymlinks(repo, directory);
  if (await exists(directory))
    throw new Error(`Refusing to overwrite ${directory}`);
  const configPath = resolve(repo, "config/config.json");
  const packagePath = resolve(repo, "package.json");
  const gitignorePath = resolve(repo, ".gitignore");
  await noSymlinks(repo, configPath);
  await noSymlinks(repo, packagePath);
  await noSymlinks(repo, gitignorePath);
  const gitignore = (await exists(gitignorePath))
    ? await readFile(gitignorePath, "utf8")
    : "";
  const ignoreLines = gitignore.split(/\r?\n/);
  const missingIgnoreEntries = [
    "teams/*.zip",
    "teams/.copilot-agent-hotfix.json",
  ].filter((entry) => !ignoreLines.includes(entry));
  const newline = gitignore.includes("\r\n") ? "\r\n" : "\n";
  const updatedGitignore =
    gitignore +
    (gitignore && !gitignore.endsWith("\n") && missingIgnoreEntries.length
      ? newline
      : "") +
    (missingIgnoreEntries.length
      ? `${missingIgnoreEntries.join(newline)}${newline}`
      : "");
  const config: unknown = JSON.parse(await readFile(configPath, "utf8"));
  const pkg: unknown = JSON.parse(await readFile(packagePath, "utf8"));
  if (
    !isRecord(config) ||
    !isRecord(config.bundles) ||
    !isRecord(config.localizedResources)
  )
    throw new Error(
      "Invalid config/config.json: expected bundles and localizedResources objects.",
    );
  if (!isRecord(pkg) || !isRecord(pkg.dependencies))
    throw new Error("Invalid package.json: expected dependencies object.");
  const bundleName = `${name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()}-copilot-component`;
  const stringsName = `${name}CopilotComponentStrings`;
  if (
    Object.hasOwn(config.bundles, bundleName) ||
    Object.hasOwn(config.localizedResources, stringsName)
  )
    throw new Error("Copilot bundle or localized resource already exists.");
  const coreVersion = pkg.dependencies["@microsoft/sp-core-library"];
  if (typeof coreVersion !== "string" || !coreVersion.trim())
    throw new Error(
      "package.json must declare @microsoft/sp-core-library in dependencies.",
    );
  const versions: Record<string, string> = {
    "@microsoft/sp-copilot-component": coreVersion,
    zod: "4.6.6",
    "zod-to-json-schema": "3.25.2",
  };
  const fluentV9 = Object.hasOwn(
    pkg.dependencies,
    "@fluentui/react-components",
  );
  if (!fluentV9) versions["@fluentui/react"] = "8.122.6";
  const addedDependencies: Record<string, string> = {};
  for (const [dependency, version] of Object.entries(versions)) {
    const existing = pkg.dependencies[dependency];
    if (existing === undefined) {
      pkg.dependencies[dependency] = version;
      addedDependencies[dependency] = version;
    } else if (typeof existing !== "string" || !existing.trim()) {
      throw new Error(`Invalid dependency version for ${dependency}.`);
    } else if (
      dependency === "@microsoft/sp-copilot-component" &&
      existing !== coreVersion
    ) {
      throw new Error(
        "@microsoft/sp-copilot-component must match @microsoft/sp-core-library.",
      );
    }
  }
  config.bundles[bundleName] = {
    components: [
      {
        entrypoint: `./lib/copilotComponents/${folder}/${name}CopilotComponent.js`,
        manifest: `./src/copilotComponents/${folder}/${name}CopilotComponent.manifest.json`,
      },
    ],
  };
  config.localizedResources[stringsName] =
    `lib/copilotComponents/${folder}/loc/{locale}.js`;
  if (!validateConfig(config) || !validatePackage(pkg))
    throw new Error(
      "Generated project configuration does not match its schema.",
    );
  const app = resolve(repo, "src/shared/components", `${name}App.tsx`);
  await noSymlinks(repo, app);
  if (!(await exists(app))) throw new Error(`Shared app not found: ${app}`);
  const provider = resolve(
    repo,
    "src/shared/components",
    `${name}ThemeProvider.tsx`,
  );
  await noSymlinks(repo, provider);
  const hasProvider = await exists(provider);
  const toolInputs = plan.propertyMapping.filter(
    ({ category }) => category === "toolInput",
  );
  const toolPropertySchemas = new Map<string, string>();
  for (const { inputSchema } of plan.tools) {
    if (
      typeof inputSchema.properties !== "object" ||
      inputSchema.properties === null ||
      Array.isArray(inputSchema.properties)
    )
      continue;
    for (const [property, schema] of Object.entries(inputSchema.properties)) {
      const signature = JSON.stringify(schema);
      if (
        toolPropertySchemas.has(property) &&
        toolPropertySchemas.get(property) !== signature
      )
        throw new Error(`Conflicting tool schemas for "${property}".`);
      toolPropertySchemas.set(property, signature);
    }
  }
  for (const { property } of toolInputs) {
    if (
      !plan.tools.some(
        ({ inputSchema }) =>
          typeof inputSchema.properties === "object" &&
          inputSchema.properties !== null &&
          Object.hasOwn(inputSchema.properties, property),
      )
    ) {
      throw new Error(`Tool input "${property}" is missing from tool schemas.`);
    }
  }
  if (
    new Set(plan.propertyMapping.map(({ property }) => property)).size !==
    plan.propertyMapping.length
  )
    throw new Error("Duplicate property mapping.");
  if (
    plan.propertyMapping.some(({ property }) =>
      ["__proto__", "constructor", "prototype"].includes(property),
    )
  )
    throw new Error("Unsafe property name.");
  const properties = propertiesSource(name, plan.tools);
  const adapter = adapterSource(
    name,
    plan.propertyMapping,
    hasProvider,
    fluentV9,
  );
  validateAppProps(
    repo,
    app,
    `${name}App`,
    adapterPropNames(plan.propertyMapping),
  );
  const manifest = {
    $schema:
      "https://developer.microsoft.com/json-schemas/spfx/client-side-component-manifest.schema.json",
    id: randomUUID(),
    alias: `${name}CopilotComponent`,
    componentType: "CopilotComponent",
    copilotType: "Ux",
    version: "*",
    manifestVersion: 2,
    capabilities: {
      availableDisplayModes: [
        ...new Set(plan.tools.flatMap((tool) => tool.displayModes)),
      ],
    },
    tools: plan.tools.map((tool, index) => ({
      name: tool.name,
      description: { default: tool.description },
      propertiesSchema: {
        id: `$../../../lib/copilotComponents/${folder}/${name}CopilotComponentProperties.js:${index === 0 ? "default" : `toolSchema${index}`};`,
      },
    })),
  };
  if (!validateManifest(manifest))
    throw new Error("Generated manifest does not match its schema.");
  const files: Record<string, string> = {
    [`${name}CopilotComponent.manifest.json`]: `${JSON.stringify(manifest, null, 2)}\n`,
    [`${name}CopilotComponentProperties.ts`]: properties,
    [`${name}CopilotComponent.tsx`]: adapter,
    "loc/en-us.js": `define([], function() { return { "ExpandToFullscreenTitle": "Expand to fullscreen" }; });\n`,
    "loc/mystrings.d.ts": `declare interface I${name}CopilotComponentStrings { ExpandToFullscreenTitle: string; }\ndeclare module "${name}CopilotComponentStrings" { const strings: I${name}CopilotComponentStrings; export = strings; }\n`,
  };
  await mkdir(resolve(directory, "loc"), { recursive: true });
  await Promise.all(
    Object.entries(files).map(([path, content]) =>
      writeFile(resolve(directory, path), content, { flag: "wx" }),
    ),
  );
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
  if (Object.keys(addedDependencies).length)
    await writeFile(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);
  if (missingIgnoreEntries.length)
    await writeFile(gitignorePath, updatedGitignore);
  return {
    files: Object.keys(files).map((path) =>
      relative(repo, resolve(directory, path)).split(sep).join("/"),
    ),
    addedDependencies,
  };
}
