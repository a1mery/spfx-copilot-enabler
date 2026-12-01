import { readFile, readdir } from "node:fs/promises";
import { basename, relative, resolve, sep } from "node:path";
import * as ts from "typescript";
import type {
  AnalysisArtifact,
  DataAccessFinding,
  Evidence,
  InteractivityFinding,
  PermissionFinding,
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
const sourceExtensions = new Set([".ts", ".tsx"]);
const httpMethods: Record<string, string> = {
  get: "GET",
  post: "POST",
  patch: "PATCH",
  put: "PUT",
  delete: "DELETE",
  add: "POST",
  update: "PATCH",
  remove: "DELETE",
};
const userScopePattern =
  /\/me(?:\/|$)|current\s*user|currentUser|userId|userPrincipalName/i;

interface SourceFile {
  path: string;
  file: string;
  source: ts.SourceFile;
  text: string;
}

interface WriteCall {
  node: ts.CallExpression;
  finding: DataAccessFinding;
}

interface FunctionInfo {
  name: string;
  node: ExecutableFunction;
  calls: Set<string>;
}

type ExecutableFunction =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration
  | ts.ConstructorDeclaration;

export interface AnalyzeOptions {
  repo: string;
  webpart?: string;
}

function normalizedPath(path: string): string {
  return path.split(sep).join("/");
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

function evidenceForNode(
  file: string,
  node: ts.Node,
  source = node.getSourceFile(),
): Evidence {
  const start = source.getLineAndCharacterOfPosition(
    node.getStart(source),
  ).line;
  const end = source.getLineAndCharacterOfPosition(
    Math.max(node.getStart(source), node.getEnd() - 1),
  ).line;
  return { file, startLine: start + 1, endLine: end + 1 };
}

function propertyName(node: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && node.argumentExpression) {
    const argument = node.argumentExpression;
    if (ts.isStringLiteralLike(argument)) return argument.text;
  }
  return undefined;
}

function rootIdentifier(node: ts.Expression): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    return rootIdentifier(node.expression);
  }
  if (ts.isElementAccessExpression(node)) {
    return rootIdentifier(node.expression);
  }
  if (ts.isCallExpression(node)) return rootIdentifier(node.expression);
  return undefined;
}

function literalText(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  if (
    ts.isStringLiteralLike(node) ||
    ts.isNoSubstitutionTemplateLiteral(node)
  ) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) return node.head.text;
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    return literalText(node.left);
  }
  return undefined;
}

function endpointOf(node: ts.Expression | undefined): string {
  return literalText(node) ?? (node ? node.getText() : "<dynamic>");
}

function objectProperty(
  node: ts.Expression | undefined,
  name: string,
): ts.Expression | undefined {
  if (!node || !ts.isObjectLiteralExpression(node)) return undefined;
  return node.properties.find(
    (property): property is ts.PropertyAssignment =>
      ts.isPropertyAssignment(property) &&
      ((ts.isIdentifier(property.name) && property.name.text === name) ||
        (ts.isStringLiteralLike(property.name) && property.name.text === name)),
  )?.initializer;
}

function methodFromCall(call: ts.CallExpression): string | undefined {
  return propertyName(call.expression);
}

