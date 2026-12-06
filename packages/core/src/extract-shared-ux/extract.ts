import { execFile as execFileCallback } from "node:child_process";
import {
  access,
  lstat,
  mkdir,
  readdir,
  rename,
  readFile,
} from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import {
  Project,
  SyntaxKind,
  type ImportDeclaration,
  type SourceFile,
} from "ts-morph";
import type {
  AnalysisArtifact,
  FileFinding,
} from "../artifact-types/analysis.js";
import type { BaselineArtifact } from "../artifact-types/baseline.js";
import type { PlanArtifact } from "../artifact-types/plan.js";
import { assertPlanApprovalHash } from "../plan/plan.js";
import {
  validateAnalysis,
  validateBaseline,
  validatePlan,
} from "../schemas.js";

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
const styleExtensions = new Set([".css", ".scss", ".sass", ".less"]);

interface FileMove {
  source: string;
  destination: string;
  finding: FileFinding;
  alreadyMoved: boolean;
}

function normalized(path: string): string {
  return path.split(sep).join("/");
}

function pathWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function sharedDirectory(role: string): string {
  if (role === "model") return "models";
  if (role === "service") return "services";
  return "components";
}

function appName(webpart: string): string {
  const words = webpart
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const name = words
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join("");
  const componentName = name.replace(/WebPart$/, "");
  return `${componentName || "Shared"}App`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
}

async function sourcePaths(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .filter(
        (entry) => !entry.isDirectory() || !ignoredDirectories.has(entry.name),
      )
      .map(async (entry) => {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) return sourcePaths(path);
        return entry.isFile() && /\.(?:[cm]?ts|tsx)$/i.test(entry.name)
          ? [path]
          : [];
      }),
  );
  return nested.flat();
}

async function createProject(repo: string): Promise<Project> {
  const config = resolve(repo, "tsconfig.json");
  const project = (await exists(config))
    ? new Project({
        tsConfigFilePath: config,
        skipAddingFilesFromTsConfig: true,
      })
    : new Project({ skipAddingFilesFromTsConfig: true });
  const files = await sourcePaths(repo);
  project.addSourceFilesAtPaths(files);
  return project;
}

function movePath(repo: string, finding: FileFinding): FileMove {
  const filePath = finding.path.replace(/\\/g, "/");
  const pathSegments = filePath.split("/");
  const source = resolve(repo, ...pathSegments);
  if (
    !filePath.startsWith("src/") ||
    pathSegments.some(
      (segment) => !segment || segment === "." || segment === "..",
    ) ||
    !pathWithin(repo, source) ||
    normalized(relative(repo, source)).startsWith("src/shared/")
  ) {
    throw new Error(
      `Refusing to move a file outside the approved UX source: ${finding.path}`,
    );
  }
  const destination = resolve(
    repo,
    "src",
    "shared",
    sharedDirectory(finding.role),
    pathSegments.at(-1)!,
  );
  return { source, destination, finding, alreadyMoved: false };
}

async function assertNoSymlinkPath(repo: string, path: string): Promise<void> {
  let current = repo;
  for (const segment of relative(repo, path).split(sep)) {
    current = resolve(current, segment);
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new Error(
          `Refusing to follow a symbolic link: ${normalized(relative(repo, current))}`,
        );
      }
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return;
      }
      throw error;
    }
  }
}

function findStyleTarget(
  importer: string,
  specifier: string,
  moves: Map<string, FileMove>,
): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = resolve(dirname(importer), specifier);
  const candidates = [base];
  if (!extname(base)) {
    for (const extension of styleExtensions)
      candidates.push(`${base}${extension}`);
    for (const extension of styleExtensions) {
      candidates.push(resolve(base, `index${extension}`));
    }
  }
  return candidates.find((candidate) => {
    const move = moves.get(normalized(candidate));
    return move && styleExtensions.has(extname(candidate).toLowerCase());
  });
}

function relativeSpecifier(fromFile: string, toFile: string): string {
  let specifier = normalized(relative(dirname(fromFile), toFile));
  if (!specifier.startsWith(".")) specifier = `./${specifier}`;
  return specifier;
}

function movedSpecifier(
  fromFile: string,
  toFile: string,
  originalSpecifier: string,
): string {
  const specifier = relativeSpecifier(fromFile, toFile);
  if (
    /\.(?:[cm]?tsx?)$/i.test(toFile) &&
    !/\.(?:[cm]?tsx?)$/i.test(originalSpecifier)
  ) {
    return specifier.replace(/\.(?:[cm]?tsx?)$/i, "");
  }
  return specifier;
}

