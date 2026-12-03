import { execFile as execFileCallback } from "node:child_process";
import {
  access,
  lstat,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { promisify } from "node:util";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { MIN_SPFX_VERSION } from "../config.js";
import type {
  Component,
  CopilotComponent,
  DetectArtifact,
  Evidence,
  TeamsHost,
} from "../artifact-types/detect.js";
import { validateDetect } from "../schemas.js";

const execFile = promisify(execFileCallback);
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
const sourceExtensions = new Set([".js", ".jsx", ".mjs", ".ts", ".tsx"]);
const teamsHostNames = [
  "TeamsTab",
  "TeamsPersonalApp",
  "TeamsMeetingApp",
] as const;

type JsonRecord = Record<string, unknown>;

interface ManifestFile {
  path: string;
  text: string;
  value: JsonRecord;
}

export interface DetectOptions {
  repo: string;
  webpart?: string;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseJsonWithComments(text: string): unknown {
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
  return JSON.parse(output);
}

async function readJson(path: string, label: string): Promise<JsonRecord> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new Error(`Not an SPFx project: missing ${label}.`);
  }
  try {
    const value: unknown = JSON.parse(text);
    if (isRecord(value)) return value;
  } catch {
    // The error below gives the same actionable message for malformed files.
  }
  throw new Error(`Not an SPFx project: invalid ${label}.`);
}

async function assertCleanGitRepository(repo: string): Promise<void> {
  try {
    const { stdout } = await execFile(
      "git",
      ["-C", repo, "rev-parse", "--is-inside-work-tree"],
      { encoding: "utf8" },
    );
    if (stdout.trim() !== "true") {
      throw new Error("The requested folder is not inside a git work tree.");
    }
    const root = (
      await execFile("git", ["-C", repo, "rev-parse", "--show-toplevel"], {
        encoding: "utf8",
      })
    ).stdout.trim();
    const trackedArtifacts = await execFile(
      "git",
      ["-C", root, "ls-files", "--", ".spfx-copilot"],
      { encoding: "utf8" },
    );
    if (trackedArtifacts.stdout.trim()) {
      throw new Error(
        "The .spfx-copilot artifact directory must not contain tracked files or symbolic links.",
      );
    }
    await assertArtifactDirectoryHasNoSymlinks(join(root, ".spfx-copilot"));
    const excludePath = (
      await execFile(
        "git",
        ["-C", root, "rev-parse", "--git-path", "info/exclude"],
        {
          encoding: "utf8",
        },
      )
    ).stdout.trim();
    const excludeFile = resolve(root, excludePath);
    await mkdir(dirname(excludeFile), { recursive: true });
    let excludes = "";
    try {
      excludes = await readFile(excludeFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (!excludes.split(/\r?\n/).includes(".spfx-copilot/")) {
      await writeFile(
        excludeFile,
        `${excludes}${excludes && !excludes.endsWith("\n") ? "\n" : ""}.spfx-copilot/\n`,
        "utf8",
      );
    }
    const status = await execFile(
      "git",
      [
        "-C",
        repo,
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--",
        ".",
        ":(exclude).spfx-copilot/**",
      ],
      { encoding: "utf8" },
    );
    if (status.stdout.trim().length > 0) {
      throw new Error(
        "The git working tree is dirty. Commit or discard changes before continuing.",
      );
    }
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.startsWith("The git working tree is dirty.") ||
        error.message.startsWith(
          "The .spfx-copilot artifact directory must not",
        ))
    ) {
      throw error;
    }
    throw new Error("The requested folder must be inside a git work tree.");
  }
}

async function assertArtifactDirectoryHasNoSymlinks(
  directory: string,
): Promise<void> {
  let entries;
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(
        "The .spfx-copilot artifact directory must not contain tracked files or symbolic links.",
      );
    }
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(
        "The .spfx-copilot artifact directory must not contain tracked files or symbolic links.",
      );
    }
    if (entry.isDirectory()) await assertArtifactDirectoryHasNoSymlinks(path);
  }
}

async function findFiles(
  directory: string,
  predicate: (name: string) => boolean,
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = await Promise.all(
    entries
      .filter(
        (entry) => !entry.isDirectory() || !ignoredDirectories.has(entry.name),
      )
      .map(async (entry) => {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) return findFiles(path, predicate);
        return entry.isFile() && predicate(entry.name) ? [path] : [];
      }),
  );
  return paths.flat().sort();
}

function evidenceForLine(
  file: string,
  text: string,
  matcher: string,
): Evidence {
  const lines = text.split(/\r?\n/);
  const lineIndex = lines.findIndex((line) => line.includes(matcher));
  const line = lineIndex < 0 ? 1 : lineIndex + 1;
  return { file, startLine: line, endLine: line };
}

function dependencyVersion(
  packageJson: JsonRecord,
  packageName: string,
  sections = ["dependencies", "devDependencies", "peerDependencies"],
): string | undefined {
  for (const section of sections) {
    const dependencies = packageJson[section];
    if (!isRecord(dependencies)) continue;
    const version = readString(dependencies[packageName]);
    if (version) return version;
  }
  return undefined;
}