function apiCallIn(node: ts.Expression): ts.CallExpression | undefined {
  let result: ts.CallExpression | undefined;
  const visit = (child: ts.Node): void => {
    if (
      ts.isCallExpression(child) &&
      propertyName(child.expression) === "api"
    ) {
      result = child;
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return result;
}

function isFetchCall(call: ts.CallExpression): boolean {
  return (
    (ts.isIdentifier(call.expression) && call.expression.text === "fetch") ||
    (ts.isPropertyAccessExpression(call.expression) &&
      call.expression.name.text === "fetch" &&
      ts.isIdentifier(call.expression.expression) &&
      call.expression.expression.text === "globalThis")
  );
}

function collectTypedClients(source: ts.SourceFile): {
  graph: Set<string>;
  aad: Set<string>;
  sharepoint: Set<string>;
  pnp: Set<string>;
} {
  const clients = {
    graph: new Set<string>(),
    aad: new Set<string>(),
    sharepoint: new Set<string>(),
    pnp: new Set<string>(),
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
      if (ts.isIdentifier(node.name) && node.type) {
        const type = node.type.getText(source);
        if (/MSGraphClientV3/.test(type)) clients.graph.add(node.name.text);
        if (/AadHttpClient/.test(type)) clients.aad.add(node.name.text);
        if (/SPHttpClient/.test(type)) clients.sharepoint.add(node.name.text);
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const initializer = node.initializer?.getText(source) ?? "";
      if (/msGraphClientFactory|graphClient/i.test(initializer)) {
        clients.graph.add(node.name.text);
      }
      if (/aadHttpClientFactory|aadHttpClient/i.test(initializer)) {
        clients.aad.add(node.name.text);
      }
      if (/spHttpClient/i.test(initializer)) {
        clients.sharepoint.add(node.name.text);
      }
      if (/\b(?:spfi|graphfi)\s*\(/.test(initializer)) {
        clients.pnp.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return clients;
}

function classifyCall(
  call: ts.CallExpression,
  clients: ReturnType<typeof collectTypedClients>,
): DataAccessFinding["client"] | undefined {
  if (isFetchCall(call)) return "fetch";
  const method = methodFromCall(call)?.toLowerCase();
  if (!method) return undefined;
  const receiver = ts.isPropertyAccessExpression(call.expression)
    ? call.expression.expression
    : ts.isElementAccessExpression(call.expression)
      ? call.expression.expression
      : undefined;
  if (!receiver) return undefined;
  const root = rootIdentifier(receiver) ?? "";
  const receiverText = receiver.getText();
  if (clients.pnp.has(root) || root === "spfi" || root === "graphfi") {
    return "PnPjs";
  }
  const apiCall = apiCallIn(receiver);
  if (
    apiCall &&
    (clients.graph.has(root) ||
      /graph/i.test(root) ||
      /graph/i.test(receiverText))
  ) {
    return "MSGraphClientV3";
  }
  if (
    clients.sharepoint.has(root) ||
    /spHttpClient/i.test(receiverText) ||
    /SPHttpClient/.test(receiverText)
  ) {
    return "SPHttpClient";
  }
  if (
    clients.aad.has(root) ||
    /aadHttpClient/i.test(receiverText) ||
    /AadHttpClient/.test(receiverText)
  ) {
    return "AadHttpClient";
  }
  return undefined;
}

function methodForCall(
  call: ts.CallExpression,
  client: DataAccessFinding["client"],
): string {
  if (isFetchCall(call)) {
    const configured = objectProperty(call.arguments[1], "method");
    if (configured && ts.isStringLiteralLike(configured)) {
      return configured.text.toUpperCase();
    }
    return "GET";
  }
  const method = methodFromCall(call)?.toLowerCase() ?? "";
  if (client === "PnPjs") return httpMethods[method] ?? method.toUpperCase();
  if (method !== "fetch") return httpMethods[method] ?? method.toUpperCase();
  return "UNKNOWN";
}

function endpointArgument(
  call: ts.CallExpression,
  client: DataAccessFinding["client"],
): string {
  const receiver = ts.isPropertyAccessExpression(call.expression)
    ? call.expression.expression
    : ts.isElementAccessExpression(call.expression)
      ? call.expression.expression
      : undefined;
  if (receiver && client === "MSGraphClientV3") {
    const apiCall = apiCallIn(receiver);
    if (apiCall) return endpointOf(apiCall.arguments[0]);
  }
  if (client === "PnPjs") {
    const apiCall = receiver ? apiCallIn(receiver) : undefined;
    if (apiCall) return endpointOf(apiCall.arguments[0]);
    return receiver?.getText() ?? "<dynamic>";
  }
  return endpointOf(call.arguments[0]);
}

function isWriteMethod(method: string): boolean {
  return ["POST", "PATCH", "PUT", "DELETE"].includes(method);
}

function isUserScoped(endpoint: string, call: ts.CallExpression): boolean {
  const text = `${endpoint} ${call.getText()}`;
  if (userScopePattern.test(text)) return true;
  return /filter\s*\([^)]*(?:user|me)/i.test(text);
}

function collectDataAccess(sources: SourceFile[]): {
  findings: DataAccessFinding[];
  writes: WriteCall[];
} {
  const findings: DataAccessFinding[] = [];
  const writes: WriteCall[] = [];
  for (const source of sources) {
    const clients = collectTypedClients(source.source);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        let client = classifyCall(node, clients);
        if (!client && isFetchCall(node)) client = "fetch";
        if (client) {
          const method = methodForCall(node, client);
          const endpoint = endpointArgument(node, client);
          const finding: DataAccessFinding = {
            client,
            endpoint,
            method,
            userScoped: isUserScoped(endpoint, node),
            evidence: [evidenceForNode(source.file, node)],
          };
          findings.push(finding);
          if (isWriteMethod(method)) writes.push({ node, finding });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source.source);
  }
  return { findings, writes };
}

function jsonProperty(node: ts.Node, name: string): ts.Expression | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const property = node.properties.find(
    (entry): entry is ts.PropertyAssignment =>
      ts.isPropertyAssignment(entry) &&
      (ts.isIdentifier(entry.name) || ts.isStringLiteralLike(entry.name)) &&
      entry.name.text === name,
  );
  if (!property) return undefined;
  const value = property.initializer;
  if (
    ts.isObjectLiteralExpression(value) ||
    ts.isArrayLiteralExpression(value) ||
    ts.isStringLiteral(value)
  ) {
    return value;
  }
  return undefined;
}

async function collectPermissions(
  repo: string,
  files: string[],
): Promise<PermissionFinding[]> {
  const findings: PermissionFinding[] = [];
  for (const path of files) {
    const text = await readFile(path, "utf8");
    const source = ts.parseJsonText(path, text);
    const visit = (node: ts.Node): void => {
      if (
        ts.isPropertyAssignment(node) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) &&
        node.name.text === "webApiPermissionRequests" &&
        ts.isArrayLiteralExpression(node.initializer)
      ) {
        for (const request of node.initializer.elements) {
          if (!ts.isObjectLiteralExpression(request)) continue;
          const resource = jsonProperty(request, "resource");
          const scope = jsonProperty(request, "scope");
          const parts = [resource, scope]
            .filter(
              (part): part is ts.StringLiteral =>
                part !== undefined && ts.isStringLiteral(part),
            )
            .map((part) => part.text);
          if (parts.length) {
            findings.push({
              permission: parts.join(" / "),
              evidence: [
                evidenceForNode(
                  normalizedPath(relative(repo, path)),
                  request,
                  source,
                ),
              ],
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return findings;
}

function expressionCalls(expression: ts.Node): Set<string> {
  const calls = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = ts.isIdentifier(node.expression)
        ? node.expression.text
        : propertyName(node.expression);
      if (name) calls.add(name);
    } else if (ts.isIdentifier(node)) {
      calls.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(expression);
  return calls;
}

function functionName(node: ExecutableFunction): string | undefined {
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
    node.name
  ) {
    if (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) {
      return node.name.text;
    }
  }
  const parent = node.parent;
  if (
    (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
    (ts.isIdentifier(parent.name) || ts.isStringLiteralLike(parent.name))
  ) {
    return parent.name.text;
  }
  return undefined;
}

function collectFunctions(sources: SourceFile[]): FunctionInfo[] {
  const functions: FunctionInfo[] = [];
  for (const source of sources) {
    const visit = (node: ts.Node): void => {
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isFunctionExpression(node) ||
          ts.isArrowFunction(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node) ||
          ts.isConstructorDeclaration(node)) &&
        node.body &&
        functionName(node) !== undefined
      ) {
        functions.push({
          name: functionName(node)!,
          node,
          calls: expressionCalls(node.body),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source.source);
  }
  return functions;
}

function reachableWrites(
  expression: ts.Expression,
  functions: FunctionInfo[],
  writes: WriteCall[],
  file: string,
): DataAccessFinding[] {
  const pending = expressionCalls(expression);
  if (ts.isIdentifier(expression)) pending.add(expression.text);
  const visited = new Set<string>();
  const results: DataAccessFinding[] = [];
  while (pending.size) {
    const name = pending.values().next().value as string;
    pending.delete(name);
    if (visited.has(name)) continue;
    visited.add(name);
    for (const info of functions.filter(
      (candidate) => candidate.name === name,
    )) {
      for (const write of writes) {
        if (
          write.node.getSourceFile().fileName ===
            info.node.getSourceFile().fileName &&
          write.node.pos >= info.node.body!.pos &&
          write.node.end <= info.node.body!.end
        ) {
          results.push(write.finding);
        }
      }
      for (const call of info.calls) pending.add(call);
    }
    for (const write of writes) {
      if (
        write.node.getSourceFile().fileName === file &&
        write.node.pos >= expression.pos &&
        write.node.end <= expression.end
      ) {
        results.push(write.finding);
      }
    }
  }
  return [
    ...new Map(
      results.map((finding) => [
        `${finding.method}:${finding.endpoint}:${finding.evidence[0]?.file}:${finding.evidence[0]?.startLine}`,
        finding,
      ]),
    ).values(),
  ];
}

function collectInteractivity(
  sources: SourceFile[],
  writes: WriteCall[],
): InteractivityFinding[] {
  const findings: InteractivityFinding[] = [];
  const functions = collectFunctions(sources);
  const add = (
    kind: string,
    description: string,
    file: string,
    node: ts.Node,
  ): void => {
    findings.push({
      kind,
      description,
      evidence: [evidenceForNode(file, node)],
    });
  };
  for (const source of sources) {
    const visit = (node: ts.Node): void => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = opening.tagName.getText(source.source);
        const attributes = opening.attributes.properties.filter(
          ts.isJsxAttribute,
        );
        if (tag.toLowerCase() === "form") {
          add("form", "Form element", source.file, node);
        }
        for (const attribute of attributes) {
          const event = attribute.name.getText(source.source);
          if (event === "onSubmit") {
            add(
              "submit-handler",
              "Form submit handler",
              source.file,
              attribute,
            );
          }
          const isButton =
            tag.toLowerCase() === "button" || /button$/i.test(tag);
          if (event !== "onClick" || !isButton) continue;
          const expression =
            attribute.initializer &&
            ts.isJsxExpression(attribute.initializer) &&
            attribute.initializer.expression
              ? attribute.initializer.expression
              : undefined;
          if (!expression) continue;
          const reached = reachableWrites(
            expression,
            functions,
            writes,
            source.source.fileName,
          );
          if (reached.length) {
            add(
              "button-write",
              `Button handler reaches ${reached.map((write) => `${write.method} ${write.endpoint}`).join(", ")}`,
              source.file,
              attribute,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source.source);
  }
  for (const write of writes) {
    add(
      "write-call",
      `${write.finding.method} ${write.finding.endpoint}`,
      write.finding.evidence[0]!.file,
      write.node,
    );
  }
  const unique = new Map<string, InteractivityFinding>();
  for (const finding of findings) {
    const evidence = finding.evidence[0]!;
    unique.set(
      `${finding.kind}:${finding.description}:${evidence.file}:${evidence.startLine}:${evidence.endLine}`,
      finding,
    );
  }
  return [...unique.values()];
}

async function readSources(repo: string): Promise<SourceFile[]> {
  const paths = await findFiles(repo, (name) =>
    sourceExtensions.has(name.slice(name.lastIndexOf("."))),
  );
  return Promise.all(
    paths.map(async (path) => {
      const text = await readFile(path, "utf8");
      const file = normalizedPath(relative(repo, path));
      return {
        path,
        file,
        text,
        source: ts.createSourceFile(
          path,
          text,
          ts.ScriptTarget.Latest,
          true,
          path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
        ),
      };
    }),
  );
}

async function defaultWebpart(repo: string): Promise<string> {
  const manifests = await findFiles(repo, (name) =>
    name.endsWith(".manifest.json"),
  );
  for (const path of manifests) {
    try {
      const value: unknown = JSON.parse(await readFile(path, "utf8"));
      if (
        typeof value === "object" &&
        value !== null &&
        "componentType" in value &&
        value.componentType === "WebPart" &&
        "alias" in value &&
        typeof value.alias === "string"
      ) {
        return value.alias;
      }
    } catch {
      continue;
    }
  }
  return basename(repo);
}

export async function analyzeProject(
  options: AnalyzeOptions,
): Promise<AnalysisArtifact> {
  const repo = resolve(options.repo);
  const sources = await readSources(repo);
  const access = collectDataAccess(sources);
  const permissionFiles = await findFiles(
    repo,
    (name) => name === "package-solution.json",
  );
  const artifact: AnalysisArtifact = {
    schemaVersion: "1.0.0",
    webpart: options.webpart ?? (await defaultWebpart(repo)),
    properties: [],
    dataAccess: access.findings,
    apiPermissions: await collectPermissions(repo, permissionFiles),
    interactivity: collectInteractivity(sources, access.writes),
    hostCoupling: [],
    uxFiles: [],
    hostFiles: [],
  };
  if (!validateAnalysis(artifact)) {
    throw new Error("Analysis does not match the analysis schema.");
  }
  return artifact;
}