function componentExport(
  sourceFile: SourceFile,
  preferred: string[] = [],
): { name: string; isDefault: boolean } | undefined {
  const declarations = sourceFile.getExportedDeclarations();
  for (const name of preferred) {
    const nodes = declarations.get(name);
    if (
      nodes?.some(
        (node) =>
          node.getDescendantsOfKind(SyntaxKind.JsxElement).length > 0 ||
          node.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement).length >
            0,
      )
    ) {
      return { name, isDefault: false };
    }
  }
  for (const [name, nodes] of declarations) {
    if (
      name !== "default" &&
      nodes.some(
        (node) =>
          node.getDescendantsOfKind(SyntaxKind.JsxElement).length > 0 ||
          node.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement).length >
            0,
      )
    ) {
      return { name, isDefault: false };
    }
  }
  if (declarations.has("default")) return { name: "default", isDefault: true };
  const first = [...declarations.keys()].find(
    (name) => name !== "default" && !/^I[A-Z]/.test(name),
  );
  return first ? { name: first, isDefault: false } : undefined;
}

function componentCandidates(
  analysis: AnalysisArtifact,
  project: Project,
  repo: string,
  moves: Map<string, FileMove>,
): Array<{ sourceFile: SourceFile; finding: FileFinding }> {
  return analysis.uxFiles
    .filter(
      ({ role, path }) =>
        role === "component" &&
        /\.(?:[cm]?tsx?)$/i.test(path) &&
        !/\.(?:test|spec)\./i.test(path),
    )
    .map((finding) => {
      const source = resolve(repo, finding.path);
      const moved = moves.get(normalized(source));
      return {
        sourceFile:
          project.getSourceFile(source) ??
          (moved ? project.getSourceFile(moved.destination) : undefined),
        finding,
      };
    })
    .filter(
      (
        candidate,
      ): candidate is { sourceFile: SourceFile; finding: FileFinding } =>
        candidate.sourceFile !== undefined,
    );
}

function importedComponent(
  project: Project,
  candidates: ReturnType<typeof componentCandidates>,
  analysis: AnalysisArtifact,
  repo: string,
):
  | {
      sourceFile: SourceFile;
      finding: FileFinding;
      preferred: string[];
    }
  | undefined {
  const candidatePaths = new Set(
    candidates.map(({ sourceFile }) => normalized(sourceFile.getFilePath())),
  );
  const webpartFiles = analysis.hostFiles
    .filter(({ role }) => role === "webpart")
    .map(({ path }) => project.getSourceFile(resolve(repo, path)))
    .filter((sourceFile): sourceFile is SourceFile => sourceFile !== undefined);

  const importedCandidates: Array<{
    sourceFile: SourceFile;
    finding: FileFinding;
    preferred: string[];
    score: number;
  }> = [];
  for (const webpartFile of webpartFiles) {
    for (const declaration of webpartFile.getImportDeclarations()) {
      const imported = declaration.getModuleSpecifierSourceFile();
      if (
        !imported ||
        !candidatePaths.has(normalized(imported.getFilePath()))
      ) {
        continue;
      }
      const preferred = [
        ...declaration
          .getNamedImports()
          .map((specifier) => specifier.getName()),
        ...(declaration.getDefaultImport() ? ["default"] : []),
      ];
      const basename = imported.getBaseNameWithoutExtension();
      const score =
        (/(?:app|view|component|root)$/i.test(basename) ? 2 : 0) +
        (preferred.some((name) => /(?:app|view|component|root)$/i.test(name))
          ? 1
          : 0);
      const candidate = candidates.find(
        ({ sourceFile }) =>
          normalized(sourceFile.getFilePath()) ===
          normalized(imported.getFilePath()),
      );
      if (candidate) {
        importedCandidates.push({
          sourceFile: imported,
          finding: candidate.finding,
          preferred,
          score,
        });
      }
    }
  }
  importedCandidates.sort((left, right) => right.score - left.score);
  const imported = importedCandidates[0];
  if (imported) {
    return {
      sourceFile: imported.sourceFile,
      finding: imported.finding,
      preferred: imported.preferred,
    };
  }
  const fallback = candidates[0];
  return fallback
    ? {
        sourceFile: fallback.sourceFile,
        finding: fallback.finding,
        preferred: [],
      }
    : undefined;
}

