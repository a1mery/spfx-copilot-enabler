import { readFile, readdir } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { Project } from "ts-morph";
import * as ts from "typescript";
import type {
  DataAccessFinding,
  Evidence,
  InteractivityFinding,
  PermissionFinding,
} from "../artifact-types/analysis.js";

type Client = DataAccessFinding["client"];
type CompilerCall = ts.CallExpression;

interface Source {
  path: string;
  file: string;
  node: ts.SourceFile;
  constants: Map<string, ts.Expression>;
  initializers: Map<string, ts.Expression>;
}

interface Write {
  source: Source;
  node: CompilerCall;
  finding: DataAccessFinding;
}

interface FunctionInfo {
  source: Source;
  node: ExecutableFunction;
  name: string;
}

type ExecutableFunction =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration
  | ts.ConstructorDeclaration;

interface DataAccessResult {
  dataAccess: DataAccessFinding[];
  apiPermissions: PermissionFinding[];
  interactivity: InteractivityFinding[];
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
const userScopedPattern =
  /\/me(?:\/|$)|current\s*user|currentUser|userId|userPrincipalName/i;

async function findFiles(
  directory: string,
  predicate: (name: string) => boolean,
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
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
  return nested.flat().sort();
}

function sourceFiles(project: Project, repo: string): Source[] {
  return project.getSourceFiles().map((sourceFile) => {
    const node = sourceFile.compilerNode as unknown as ts.SourceFile;
    const constants = new Map<string, ts.Expression>();
    const initializers = new Map<string, ts.Expression>();
    const visit = (child: ts.Node): void => {
      if (
        ts.isVariableDeclaration(child) &&
        ts.isIdentifier(child.name) &&
        child.initializer
      ) {
        initializers.set(child.name.text, child.initializer);
        if (child.parent.flags & ts.NodeFlags.Const) {
          constants.set(child.name.text, child.initializer);
        }
      }
      ts.forEachChild(child, visit);
    };
    visit(node);
    return {
      path: sourceFile.getFilePath(),
      file: relative(repo, sourceFile.getFilePath()).split(sep).join("/"),
      node,
      constants,
      initializers,
    };
  });
}

function evidenceFor(source: Source, node: ts.Node): Evidence {
  const start = source.node.getLineAndCharacterOfPosition(
    node.getStart(source.node),
  ).line;
  const end = source.node.getLineAndCharacterOfPosition(
    Math.max(node.getStart(source.node), node.getEnd() - 1),
  ).line;
  return { file: source.file, startLine: start + 1, endLine: end + 1 };
}

function propertyName(node: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (
    ts.isElementAccessExpression(node) &&
    node.argumentExpression &&
    ts.isStringLiteralLike(node.argumentExpression)
  ) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function rootIdentifier(node: ts.Expression): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node))
    return rootIdentifier(node.expression);
  if (ts.isElementAccessExpression(node))
    return rootIdentifier(node.expression);
  if (ts.isCallExpression(node)) return rootIdentifier(node.expression);
  return undefined;
}

function literalPrefix(
  node: ts.Expression | undefined,
  source: Source,
  visited = new Set<string>(),
): string | undefined {
  if (!node) return undefined;
  if (
    ts.isStringLiteralLike(node) ||
    ts.isNoSubstitutionTemplateLiteral(node)
  ) {
    return node.text;
  }
  if (ts.isIdentifier(node)) {
    if (visited.has(node.text)) return undefined;
    const initializer = source.constants.get(node.text);
    if (!initializer) return undefined;
    const next = new Set(visited).add(node.text);
    return literalPrefix(initializer, source, next);
  }
  if (ts.isTemplateExpression(node)) {
    let prefix = node.head.text;
    for (const span of node.templateSpans) {
      const value = literalPrefix(span.expression, source, visited);
      if (value === undefined) return prefix;
      prefix += value + span.literal.text;
    }
    return prefix;
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = literalPrefix(node.left, source, visited);
    const right = literalPrefix(node.right, source, visited);
    return left === undefined
      ? undefined
      : right === undefined
        ? left
        : left + right;
  }
  return undefined;
}

function endpoint(node: ts.Expression | undefined, source: Source): string {
  return literalPrefix(node, source) ?? (node ? node.getText() : "<dynamic>");
}

function objectProperty(
  expression: ts.Expression | undefined,
  name: string,
): ts.Expression | undefined {
  if (!expression || !ts.isObjectLiteralExpression(expression))
    return undefined;
  const property = expression.properties.find(
    (candidate): candidate is ts.PropertyAssignment =>
      ts.isPropertyAssignment(candidate) &&
      (ts.isIdentifier(candidate.name) ||
        ts.isStringLiteralLike(candidate.name)) &&
      candidate.name.text === name,
  );
  return property?.initializer;
}