function parseVersion(value: string): {
  major: number;
  minor: number;
  patch: number;
  prerelease: boolean;
} | null {
  const match = value.match(/(?:^|[^\d])(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: Boolean(match[4]),
  };
}

function versionAtLeast(actual: string, minimum: string): boolean {
  const parsedActual = parseVersion(actual);
  const parsedMinimum = parseVersion(minimum);
  if (!parsedActual || !parsedMinimum) return false;
  for (const key of ["major", "minor", "patch"] as const) {
    if (parsedActual[key] !== parsedMinimum[key]) {
      return parsedActual[key] > parsedMinimum[key];
    }
  }
  return !parsedActual.prerelease || parsedMinimum.prerelease;
}

function majorVersion(value: string): number | undefined {
  return Number(value.match(/(?:^|[^\d])(\d+)/)?.[1]);
}

function componentName(value: JsonRecord, alias: string): string {
  const entries = value.preconfiguredEntries;
  if (Array.isArray(entries) && isRecord(entries[0])) {
    const title = entries[0].title;
    if (isRecord(title)) {
      const name = readString(title.default);
      if (name) return name;
    }
  }
  const items = value.items;
  if (Array.isArray(items) && isRecord(items[0])) {
    const title = items[0].title;
    if (isRecord(title)) {
      const name = readString(title.default);
      if (name) return name;
    }
  }
  return alias;
}

function componentType(value: JsonRecord): Component["type"] | undefined {
  switch (value.componentType) {
    case "WebPart":
    case "Extension":
    case "Library":
      return value.componentType;
    default:
      return undefined;
  }
}

function normalizedAlias(alias: string): string {
  return alias.replace(/(?:WebPart|CopilotComponent)$/i, "").toLowerCase();
}

function targetWebpart(
  copilot: JsonRecord,
  webparts: Component[],
): string | undefined {
  const explicitTarget =
    readString(copilot.targetWebpart) ??
    readString(copilot.webpartAlias) ??
    readString(copilot.webPart);
  if (explicitTarget) {
    return webparts.find((webpart) => webpart.alias === explicitTarget)?.alias;
  }
  const alias = readString(copilot.alias);
  if (!alias) return undefined;
  const match = webparts.filter(
    (webpart) => normalizedAlias(webpart.alias) === normalizedAlias(alias),
  );
  if (match.length === 1) return match[0]?.alias;
  return webparts.length === 1 ? webparts[0]?.alias : undefined;
}

function hasFluentImport(text: string, packageName: string): boolean {
  const escaped = packageName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?:from\\s*|import\\s*(?:\\(\\s*)?)[\\u0022']${escaped}(?:/[^\\u0022']*)?[\\u0022']`,
  ).test(text);
}

function fluentVersion(
  packageJson: JsonRecord,
  sourceFiles: { text: string }[],
): string | null {
  const usedV8 = sourceFiles.some((file) =>
    hasFluentImport(file.text, "@fluentui/react"),
  );
  const usedV9 = sourceFiles.some(
    (file) =>
      hasFluentImport(file.text, "@fluentui/react-components") ||
      hasFluentImport(file.text, "@fluentui/react-icons"),
  );
  const versions: string[] = [];
  if (usedV8) {
    versions.push(dependencyVersion(packageJson, "@fluentui/react") ?? "v8");
  }
  if (usedV9) {
    versions.push(
      dependencyVersion(packageJson, "@fluentui/react-components") ?? "v9",
    );
  }
  return versions.length ? versions.join(", ") : null;
}

async function loadManifests(repo: string): Promise<ManifestFile[]> {
  const paths = await findFiles(repo, (name) =>
    name.endsWith(".manifest.json"),
  );
  return Promise.all(
    paths.map(async (path) => {
      const text = await readFile(path, "utf8");
      let value: unknown;
      try {
        value = parseJsonWithComments(text);
      } catch {
        throw new Error(
          `Invalid component manifest: ${relative(repo, path).split(sep).join("/")}.`,
        );
      }
      if (!isRecord(value)) {
        throw new Error(
          `Invalid component manifest: ${relative(repo, path).split(sep).join("/")}.`,
        );
      }
      return { path, text, value };
    }),
  );
}