function appSource(
  name: string,
  rootPath: string,
  rootExport: { name: string; isDefault: boolean },
  appPath: string,
): string {
  let rootSpecifier = normalized(relative(dirname(appPath), rootPath)).replace(
    /\.(?:[cm]?tsx?)$/i,
    "",
  );
  if (!rootSpecifier.startsWith(".")) rootSpecifier = `./${rootSpecifier}`;
  const componentImport = rootExport.isDefault
    ? `import SharedRoot from "${rootSpecifier}";`
    : `import { ${rootExport.name} as SharedRoot } from "${rootSpecifier}";`;
  return `import * as React from "react";
${componentImport}

export interface I${name}Props extends Omit<React.ComponentProps<typeof SharedRoot>, "mode"> {
  mode: "compact" | "full";
}

export function ${name}(props: I${name}Props): React.ReactElement {
  return <SharedRoot {...props} />;
}
`;
}

function assertNoTypeAssertions(sourceFile: SourceFile): void {
  if (
    sourceFile.getDescendantsOfKind(SyntaxKind.AsExpression).length ||
    sourceFile.getDescendantsOfKind(SyntaxKind.TypeAssertionExpression).length
  ) {
    throw new Error("Shared app wrapper must not contain type assertions.");
  }
}

function existingAppIsValid(sourceFile: SourceFile, name: string): boolean {
  return (
    sourceFile.getExportedDeclarations().has(name) &&
    /\bmode\s*:/i.test(sourceFile.getFullText())
  );
}

export interface ExtractSharedUxOptions {
  repo: string;
  out: string;
}

export interface ExtractSharedUxResult {
  movedFiles: string[];
  appFile: string;
}

