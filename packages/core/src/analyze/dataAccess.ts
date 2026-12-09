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
  return project
    .getSourceFiles()
    .filter(
      (sourceFile) =>
        relative(repo, resolve(sourceFile.getFilePath())).split(sep)[0] ===
        "src",
    )
    .map((sourceFile) => {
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
  if (
    ts.isPropertyAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword
  )
    return node.name.text;
  if (
    ts.isElementAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isStringLiteralLike(node.argumentExpression)
  )
    return node.argumentExpression.text;
  if (ts.isPropertyAccessExpression(node))
    return rootIdentifier(node.expression);
  if (ts.isElementAccessExpression(node))
    return rootIdentifier(node.expression);
  if (ts.isCallExpression(node)) return rootIdentifier(node.expression);
  return undefined;
}

function literalValue(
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
    return literalValue(initializer, source, next);
  }
  if (ts.isParenthesizedExpression(node))
    return literalValue(node.expression, source, visited);
  if (ts.isTemplateExpression(node)) {
    const values = node.templateSpans.map((span) =>
      literalValue(span.expression, source, visited),
    );
    const dynamic = values.some(
      (value) => value === undefined || value.includes("{…}"),
    );
    return node.templateSpans.reduce(
      (value, span, index) =>
        value + (dynamic ? "{…}" : values[index]!) + span.literal.text,
      node.head.text,
    );
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = literalValue(node.left, source, visited);
    const right = literalValue(node.right, source, visited);
    return (left ?? "{…}") + (right ?? "{…}");
  }
  return undefined;
}