export async function detectProject(
  options: DetectOptions,
): Promise<DetectArtifact> {
  const repo = resolve(options.repo);
  await access(repo).catch(() => {
    throw new Error("The requested folder does not exist.");
  });
  await assertCleanGitRepository(repo);

  const yo = await readJson(resolve(repo, ".yo-rc.json"), ".yo-rc.json");
  const generator = yo["@microsoft/generator-sharepoint"];
  if (!isRecord(generator)) {
    throw new Error(
      "Not an SPFx project: .yo-rc.json does not contain @microsoft/generator-sharepoint.",
    );
  }
  const solution = await readJson(
    resolve(repo, "config/package-solution.json"),
    "config/package-solution.json",
  );
  if (!isRecord(solution.solution)) {
    throw new Error(
      "Not an SPFx project: config/package-solution.json has no solution.",
    );
  }
  const packageJson = await readJson(
    resolve(repo, "package.json"),
    "package.json",
  );
  const spfxVersion =
    dependencyVersion(packageJson, "@microsoft/sp-core-library", [
      "dependencies",
      "devDependencies",
    ]) ?? readString(generator.version);
  if (!spfxVersion) {
    throw new Error("Not an SPFx project: SPFx version is missing.");
  }
  if (!versionAtLeast(spfxVersion, MIN_SPFX_VERSION)) {
    throw new Error(
      `SPFx ${spfxVersion} is below ${MIN_SPFX_VERSION}. Upgrade SPFx before continuing.`,
    );
  }
  const reactVersion =
    dependencyVersion(packageJson, "react") ??
    dependencyVersion(packageJson, "react-dom");
  if (!reactVersion || majorVersion(reactVersion) !== 18) {
    throw new Error(
      `React ${reactVersion ?? "is not declared"} is not React 18. Upgrade React to version 18 before continuing.`,
    );
  }
  const manifests = await loadManifests(repo);
  if (manifests.length === 0) {
    throw new Error(
      "Not an SPFx project: no *.manifest.json files were found.",
    );
  }
  const manifestComponents = manifests.flatMap((manifest) => {
    const type = componentType(manifest.value);
    const alias = readString(manifest.value.alias);
    if (!type || !alias) return [];
    const file = relative(repo, manifest.path).split(sep).join("/");
    return [
      {
        component: {
          alias,
          name: componentName(manifest.value, alias),
          type,
          evidence: [evidenceForLine(file, manifest.text, `"componentType"`)],
        } satisfies Component,
        manifest,
      },
    ];
  });
  const components = manifestComponents.map(({ component }) => component);
  if (manifestComponents.length === 0) {
    throw new Error(
      "Not an SPFx project: no supported SPFx components were found in its manifests.",
    );
  }

  const webparts = components.filter(
    (component) => component.type === "WebPart",
  );
  if (webparts.length === 0) {
    throw new Error("This SPFx solution has no webparts to convert.");
  }
  let selectedWebpart: Component;
  if (webparts.length === 1) {
    selectedWebpart = webparts[0]!;
    if (options.webpart && options.webpart !== selectedWebpart.alias) {
      throw new Error(
        `Unknown webpart "${options.webpart}". Available aliases: ${selectedWebpart.alias}.`,
      );
    }
  } else {
    if (!options.webpart) {
      throw new Error(
        `This solution has multiple webparts. Pass --webpart <alias>; available aliases: ${webparts.map((webpart) => webpart.alias).join(", ")}.`,
      );
    }
    const found = webparts.find((webpart) => webpart.alias === options.webpart);
    if (!found) {
      throw new Error(
        `Unknown webpart "${options.webpart}". Available aliases: ${webparts.map((webpart) => webpart.alias).join(", ")}.`,
      );
    }
    selectedWebpart = found;
  }

  const sourcePaths = await findFiles(repo, (name) =>
    sourceExtensions.has(name.slice(name.lastIndexOf("."))),
  );
  const sourceFiles = await Promise.all(
    sourcePaths.map(async (path) => ({
      text: await readFile(path, "utf8"),
    })),
  );
  const teamsHosts: TeamsHost[] = [];
  for (const { component, manifest } of manifestComponents) {
    if (component.type !== "WebPart") continue;
    for (const host of teamsHostNames) {
      const hosts = manifest.value.supportedHosts;
      if (Array.isArray(hosts) && hosts.includes(host)) {
        const file = relative(repo, manifest.path).split(sep).join("/");
        teamsHosts.push({
          host,
          evidence: [evidenceForLine(file, manifest.text, `"${host}"`)],
        });
      }
    }
  }

  const copilotComponents: CopilotComponent[] = [];
  for (const manifest of manifests) {
    if (manifest.value.componentType !== "CopilotComponent") continue;
    const alias = readString(manifest.value.alias);
    if (!alias) continue;
    const target = targetWebpart(manifest.value, webparts);
    if (!target) continue;
    const file = relative(repo, manifest.path).split(sep).join("/");
    copilotComponents.push({
      name: alias,
      targetWebpart: target,
      evidence: [evidenceForLine(file, manifest.text, `"componentType"`)],
    });
  }
  if (
    copilotComponents.some(
      (component) => component.targetWebpart === selectedWebpart.alias,
    )
  ) {
    throw new Error(
      `A Copilot component already targets webpart "${selectedWebpart.alias}".`,
    );
  }

  const artifact: DetectArtifact = {
    schemaVersion: "1.0.0",
    project: readString(packageJson.name) ?? basename(repo),
    spfxVersion,
    reactVersion,
    fluentUiVersion: fluentVersion(packageJson, sourceFiles),
    pnpjsVersion:
      dependencyVersion(packageJson, "@pnp/sp") ??
      dependencyVersion(packageJson, "@pnp/graph") ??
      dependencyVersion(packageJson, "@pnp/core") ??
      null,
    selectedWebpart: selectedWebpart.alias,
    components,
    teamsHosts,
    copilotComponents,
  };
  if (!validateDetect(artifact)) {
    throw new Error(
      "Detected project information does not match the detect schema.",
    );
  }
  return artifact;
}