export async function extractSharedUx({
  repo: repository,
  out,
}: ExtractSharedUxOptions): Promise<ExtractSharedUxResult> {
  const repo = resolve(repository);
  const output = resolve(out);
  const [analysisValue, planValue] = await Promise.all([
    readFile(resolve(output, "analysis.json"), "utf8").then(
      (contents) => JSON.parse(contents) as unknown,
    ),
    readFile(resolve(output, "plan.json"), "utf8").then(
      (contents) => JSON.parse(contents) as unknown,
    ),
  ]);
  if (!validateAnalysis(analysisValue)) {
    throw new Error("Input analysis artifact does not match its schema.");
  }
  if (!validatePlan(planValue)) {
    throw new Error("Input plan artifact does not match its schema.");
  }
  const analysis = analysisValue as AnalysisArtifact;
  const plan = planValue as PlanArtifact;
  if (!plan.approved) {
    throw new Error("Approve the plan before extracting shared UX.");
  }
  assertPlanApprovalHash(plan);
  if (plan.webpart !== analysis.webpart) {
    throw new Error("Plan and analysis artifacts target different webparts.");
  }
  const baselineValue: unknown = JSON.parse(
    await readFile(resolve(output, "baseline.json"), "utf8"),
  );
  if (!validateBaseline(baselineValue)) {
    throw new Error("Input baseline artifact does not match its schema.");
  }
  const baseline = baselineValue as BaselineArtifact;
  if (baseline.webpart !== plan.webpart || baseline.build.status !== "passed") {
    throw new Error(
      "Extraction requires a passed build baseline for the selected webpart.",
    );
  }
  let currentBranch: string;
  try {
    const { stdout } = await execFile(
      "git",
      ["-C", repo, "branch", "--show-current"],
      { encoding: "utf8" },
    );
    currentBranch = stdout.trim();
  } catch {
    throw new Error("Extraction requires the baseline git branch.");
  }
  if (!currentBranch || currentBranch !== baseline.branch) {
    throw new Error(
      `Current branch "${currentBranch || "(detached)"}" does not match baseline branch "${baseline.branch}".`,
    );
  }

  const findings = new Map(
    analysis.uxFiles.map((finding) => [finding.path, finding]),
  );
  const moves = new Map<string, FileMove>();
  const destinations = new Set<string>();
  for (const path of plan.filesToMoveToShared) {
    const finding = findings.get(path);
    if (!finding) {
      throw new Error(`Plan includes a file not identified as UX: ${path}`);
    }
    const move = movePath(repo, finding);
    if (moves.has(normalized(move.source))) {
      throw new Error(
        `Plan lists the same source file more than once: ${path}`,
      );
    }
    if (destinations.has(normalized(move.destination).toLowerCase())) {
      throw new Error(
        `Multiple UX files map to the same shared destination: ${normalized(relative(repo, move.destination))}`,
      );
    }
    await assertNoSymlinkPath(repo, move.source);
    await assertNoSymlinkPath(repo, move.destination);
    const sourceExists = await exists(move.source);
    const destinationExists = await exists(move.destination);
    if (sourceExists && destinationExists) {
      throw new Error(
        `Shared UX destination already exists: ${normalized(relative(repo, move.destination))}`,
      );
    }
    if (!sourceExists && !destinationExists) {
      throw new Error(`UX source does not exist: ${path}`);
    }
    const info = await lstat(sourceExists ? move.source : move.destination);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error(`UX source must be a regular file: ${path}`);
    }
    if (
      !/\.(?:[cm]?tsx?)$/i.test(path) &&
      !styleExtensions.has(extname(path).toLowerCase())
    ) {
      throw new Error(`Unsupported UX file type: ${path}`);
    }
    move.alreadyMoved = !sourceExists;
    moves.set(normalized(move.source), move);
    destinations.add(normalized(move.destination).toLowerCase());
  }

  const project = await createProject(repo);
  const candidates = componentCandidates(analysis, project, repo, moves);
  const selected = importedComponent(project, candidates, analysis, repo);
  if (!selected) {
    throw new Error(
      "Could not identify the webpart's existing root UX component.",
    );
  }
  const rootExport = componentExport(selected.sourceFile, selected.preferred);
  if (!rootExport) {
    throw new Error("Could not identify an exported root component.");
  }
  const app = appName(plan.webpart);
  const appPath = resolve(repo, "src/shared/components", `${app}.tsx`);
  const selectedOriginalPath = resolve(repo, selected.finding.path);
  const selectedMove = moves.get(normalized(selectedOriginalPath));
  const alreadyShared = normalized(
    relative(repo, selectedOriginalPath),
  ).startsWith("src/shared/");
  if (!selectedMove && !alreadyShared) {
    throw new Error("The approved plan must include the root UX component.");
  }
  const rootPath =
    selectedMove?.destination ?? selected.sourceFile.getFilePath();
  const existingApp = project.getSourceFile(appPath);
  if (normalized(rootPath) === normalized(appPath)) {
    if (selectedMove && !selectedMove.alreadyMoved) {
      throw new Error(
        `The root UX component conflicts with the generated shared app: ${normalized(relative(repo, appPath))}`,
      );
    }
    if (!existingAppIsValid(selected.sourceFile, app)) {
      throw new Error(
        `The existing shared app does not expose the required mode contract: ${normalized(relative(repo, appPath))}`,
      );
    }
  } else {
    if (
      [...moves.values()].some(
        ({ destination }) => normalized(destination) === normalized(appPath),
      )
    ) {
      throw new Error(
        `A moved UX file conflicts with the generated shared app: ${normalized(relative(repo, appPath))}`,
      );
    }
    if (existingApp && !existingAppIsValid(existingApp, app)) {
      throw new Error(
        `Refusing to overwrite an existing shared app: ${normalized(relative(repo, appPath))}`,
      );
    }
    if (existingApp) assertNoTypeAssertions(existingApp);
  }

  const importUpdates: Array<{
    declaration: ImportDeclaration;
    fromFile: string;
    toFile: string;
    originalSpecifier: string;
  }> = [];
  for (const sourceFile of project.getSourceFiles()) {
    for (const declaration of sourceFile.getImportDeclarations()) {
      const originalSpecifier = declaration.getModuleSpecifierValue();
      const styleTarget = findStyleTarget(
        sourceFile.getFilePath(),
        originalSpecifier,
        moves,
      );
      const sourceTarget = declaration.getModuleSpecifierSourceFile();
      const targetMove = styleTarget
        ? moves.get(normalized(styleTarget))
        : sourceTarget
          ? moves.get(normalized(sourceTarget.getFilePath()))
          : undefined;
      if (!targetMove || targetMove.alreadyMoved) continue;

      const sourceMove = moves.get(normalized(sourceFile.getFilePath()));
      importUpdates.push({
        declaration,
        fromFile:
          sourceMove && !sourceMove.alreadyMoved
            ? sourceMove.destination
            : sourceFile.getFilePath(),
        toFile: targetMove.destination,
        originalSpecifier,
      });
    }
  }

  for (const update of importUpdates) {
    update.declaration.setModuleSpecifier(
      movedSpecifier(update.fromFile, update.toFile, update.originalSpecifier),
    );
  }

  for (const move of moves.values()) {
    await mkdir(dirname(move.destination), { recursive: true });
  }
  let appSourceFile = project.getSourceFile(appPath);
  if (normalized(rootPath) !== normalized(appPath)) {
    if (!appSourceFile) {
      appSourceFile = project.createSourceFile(
        appPath,
        appSource(app, rootPath, rootExport, appPath),
      );
      assertNoTypeAssertions(appSourceFile);
    }
  }

  await project.save();
  for (const move of moves.values()) {
    if (move.alreadyMoved) continue;
    await rename(move.source, move.destination);
  }
  return {
    movedFiles: [...moves.values()].map(({ destination }) =>
      normalized(relative(repo, destination)),
    ),
    appFile: normalized(relative(repo, appPath)),
  };
}
