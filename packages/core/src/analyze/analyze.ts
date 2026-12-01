import { access, readFile, readdir } from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";
import ts from "typescript";
import type {
  AnalysisArtifact,
  Evidence,
  HostCouplingFinding,
  LayeredComponentFinding,
} from "../artifact-types/analysis.js";
import { validateAnalysis } from "../schemas.js";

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
const sourceExtensions = new Set([
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
]);
const resolutionExtensions = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".scss",
  ".sass",
  ".css",
  ".less",
];
const layeredFluentNames = new Set([
  "Callout",
  "ContextualMenu",
  "Dialog",
  "Layer",
  "LayerHost",
  "Modal",
  "Panel",
  "TeachingBubble",
  "Coachmark",
  "TooltipHost",
]);
const hostSignals = [
  "context",
  "domElement",
  "displayMode",
  "dynamicData",
  "pageContext",
  "window",
  "document",
  "jQuery",
] as const;

type HostSignal = (typeof hostSignals)[number];
type JsonRecord = Record<string, unknown>;

interface SourceFile {
  path: string;
  text: string;
  source: ts.SourceFile;
}

function isReactComponentClass(node: ts.ClassDeclaration): boolean {
  return Boolean(
    node.heritageClauses?.some((clause) =>
      clause.types.some((type) =>
        /(?:React\.)?(?:Pure)?Component\b/.test(
          type.expression.getText(node.getSourceFile()),
        ),
      ),
    ),
  );
}

interface ComponentInfo {
  name: string;
  propVariables: Map<string, string>;
  propObjects: Set<string>;
}

interface PropFlow {
  fromComponent: string;
  fromProp: string;
  toComponent: string;
  toProp: string;
  evidence: Evidence;
}

interface SpreadFlow {
  fromComponent: string;
  spread: string;
  toComponent: string;
  evidence: Evidence;
}

interface ImportFlow {
  target: string;
  evidence: Evidence;
}

export interface AnalyzeOptions {
  repo: string;
  webpart?: string;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toRepoPath(repo: string, path: string): string {
  return relative(repo, path).split(sep).join("/");
}

function evidenceForNode(
  repo: string,
  file: SourceFile,
  node: ts.Node,
): Evidence {
  const start = file.source.getLineAndCharacterOfPosition(
    node.getStart(file.source),
  );
  const end = file.source.getLineAndCharacterOfPosition(node.getEnd());
  return {
    file: toRepoPath(repo, file.path),
    startLine: start.line + 1,
    endLine: end.line + 1,
  };
}

function evidenceForPath(repo: string, path: string, text: string): Evidence {
  const line =
    text.split(/\r?\n/).findIndex((item) => item.trim().length > 0) + 1;
  return {
    file: toRepoPath(repo, path),
    startLine: Math.max(line, 1),
    endLine: Math.max(line, 1),
  };
}

function evidenceForMatch(
  repo: string,
  path: string,
  text: string,
  match: string,
): Evidence {
  const line =
    text.split(/\r?\n/).findIndex((item) => item.includes(match)) + 1;
  return {
    file: toRepoPath(repo, path),
    startLine: Math.max(line, 1),
    endLine: Math.max(line, 1),
  };
}

async function findFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = await Promise.all(
    entries
      .filter(
        (entry) => !entry.isDirectory() || !ignoredDirectories.has(entry.name),
      )
      .map(async (entry) => {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) return findFiles(path);
        return entry.isFile() ? [path] : [];
      }),
  );
  return paths.flat().sort();
}