function endpoint(node: ts.Expression | undefined, source: Source): string {
  return literalValue(node, source) ?? (node ? node.getText() : "<dynamic>");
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
  pnpFields: Map<ts.Node, Set<string>>;
  declarations: {
    name: string;
    scope: ts.Node;
    field: boolean;
    annotated: boolean;
    client: Client | undefined;
  }[];
} {
  const clients = {
    graph: new Set<string>(),
    aad: new Set<string>(),
    sharepoint: new Set<string>(),
    pnp: new Set<string>(),
    pnpFields: new Map<ts.Node, Set<string>>(),
    declarations: [] as {
      name: string;
      scope: ts.Node;
      field: boolean;
      annotated: boolean;
      client: Client | undefined;
    }[],
  };
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertySignature(node)) &&
      ts.isIdentifier(node.name)
    ) {
      const type = node.type?.getText(source.node) ?? "";
      const client: Client | undefined = /\bMSGraphClientV3\b/.test(type)
        ? "MSGraphClientV3"
        : /\bAadHttpClient\b/.test(type)
          ? "AadHttpClient"
          : /\bSPHttpClient\b/.test(type)
            ? "SPHttpClient"
            : /\bHttpClient\b/.test(type)
              ? "fetch"
              : /\b(?:SPFI|GraphFI)\b/.test(type)
                ? "PnPjs"
                : undefined;
      const field =
        ts.isPropertyDeclaration(node) || ts.isPropertySignature(node);
      let scope: ts.Node = node.parent;
      while (
        scope.parent &&
        !(field
          ? ts.isClassLike(scope) || ts.isInterfaceDeclaration(scope)
          : ts.isBlock(scope) ||
            ts.isSourceFile(scope) ||
            ts.isFunctionLike(scope))
      ) {
        scope = scope.parent;
      }
      clients.declarations.push({
        name: node.name.text,
        scope,
        field,
        annotated: !!node.type,
        client,
      });
      if (
        ts.isParameter(node) &&
        node.modifiers?.some((modifier) =>
          [
            ts.SyntaxKind.PublicKeyword,
            ts.SyntaxKind.PrivateKeyword,
            ts.SyntaxKind.ProtectedKeyword,
            ts.SyntaxKind.ReadonlyKeyword,
          ].includes(modifier.kind),
        ) &&
        ts.isConstructorDeclaration(node.parent) &&
        ts.isClassLike(node.parent.parent)
      ) {
        clients.declarations.push({
          name: node.name.text,
          scope: node.parent.parent,
          field: true,
          annotated: !!node.type,
          client,
        });
      }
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
    let field: ts.Expression | undefined;
    let initializer: ts.Expression | undefined;
    if (ts.isPropertyDeclaration(node) && ts.isIdentifier(node.name)) {
      field = node.name;
      initializer = node.initializer;
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isPropertyAccessExpression(node.left) ||
        ts.isElementAccessExpression(node.left)) &&
      node.left.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      field = node.left;
      initializer = node.right;
    }
    if (
      field &&
      initializer &&
      /\b(?:spfi|graphfi)\s*\(/.test(initializer.getText(source.node))
    ) {
      let scope: ts.Node | undefined = node.parent;
      while (scope && !ts.isClassLike(scope)) scope = scope.parent;
      const name = ts.isIdentifier(field) ? field.text : propertyName(field);
      if (scope && name) {
        const fields = clients.pnpFields.get(scope) ?? new Set<string>();
        fields.add(name);
        clients.pnpFields.set(scope, fields);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source.node);
  return clients;
}

function declaredClient(
  receiver: ts.Expression,
  declarations: ReturnType<typeof typedClients>["declarations"],
): { found: boolean; client: Client | undefined } {
  let root = receiver;
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isElementAccessExpression(root) ||
    ts.isCallExpression(root)
  ) {
    if (
      (ts.isPropertyAccessExpression(root) ||
        ts.isElementAccessExpression(root)) &&
      root.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      const name = propertyName(root);
      let scope: ts.Node | undefined = root.parent;
      while (scope && !ts.isClassLike(scope)) scope = scope.parent;
      const declaration = declarations.find(
        (item) => item.field && item.scope === scope && item.name === name,
      );
      return {
        found: declaration?.annotated ?? false,
        client: declaration?.client,
      };
    }
    root = root.expression;
  }
  if (!ts.isIdentifier(root)) return { found: false, client: undefined };
  let scope: ts.Node | undefined = root.parent;
  while (scope) {
    const declaration = declarations.find(
      (item) => !item.field && item.scope === scope && item.name === root.text,
    );
    if (declaration)
      return { found: declaration.annotated, client: declaration.client };
    scope = scope.parent;
  }
  return { found: false, client: undefined };
}

function isPnpReceiver(
  receiver: ts.Expression,
  clients: ReturnType<typeof typedClients>,
): boolean {
  const declared = declaredClient(receiver, clients.declarations);
  if (declared.client === "PnPjs") return true;
  let root = receiver;
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isElementAccessExpression(root) ||
    ts.isCallExpression(root)
  ) {
    if (
      (ts.isPropertyAccessExpression(root) ||
        ts.isElementAccessExpression(root)) &&
      root.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      let scope: ts.Node | undefined = root.parent;
      while (scope && !ts.isClassLike(scope)) scope = scope.parent;
      return (
        !!scope &&
        clients.pnpFields.get(scope)?.has(propertyName(root) ?? "") === true
      );
    }
    root = root.expression;
  }
  const name = rootIdentifier(receiver) ?? "";
  return clients.pnp.has(name) || name === "spfi" || name === "graphfi";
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
  if (
    ts.isCallExpression(call.expression) &&
    isPnpReceiver(call.expression, clients) &&
    !clientFor(call.expression, clients)
  ) {
    return "PnPjs";
  }
  if (
    propertyName(call.expression) === "items" &&
    isPnpReceiver(call.expression, clients)
  ) {
    return "PnPjs";
  }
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
  const declared = declaredClient(receiver, clients.declarations);
  if (declared.client) return declared.client;
  const root = rootIdentifier(receiver) ?? "";
  const receiverText = receiver.getText();
  const directReceiver =
    ts.isIdentifier(receiver) ||
    ((ts.isPropertyAccessExpression(receiver) ||
      ts.isElementAccessExpression(receiver)) &&
      receiver.expression.kind === ts.SyntaxKind.ThisKeyword);
  if (
    isPnpReceiver(receiver, clients) ||
    root === "spfi" ||
    root === "graphfi" ||
    /(?:spfi|graphfi)\s*\(/.test(receiverText)
  ) {
    return "PnPjs";
  }
  if (declared.found && directReceiver) return undefined;
  if (
    !declared.found &&
    apiCallIn(receiver) &&
    (clients.graph.has(root) ||
      /graph/i.test(root) ||
      /graph/i.test(receiverText))
  ) {
    return "MSGraphClientV3";
  }
  if (
    (!declared.found && clients.sharepoint.has(root)) ||
    /spHttpClient/i.test(receiverText) ||
    /SPHttpClient/.test(receiverText)
  ) {
    return "SPHttpClient";
  }
  if (
    (!declared.found && clients.aad.has(root)) ||
    /aadHttpClient/i.test(receiverText) ||
    /AadHttpClient/.test(receiverText)
  ) {
    return "AadHttpClient";
  }
  if (!declared.found && clients.graph.has(root)) return "MSGraphClientV3";
  return undefined;
}