function typedClients(source: Source): {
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
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isIdentifier(node.name) &&
      node.type
    ) {
      const type = node.type.getText(source.node);
      if (/MSGraphClientV3/.test(type)) clients.graph.add(node.name.text);
      if (/AadHttpClient/.test(type)) clients.aad.add(node.name.text);
      if (/SPHttpClient/.test(type)) clients.sharepoint.add(node.name.text);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const initializer = node.initializer?.getText(source.node) ?? "";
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
  visit(source.node);
  return clients;
}

function apiCallIn(node: ts.Expression): CompilerCall | undefined {
  let found: CompilerCall | undefined;
  const visit = (child: ts.Node): void => {
    if (
      ts.isCallExpression(child) &&
      propertyName(child.expression)?.toLowerCase() === "api"
    ) {
      found = child;
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

function fetchCall(call: CompilerCall): boolean {
  return (
    (ts.isIdentifier(call.expression) && call.expression.text === "fetch") ||
    (ts.isPropertyAccessExpression(call.expression) &&
      call.expression.name.text === "fetch" &&
      call.expression.expression.getText() === "globalThis")
  );
}

function clientFor(
  call: CompilerCall,
  clients: ReturnType<typeof typedClients>,
): Client | undefined {
  if (fetchCall(call)) return "fetch";
  const method = propertyName(call.expression)?.toLowerCase();
  if (
    !method ||
    ![
      "get",
      "post",
      "fetch",
      "patch",
      "put",
      "delete",
      "add",
      "update",
      "remove",
    ].includes(method)
  ) {
    return undefined;
  }
  const receiver =
    ts.isPropertyAccessExpression(call.expression) ||
    ts.isElementAccessExpression(call.expression)
      ? call.expression.expression
      : undefined;
  if (!receiver) return undefined;
  const root = rootIdentifier(receiver) ?? "";
  const receiverText = receiver.getText();
  if (
    clients.pnp.has(root) ||
    root === "spfi" ||
    root === "graphfi" ||
    /(?:spfi|graphfi)\s*\(/.test(receiverText)
  ) {
    return "PnPjs";
  }
  if (
    apiCallIn(receiver) &&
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
  if (clients.graph.has(root)) return "MSGraphClientV3";
  return undefined;
}

function methodFor(call: CompilerCall, client: Client): string {
  if (fetchCall(call)) {
    const configured = objectProperty(call.arguments[1], "method");
    if (configured && ts.isStringLiteralLike(configured)) {
      return configured.text.toUpperCase();
    }
    return "GET";
  }
  const method = propertyName(call.expression)?.toLowerCase() ?? "";
  if (client === "SPHttpClient" && method === "fetch") {
    const configured = call.arguments[1];
    if (configured && ts.isStringLiteralLike(configured)) {
      return configured.text.toUpperCase();
    }
  }
  return httpMethods[method] ?? method.toUpperCase();
}

function endpointFor(
  call: CompilerCall,
  client: Client,
  source: Source,
): string {
  const receiver =
    ts.isPropertyAccessExpression(call.expression) ||
    ts.isElementAccessExpression(call.expression)
      ? call.expression.expression
      : undefined;
  if (receiver && client === "MSGraphClientV3") {
    const root = rootIdentifier(receiver);
    const api =
      apiCallIn(receiver) ??
      (root ? apiCallIn(source.initializers.get(root) ?? receiver) : undefined);
    if (api) return endpoint(api.arguments[0], source);
  }
  if (receiver && client === "PnPjs") {
    const api = apiCallIn(receiver);
    if (api) return endpoint(api.arguments[0], source);
    return receiver.getText();
  }
  return endpoint(call.arguments[0], source);
}

function isWrite(method: string): boolean {
  return ["POST", "PATCH", "PUT", "DELETE"].includes(method);
}

function isUserScoped(endpointValue: string, call: CompilerCall): boolean {
  return userScopedPattern.test(`${endpointValue} ${call.getText()}`);
}

function collectCalls(sources: Source[]): {
  findings: DataAccessFinding[];
  writes: Write[];
} {
  const findings: DataAccessFinding[] = [];
  const writes: Write[] = [];
  for (const source of sources) {
    const clients = typedClients(source);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const client = clientFor(node, clients);
        if (client) {
          const method = methodFor(node, client);
          const endpointValue = endpointFor(node, client, source);
          const finding: DataAccessFinding = {
            client,
            endpoint: endpointValue,
            method,
            userScoped: isUserScoped(endpointValue, node),
            evidence: [evidenceFor(source, node)],
          };
          findings.push(finding);
          if (isWrite(method)) writes.push({ source, node, finding });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source.node);
  }
  return { findings, writes };
}

function collectPermissions(repo: string): Promise<PermissionFinding[]> {
  return findFiles(repo, (name) => name === "package-solution.json").then(
    async (paths) => {
      const findings: PermissionFinding[] = [];
      for (const path of paths) {
        const text = await readFile(path, "utf8");
        const source = ts.parseJsonText(path, text);
        const file = relative(repo, path).split(sep).join("/");
        const visit = (node: ts.Node): void => {
          if (
            ts.isPropertyAssignment(node) &&
            (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)) &&
            node.name.text === "webApiPermissionRequests" &&
            ts.isArrayLiteralExpression(node.initializer)
          ) {
            for (const request of node.initializer.elements) {
              if (!ts.isObjectLiteralExpression(request)) continue;
              const resource = objectProperty(request, "resource");
              const scope = objectProperty(request, "scope");
              const parts = [resource, scope]
                .filter(
                  (item): item is ts.StringLiteral =>
                    item !== undefined && ts.isStringLiteral(item),
                )
                .map((item) => item.text);
              if (parts.length) {
                const evidenceSource: Source = {
                  path,
                  file,
                  node: source,
                  constants: new Map(),
                  initializers: new Map(),
                };
                findings.push({
                  permission: parts.join(" / "),
                  evidence: [evidenceFor(evidenceSource, request)],
                });
              }
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(source);
      }
      return findings;
    },
  );
}

function functionName(node: ExecutableFunction): string | undefined {
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
    node.name &&
    (ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name))
  ) {
    return node.name.text;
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

function collectFunctions(sources: Source[]): FunctionInfo[] {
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
          source,
          node,
          name: functionName(node)!,
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source.node);
  }
  return functions;
}

function identifiersIn(node: ts.Node): Set<string> {
  const names = new Set<string>();
  const visit = (child: ts.Node): void => {
    if (ts.isCallExpression(child)) {
      const name = propertyName(child.expression);
      if (name) names.add(name);
      if (ts.isIdentifier(child.expression)) names.add(child.expression.text);
    } else if (ts.isIdentifier(child)) {
      names.add(child.text);
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return names;
}

function writesReached(
  expression: ts.Expression,
  source: Source,
  functions: FunctionInfo[],
  writes: Write[],
): DataAccessFinding[] {
  const pending = identifiersIn(expression);
  const visited = new Set<string>();
  const reached: DataAccessFinding[] = [];
  while (pending.size > 0) {
    const name = pending.values().next().value as string;
    pending.delete(name);
    if (visited.has(name)) continue;
    visited.add(name);
    for (const write of writes) {
      if (
        write.source.path === source.path &&
        write.node.pos >= expression.pos &&
        write.node.end <= expression.end
      ) {
        reached.push(write.finding);
      }
    }
    for (const info of functions.filter(
      (candidate) => candidate.name === name,
    )) {
      const body = info.node.body;
      if (!body) continue;
      for (const write of writes) {
        if (
          write.source.path === info.source.path &&
          write.node.pos >= body.pos &&
          write.node.end <= body.end
        ) {
          reached.push(write.finding);
        }
      }
      for (const called of identifiersIn(body)) pending.add(called);
    }
  }
  return [...new Set(reached)];
}

function collectInteractivity(
  sources: Source[],
  writes: Write[],
): InteractivityFinding[] {
  const findings: InteractivityFinding[] = [];
  const functions = collectFunctions(sources);
  const add = (
    kind: string,
    description: string,
    source: Source,
    node: ts.Node,
  ): void => {
    findings.push({
      kind,
      description,
      evidence: [evidenceFor(source, node)],
    });
  };
  for (const source of sources) {
    const visit = (node: ts.Node): void => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = opening.tagName.getText(source.node);
        if (tag.toLowerCase() === "form") {
          add("form", "Form element", source, node);
        }
        for (const attribute of opening.attributes.properties) {
          if (!ts.isJsxAttribute(attribute)) continue;
          const event = attribute.name.getText(source.node);
          if (event === "onSubmit") {
            add("submit-handler", "Form submit handler", source, attribute);
          }
          if (
            event !== "onClick" ||
            !(tag.toLowerCase() === "button" || /button$/i.test(tag))
          ) {
            continue;
          }
          const expression =
            attribute.initializer &&
            ts.isJsxExpression(attribute.initializer) &&
            attribute.initializer.expression
              ? attribute.initializer.expression
              : undefined;
          if (!expression) continue;
          const reached = writesReached(expression, source, functions, writes);
          if (reached.length) {
            add(
              "button-write",
              `Button handler reaches ${reached.map((item) => `${item.method} ${item.endpoint}`).join(", ")}`,
              source,
              attribute,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source.node);
  }
  for (const write of writes) {
    add(
      "write-call",
      `${write.finding.method} ${write.finding.endpoint}`,
      write.source,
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

export async function analyzeDataAccess(
  project: Project,
  repo: string,
): Promise<DataAccessResult> {
  const sources = sourceFiles(project, resolve(repo));
  const { findings, writes } = collectCalls(sources);
  return {
    dataAccess: findings,
    apiPermissions: await collectPermissions(resolve(repo)),
    interactivity: collectInteractivity(sources, writes),
  };
}