function sourceKind(path: string): ts.ScriptKind {
  switch (extname(path)) {
    case ".tsx":
    case ".jsx":
      return ts.ScriptKind.TSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

async function loadSources(paths: string[]): Promise<Map<string, SourceFile>> {
  const sources = new Map<string, SourceFile>();
  for (const path of paths) {
    if (!sourceExtensions.has(extname(path))) continue;
    const text = await readFile(path, "utf8");
    sources.set(path, {
      path,
      text,
      source: ts.createSourceFile(
        path,
        text,
        ts.ScriptTarget.Latest,
        true,
        sourceKind(path),
      ),
    });
  }
  return sources;
}

function className(node: ts.ClassLikeDeclaration): string | undefined {
  return node.name?.text;
}

function webpartEntries(sources: Map<string, SourceFile>): SourceFile[] {
  const entries: SourceFile[] = [];
  for (const file of sources.values()) {
    let found = false;
    const visit = (node: ts.Node): void => {
      if (
        ts.isClassDeclaration(node) &&
        node.heritageClauses?.some((clause) =>
          clause.types.some((type) =>
            type.expression
              .getText(file.source)
              .includes("BaseClientSideWebPart"),
          ),
        )
      ) {
        found = true;
      }
      if (!found) ts.forEachChild(node, visit);
    };
    visit(file.source);
    if (found) entries.push(file);
  }
  return entries;
}

function findWebpartClass(
  file: SourceFile,
  requested?: string,
): ts.ClassDeclaration | undefined {
  let match: ts.ClassDeclaration | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isClassDeclaration(node) &&
      node.heritageClauses?.some((clause) =>
        clause.types.some((type) =>
          type.expression
            .getText(file.source)
            .includes("BaseClientSideWebPart"),
        ),
      ) &&
      (!requested || className(node) === requested)
    ) {
      match = node;
    }
    ts.forEachChild(node, visit);
  };
  visit(file.source);
  return match;
}

function importSpecifiers(file: SourceFile): ImportFlow[] {
  const imports: ImportFlow[] = [];
  const add = (specifier: string, node: ts.Node): void => {
    imports.push({
      target: specifier,
      evidence: {
        file: "",
        startLine:
          file.source.getLineAndCharacterOfPosition(node.getStart(file.source))
            .line + 1,
        endLine:
          file.source.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
      },
    });
  };
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      add(node.moduleSpecifier.text, node);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      add(node.arguments[0].text, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(file.source);
  return imports;
}

async function resolveImportedFile(
  specifier: string,
  importer: string,
  compilerOptions: ts.CompilerOptions,
  allFiles: Set<string>,
): Promise<string | undefined> {
  const moduleResolution = ts.resolveModuleName(
    specifier,
    importer,
    compilerOptions,
    ts.sys,
  ).resolvedModule?.resolvedFileName;
  if (moduleResolution && allFiles.has(resolve(moduleResolution))) {
    return resolve(moduleResolution);
  }
  if (!specifier.startsWith(".")) return undefined;
  const base = resolve(dirname(importer), specifier);
  for (const extension of resolutionExtensions) {
    const candidate = `${base}${extension}`;
    if (allFiles.has(candidate)) return candidate;
  }
  for (const extension of resolutionExtensions.slice(1)) {
    const candidate = resolve(base, `index${extension}`);
    if (allFiles.has(candidate)) return candidate;
  }
  return undefined;
}

async function buildImportGraph(
  entry: SourceFile,
  sources: Map<string, SourceFile>,
  allFiles: Set<string>,
  repo: string,
  compilerOptions: ts.CompilerOptions,
): Promise<Map<string, Evidence>> {
  const reachable = new Map<string, Evidence>([
    [entry.path, evidenceForPath(repo, entry.path, entry.text)],
  ]);
  const queue = [entry.path];
  while (queue.length) {
    const path = queue.shift()!;
    const file = sources.get(path);
    if (!file) continue;
    for (const imported of importSpecifiers(file)) {
      const target = await resolveImportedFile(
        imported.target,
        file.path,
        compilerOptions,
        allFiles,
      );
      if (!target || reachable.has(target)) continue;
      imported.evidence.file = toRepoPath(repo, file.path);
      reachable.set(target, imported.evidence);
      queue.push(target);
    }
  }
  return reachable;
}

function loadCompilerOptions(repo: string): ts.CompilerOptions {
  const path = resolve(repo, "tsconfig.json");
  const config = ts.readConfigFile(path, ts.sys.readFile);
  if (config.error) return {};
  return ts.parseJsonConfigFileContent(config.config, ts.sys, repo, {}, path)
    .options;
}

function componentInfo(
  node: ts.FunctionLikeDeclaration | ts.ClassDeclaration,
  name: string,
): ComponentInfo {
  const propVariables = new Map<string, string>();
  const propObjects = new Set<string>();
  if (ts.isClassDeclaration(node)) {
    propObjects.add("this.props");
    const visit = (child: ts.Node): void => {
      if (ts.isJsxAttribute(child) && ts.isIdentifier(child.name)) {
        const expression = attributeValue(child);
        const key = expression && expressionProp(expression);
        if (key?.startsWith("this.props.")) {
          propVariables.set(key, child.name.text);
        }
      }
      ts.forEachChild(child, visit);
    };
    visit(node);
    return { name, propVariables, propObjects };
  }
  const parameter = node.parameters[0]?.name;
  if (parameter && ts.isObjectBindingPattern(parameter)) {
    for (const element of parameter.elements) {
      const key = element.propertyName
        ? element.propertyName.getText()
        : element.name.getText();
      if (ts.isIdentifier(element.name))
        propVariables.set(element.name.text, key);
    }
  } else if (parameter && ts.isIdentifier(parameter)) {
    const parameterName = parameter.text;
    propObjects.add(parameterName);
    const visit = (child: ts.Node): void => {
      if (
        ts.isPropertyAccessExpression(child) &&
        ts.isIdentifier(child.expression) &&
        child.expression.text === parameterName
      ) {
        propVariables.set(
          `${parameterName}.${child.name.text}`,
          child.name.text,
        );
      }
      ts.forEachChild(child, visit);
    };
    if (node.body) visit(node.body);
  }
  return { name, propVariables, propObjects };
}

function sourceComponentName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node)) return node.name?.text;
  if (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.initializer &&
    (ts.isArrowFunction(node.initializer) ||
      ts.isFunctionExpression(node.initializer))
  ) {
    return node.name.text;
  }
  return undefined;
}