function methodFor(call: CompilerCall, client: Client): string {
  if (
    client === "PnPjs" &&
    (ts.isCallExpression(call.expression) ||
      propertyName(call.expression) === "items")
  )
    return "GET";
  if (fetchCall(call)) {
    const configured = objectProperty(call.arguments[1], "method");
    if (configured && ts.isStringLiteralLike(configured)) {
      return configured.text.toUpperCase();
    }
    return "GET";
  }
  const method = propertyName(call.expression)?.toLowerCase() ?? "";
  if (
    method === "fetch" &&
    (client === "SPHttpClient" ||
      client === "AadHttpClient" ||
      client === "fetch")
  ) {
    const optionMethod = objectProperty(call.arguments[2], "method");
    if (optionMethod && ts.isStringLiteralLike(optionMethod)) {
      return optionMethod.text.toUpperCase();
    }
    const configured = call.arguments[1];
    if (configured && ts.isStringLiteralLike(configured)) {
      return configured.text.toUpperCase();
    }
    return "GET";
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
      ? client === "PnPjs" && propertyName(call.expression) === "items"
        ? call.expression
        : call.expression.expression
      : client === "PnPjs" && ts.isCallExpression(call.expression)
        ? call.expression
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

function isUserScoped(endpointValue: string, node: ts.Expression): boolean {
  return userScopedPattern.test(`${endpointValue} ${node.getText()}`);
}

function iterableInitializer(expression: ts.Expression): ts.Expression {
  if (!ts.isIdentifier(expression)) return expression;
  let scope: ts.Node | undefined = expression.parent;
  while (scope) {
    if (ts.isBlock(scope) || ts.isSourceFile(scope)) {
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        const declaration = statement.declarationList.declarations.find(
          (item) =>
            ts.isIdentifier(item.name) && item.name.text === expression.text,
        );
        if (declaration) return declaration.initializer ?? expression;
      }
    }
    scope = scope.parent;
  }
  return expression;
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
      if (ts.isForOfStatement(node) && node.awaitModifier) {
        const iterable = iterableInitializer(node.expression);
        if (
          ((ts.isCallExpression(iterable) && !clientFor(iterable, clients)) ||
            propertyName(iterable) === "items") &&
          isPnpReceiver(iterable, clients)
        ) {
          const api = apiCallIn(iterable);
          const endpointValue = api
            ? endpoint(api.arguments[0], source)
            : iterable.getText();
          findings.push({
            client: "PnPjs",
            endpoint: endpointValue,
            method: "GET",
            userScoped: isUserScoped(endpointValue, iterable),
            evidence: [evidenceFor(source, node.expression)],
          });
        }
      }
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