function containsJsx(node: ts.Node): boolean {
  let found = false;
  const visit = (child: ts.Node): void => {
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child))
      found = true;
    if (!found) ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

function jsxName(node: ts.JsxTagNameExpression): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    return `${node.expression.text}.${node.name.text}`;
  }
  return undefined;
}

function attributeValue(attribute: ts.JsxAttribute): ts.Expression | undefined {
  if (!attribute.initializer) return undefined;
  if (ts.isJsxExpression(attribute.initializer))
    return attribute.initializer.expression;
  return ts.isStringLiteral(attribute.initializer)
    ? attribute.initializer
    : undefined;
}

function expressionProp(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression)) return expression.text;
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
    expression.expression.name.text === "props"
  ) {
    return `this.props.${expression.name.text}`;
  }
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression)
  ) {
    return `${expression.expression.text}.${expression.name.text}`;
  }
  return undefined;
}

function hostSignalForExpression(expression: ts.Expression): HostSignal[] {
  const text = expression.getText();
  const signals: HostSignal[] = [];
  if (/\bthis\s*\.\s*context\b/.test(text)) signals.push("context");
  if (/\bthis\s*\.\s*domElement\b/.test(text)) signals.push("domElement");
  if (/\b(?:this\s*\.\s*)?displayMode\b/.test(text))
    signals.push("displayMode");
  if (/dynamicData/i.test(text)) signals.push("dynamicData");
  if (/\bpageContext\b/.test(text)) signals.push("pageContext");
  if (/\bwindow\b/.test(text)) signals.push("window");
  if (/\bdocument\b/.test(text)) signals.push("document");
  if (/\b(?:jQuery|\$)\s*\(/.test(text)) signals.push("jQuery");
  return signals;
}

function collectHostSignals(
  repo: string,
  reachableSources: SourceFile[],
  entry: SourceFile,
): HostCouplingFinding[] {
  const evidence = new Map<HostSignal, Evidence[]>();
  const depths = new Map<HostSignal, number>();
  const flows: PropFlow[] = [];
  const spreadFlows: SpreadFlow[] = [];
  const components = new Map<string, ComponentInfo>();
  const hostReferences: {
    component: string;
    prop: string;
    signal: HostSignal;
    evidence: Evidence;
  }[] = [];
  const directEvidence = (signal: HostSignal, location: Evidence): void => {
    const locations = evidence.get(signal) ?? [];
    locations.push(location);
    evidence.set(signal, locations);
    depths.set(signal, Math.max(depths.get(signal) ?? 0, 0));
  };

  for (const file of reachableSources) {
    const importDeclarations: ts.ImportDeclaration[] = [];
    const findImports = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) importDeclarations.push(node);
      ts.forEachChild(node, findImports);
    };
    findImports(file.source);
    const importsJquery = importDeclarations.some(
      (node) =>
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === "jquery",
    );
    if (importsJquery) {
      const declaration = importDeclarations.find(
        (node) =>
          ts.isStringLiteral(node.moduleSpecifier) &&
          node.moduleSpecifier.text === "jquery",
      )!;
      directEvidence("jQuery", evidenceForNode(repo, file, declaration));
    }

    const collectComponents = (node: ts.Node): void => {
      const name = sourceComponentName(node);
      const functionNode = ts.isFunctionDeclaration(node)
        ? node
        : ts.isVariableDeclaration(node) &&
            node.initializer &&
            (ts.isArrowFunction(node.initializer) ||
              ts.isFunctionExpression(node.initializer))
          ? node.initializer
          : undefined;
      if (name && /^[A-Z]/.test(name) && containsJsx(node) && functionNode) {
        components.set(name, componentInfo(functionNode, name));
      } else if (
        ts.isClassDeclaration(node) &&
        node.name &&
        isReactComponentClass(node) &&
        containsJsx(node)
      ) {
        components.set(node.name.text, componentInfo(node, node.name.text));
      }
      ts.forEachChild(node, collectComponents);
    };
    collectComponents(file.source);

    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        const parentText = node.getText(file.source);
        if (node.name.text === "pageContext") {
          directEvidence("pageContext", evidenceForNode(repo, file, node));
        }
        if (node.name.text === "ownerDocument") {
          directEvidence("document", evidenceForNode(repo, file, node));
        }
        if (node.expression.kind === ts.SyntaxKind.ThisKeyword) {
          if (node.name.text === "context") {
            directEvidence("context", evidenceForNode(repo, file, node));
          } else if (node.name.text === "domElement") {
            directEvidence("domElement", evidenceForNode(repo, file, node));
          } else if (node.name.text === "displayMode") {
            directEvidence("displayMode", evidenceForNode(repo, file, node));
          }
        }
        if (/dynamicData/i.test(parentText)) {
          directEvidence("dynamicData", evidenceForNode(repo, file, node));
        }
      } else if (ts.isIdentifier(node)) {
        if (node.text === "window")
          directEvidence("window", evidenceForNode(repo, file, node));
        if (node.text === "document")
          directEvidence("document", evidenceForNode(repo, file, node));
        if (/dynamicData/i.test(node.text)) {
          directEvidence("dynamicData", evidenceForNode(repo, file, node));
        }
        if (
          (node.text === "$" || node.text === "jQuery") &&
          ts.isCallExpression(node.parent) &&
          node.parent.expression === node
        ) {
          directEvidence("jQuery", evidenceForNode(repo, file, node.parent));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file.source);

    const visitJsx = (
      node: ts.Node,
      ownerComponent?: string,
      ownerIsWebpart = false,
    ): void => {
      const declaredName = sourceComponentName(node);
      let component = ownerComponent;
      let isWebpart = ownerIsWebpart;
      if (ts.isClassDeclaration(node)) {
        isWebpart = node === findWebpartClass(entry, className(node));
        component = className(node);
      } else if (
        declaredName &&
        /^[A-Z]/.test(declaredName) &&
        components.has(declaredName)
      ) {
        component = declaredName;
        isWebpart = false;
      }

      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const childName = jsxName(node.tagName);
        if (childName) {
          const parent = component ? components.get(component) : undefined;
          const addFlow = (
            propName: string,
            expression: ts.Expression | undefined,
            expressionName: string | undefined,
            evidenceNode: ts.Node,
          ): void => {
            if (!expression && !expressionName) return;
            const location = evidenceForNode(repo, file, evidenceNode);
            const signals = expression
              ? hostSignalForExpression(expression)
              : [];
            for (const signal of signals) {
              directEvidence(signal, location);
              if (isWebpart) {
                hostReferences.push({
                  component: childName,
                  prop: propName,
                  signal,
                  evidence: location,
                });
                depths.set(signal, Math.max(depths.get(signal) ?? 0, 1));
              }
            }
            if (
              parent &&
              expressionName &&
              parent.propVariables.has(expressionName)
            ) {
              flows.push({
                fromComponent: component!,
                fromProp: parent.propVariables.get(expressionName)!,
                toComponent: childName,
                toProp: propName,
                evidence: location,
              });
            }
          };
          for (const attribute of node.attributes.properties) {
            if (
              ts.isJsxAttribute(attribute) &&
              ts.isIdentifier(attribute.name)
            ) {
              const expression = attributeValue(attribute);
              const expressionName = expression
                ? expressionProp(expression)
                : !attribute.initializer
                  ? attribute.name.text
                  : undefined;
              addFlow(
                attribute.name.text,
                expression,
                expressionName,
                attribute,
              );
            } else if (ts.isJsxSpreadAttribute(attribute)) {
              if (ts.isObjectLiteralExpression(attribute.expression)) {
                for (const property of attribute.expression.properties) {
                  if (ts.isPropertyAssignment(property)) {
                    const propName =
                      ts.isIdentifier(property.name) ||
                      ts.isStringLiteral(property.name)
                        ? property.name.text
                        : undefined;
                    if (propName) {
                      addFlow(
                        propName,
                        property.initializer,
                        expressionProp(property.initializer),
                        property,
                      );
                    }
                  } else if (ts.isShorthandPropertyAssignment(property)) {
                    addFlow(
                      property.name.text,
                      property.name,
                      property.name.text,
                      property,
                    );
                  }
                }
              } else if (parent) {
                const spread = attribute.expression.getText(file.source);
                if (parent.propObjects.has(spread)) {
                  spreadFlows.push({
                    fromComponent: component!,
                    spread,
                    toComponent: childName,
                    evidence: evidenceForNode(repo, file, attribute),
                  });
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, (child) => visitJsx(child, component, isWebpart));
    };
    visitJsx(file.source);
  }

  let addedSpreadFlow = true;
  while (addedSpreadFlow) {
    addedSpreadFlow = false;
    for (const spread of spreadFlows) {
      const parent = components.get(spread.fromComponent);
      if (!parent?.propObjects.has(spread.spread)) continue;
      const receivedProps = new Set(
        hostReferences
          .filter((reference) => reference.component === spread.fromComponent)
          .map((reference) => reference.prop),
      );
      for (const flow of flows) {
        if (flow.toComponent === spread.fromComponent) {
          receivedProps.add(flow.toProp);
        }
      }
      for (const prop of receivedProps) {
        if (
          flows.some(
            (flow) =>
              flow.fromComponent === spread.fromComponent &&
              flow.fromProp === prop &&
              flow.toComponent === spread.toComponent &&
              flow.toProp === prop,
          )
        ) {
          continue;
        }
        flows.push({
          fromComponent: spread.fromComponent,
          fromProp: prop,
          toComponent: spread.toComponent,
          toProp: prop,
          evidence: spread.evidence,
        });
        addedSpreadFlow = true;
      }
    }
  }

  for (const reference of hostReferences) {
    const deepestProcessed = new Map<string, number>();
    const follow = (
      component: string,
      prop: string,
      depth: number,
      ancestors = new Set<string>(),
    ): void => {
      const state = `${component}:${prop}`;
      if (ancestors.has(state) || (deepestProcessed.get(state) ?? -1) >= depth)
        return;
      deepestProcessed.set(state, depth);
      const nextAncestors = new Set(ancestors).add(state);
      for (const flow of flows) {
        if (flow.fromComponent !== component || flow.fromProp !== prop)
          continue;
        const nextDepth = depth + 1;
        depths.set(
          reference.signal,
          Math.max(depths.get(reference.signal) ?? 0, nextDepth),
        );
        const locations = evidence.get(reference.signal) ?? [];
        locations.push(flow.evidence);
        evidence.set(reference.signal, locations);
        follow(flow.toComponent, flow.toProp, nextDepth, nextAncestors);
      }
    };
    follow(reference.component, reference.prop, 1);
  }

  return hostSignals.flatMap((kind) => {
    const locations = evidence.get(kind);
    if (!locations?.length) return [];
    const uniqueEvidence = [
      ...new Map(
        locations.map((item) => [
          `${item.file}:${item.startLine}:${item.endLine}`,
          item,
        ]),
      ).values(),
    ];
    return [
      {
        kind,
        depth: depths.get(kind) ?? 0,
        evidence: uniqueEvidence as [Evidence, ...Evidence[]],
      },
    ];
  });
}

function layeredComponents(
  repo: string,
  sources: SourceFile[],
): LayeredComponentFinding[] {
  const findings = new Map<string, Evidence[]>();
  const record = (name: string, evidence: Evidence): void => {
    if (!layeredFluentNames.has(name)) return;
    const entries = findings.get(name) ?? [];
    entries.push(evidence);
    findings.set(name, entries);
  };
  for (const file of sources) {
    const imported = new Map<string, string>();
    const namespaces = new Set<string>();
    const visitImports = (node: ts.Node): void => {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        (node.moduleSpecifier.text === "@fluentui/react" ||
          node.moduleSpecifier.text.startsWith("@fluentui/react/")) &&
        node.importClause?.namedBindings
      ) {
        const bindings = node.importClause.namedBindings;
        if (ts.isNamedImports(bindings)) {
          for (const item of bindings.elements) {
            const importedName = item.propertyName?.text ?? item.name.text;
            if (layeredFluentNames.has(importedName)) {
              imported.set(item.name.text, importedName);
            }
          }
        } else if (ts.isNamespaceImport(bindings)) {
          namespaces.add(bindings.name.text);
        }
      }
      ts.forEachChild(node, visitImports);
    };
    visitImports(file.source);
    const visitJsx = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const name = jsxName(node.tagName);
        if (!name) return;
        const namespaceName = name.split(".");
        if (namespaceName.length === 2 && namespaces.has(namespaceName[0]!)) {
          record(namespaceName[1]!, evidenceForNode(repo, file, node));
        } else if (imported.has(name)) {
          record(imported.get(name)!, evidenceForNode(repo, file, node));
        }
      }
      ts.forEachChild(node, visitJsx);
    };
    visitJsx(file.source);
  }
  return [...findings.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, evidence]) => ({
      name,
      evidence: [
        ...new Map(
          evidence.map((item) => [
            `${item.file}:${item.startLine}:${item.endLine}`,
            item,
          ]),
        ).values(),
      ] as [Evidence, ...Evidence[]],
    }));
}

function componentCount(sources: SourceFile[]): number {
  const components = new Set<string>();
  for (const file of sources) {
    const visit = (node: ts.Node): void => {
      const name = sourceComponentName(node);
      if (name && /^[A-Z]/.test(name) && containsJsx(node)) {
        components.add(`${file.path}:${name}`);
      } else if (
        ts.isClassDeclaration(node) &&
        node.name &&
        isReactComponentClass(node) &&
        containsJsx(node)
      ) {
        components.add(`${file.path}:${node.name.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file.source);
  }
  return components.size;
}

function classifyUxRole(path: string, source?: SourceFile): string {
  const normalized = path.toLowerCase();
  if (/\.(?:css|scss|sass|less)$/.test(normalized)) return "style";
  if (normalized.includes("/hooks/") || /(?:^|\/)use[A-Z]/.test(path))
    return "hook";
  if (normalized.includes("/models/") || normalized.includes("/types/"))
    return "model";
  if (normalized.includes("/services/")) return "service";
  if (normalized.includes("/components/")) return "component";
  if (source && containsJsx(source.source)) return "component";
  return "ux";
}

function uniqueEvidence(evidence: Evidence[]): Evidence[] {
  return [
    ...new Map(
      evidence.map((item) => [
        `${item.file}:${item.startLine}:${item.endLine}`,
        item,
      ]),
    ).values(),
  ];
}

async function readPackageJson(repo: string): Promise<JsonRecord> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(resolve(repo, "package.json"), "utf8"),
    );
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function thirdPartyDependencies(packageJson: JsonRecord): string[] {
  const names = new Set<string>();
  for (const section of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
  ]) {
    const dependencies = packageJson[section];
    if (!isRecord(dependencies)) continue;
    for (const name of Object.keys(dependencies)) {
      if (name.startsWith("@microsoft/sp-") || name.startsWith("@types/"))
        continue;
      names.add(name);
    }
  }
  return [...names].sort();
}

export async function analyzeProject(
  options: AnalyzeOptions,
): Promise<AnalysisArtifact> {
  const repo = resolve(options.repo);
  await access(repo).catch(() => {
    throw new Error("The requested folder does not exist.");
  });
  const allPaths = await findFiles(repo);
  const allFiles = new Set(allPaths);
  const sources = await loadSources(allPaths);
  const entries = webpartEntries(sources);
  const manifestEntries: { path: string; alias: string }[] = [];
  for (const path of allPaths.filter((item) =>
    item.endsWith(".manifest.json"),
  )) {
    try {
      const parsed = ts.parseConfigFileTextToJson(
        path,
        await readFile(path, "utf8"),
      ).config;
      if (isRecord(parsed) && typeof parsed.alias === "string") {
        manifestEntries.push({ path, alias: parsed.alias });
      }
    } catch {
      continue;
    }
  }
  let entry: SourceFile | undefined;
  let webpart: string | undefined;
  let webpartClass: ts.ClassDeclaration | undefined;
  if (entries.length) {
    const classEntries = entries.flatMap((file) => {
      const componentClass = findWebpartClass(file);
      if (!componentClass?.name) return [];
      const manifest =
        manifestEntries.find(
          ({ path, alias }) =>
            dirname(path) === dirname(file.path) &&
            alias === componentClass.name?.text,
        ) ??
        manifestEntries.find(
          ({ path }) => dirname(path) === dirname(file.path),
        );
      return [
        {
          file,
          componentClass,
          alias: manifest?.alias ?? componentClass.name.text,
        },
      ];
    });
    const selectedEntries = options.webpart
      ? classEntries.filter(
          ({ alias, componentClass }) =>
            alias === options.webpart ||
            componentClass.name?.text === options.webpart,
        )
      : classEntries;
    if (selectedEntries.length > 1) {
      throw new Error(
        `This solution has multiple webparts. Pass --webpart <alias>; available aliases: ${selectedEntries
          .map(({ alias }) => alias)
          .join(", ")}.`,
      );
    }
    const selectedEntry = selectedEntries[0];
    if (!selectedEntry) {
      throw new Error(`Unknown webpart "${options.webpart}".`);
    }
    entry = selectedEntry.file;
    webpartClass = selectedEntry.componentClass;
    webpart = selectedEntry.alias;
  } else {
    const selectedManifests = options.webpart
      ? manifestEntries.filter(({ alias }) => alias === options.webpart)
      : manifestEntries;
    if (!selectedManifests.length) {
      throw new Error(
        options.webpart
          ? `Unknown webpart "${options.webpart}".`
          : "No webpart class or component manifest was found.",
      );
    }
    if (selectedManifests.length > 1) {
      throw new Error(
        `This solution has multiple webparts. Pass --webpart <alias>; available aliases: ${selectedManifests
          .map(({ alias }) => alias)
          .join(", ")}.`,
      );
    }
    const selectedManifest = selectedManifests[0]!;
    const directory = dirname(selectedManifest.path);
    const candidates = [...sources.values()].filter(
      (file) => dirname(file.path) === directory,
    );
    entry =
      candidates.find((file) => containsJsx(file.source)) ?? candidates[0];
    if (!entry) {
      throw new Error(
        `No source file was found beside the manifest for "${selectedManifest.alias}".`,
      );
    }
    webpart = selectedManifest.alias;
  }

  if (!entry || !webpart) {
    throw new Error(
      "The selected webpart could not be resolved to a source file.",
    );
  }
  const graph = await buildImportGraph(
    entry,
    sources,
    allFiles,
    repo,
    loadCompilerOptions(repo),
  );
  if (webpartClass) {
    graph.set(entry.path, evidenceForNode(repo, entry, webpartClass));
  }
  const entryDirectory = dirname(entry.path);
  const manifests: string[] = manifestEntries
    .filter(({ alias }) => alias === webpart)
    .map(({ path }) => path);
  const localizations: string[] = [];
  for (const path of allPaths) {
    const normalized = path.split(sep).join("/");
    if (
      path.startsWith(`${entryDirectory}${sep}`) &&
      (normalized.includes("/loc/") || /\.loc\./i.test(path))
    ) {
      localizations.push(path);
    }
  }

  const uxFiles: AnalysisArtifact["uxFiles"] = [];
  const hostFiles: AnalysisArtifact["hostFiles"] = [];
  const fileTexts = new Map<string, string>();
  for (const [path, evidence] of graph) {
    const text = sources.get(path)?.text ?? (await readFile(path, "utf8"));
    fileTexts.set(path, text);
    if (path === entry.path && webpartClass) {
      hostFiles.push({
        path: toRepoPath(repo, path),
        role: "webpart",
        evidence: [evidence],
      });
    } else {
      uxFiles.push({
        path: toRepoPath(repo, path),
        role: classifyUxRole(path, sources.get(path)),
        evidence: [evidence],
      });
    }
  }
  for (const path of [...manifests, ...localizations]) {
    const text = await readFile(path, "utf8");
    fileTexts.set(path, text);
    const manifest = manifests.includes(path);
    hostFiles.push({
      path: toRepoPath(repo, path),
      role: manifest ? "manifest" : "localization",
      evidence: [
        manifest
          ? evidenceForMatch(repo, path, text, `"alias"`)
          : evidenceForPath(repo, path, text),
      ],
    });
  }

  const reachableSources = [...graph.keys()]
    .map((path) => sources.get(path))
    .filter((file): file is SourceFile => file !== undefined);
  const hostCoupling = collectHostSignals(repo, reachableSources, entry);
  const packageJson = await readPackageJson(repo);
  const artifact: AnalysisArtifact = {
    schemaVersion: "1.0.0",
    webpart,
    properties: [],
    dataAccess: [],
    apiPermissions: [],
    interactivity: [],
    hostCoupling,
    uxFiles: uxFiles.sort((left, right) => left.path.localeCompare(right.path)),
    hostFiles: hostFiles
      .sort((left, right) => left.path.localeCompare(right.path))
      .map((item) => ({
        ...item,
        evidence: uniqueEvidence(item.evidence) as [Evidence, ...Evidence[]],
      })),
    layeredComponents: layeredComponents(repo, reachableSources),
    metrics: {
      files: fileTexts.size,
      lines: [...fileTexts.values()].reduce(
        (total, text) =>
          total + text.split(/\r?\n/).length - (text.endsWith("\n") ? 1 : 0),
        0,
      ),
      components: componentCount(reachableSources),
      thirdPartyDependencies: thirdPartyDependencies(packageJson),
    },
  };
  if (!validateAnalysis(artifact)) {
    throw new Error("Analysis results do not match the analysis schema.");
  }
  return artifact;
}
