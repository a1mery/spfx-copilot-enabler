import { readFile, readdir } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { Project, type SourceFile } from "ts-morph";
import * as ts from "typescript";
import type {
  AnalysisArtifact,
  Evidence,
  HostCouplingFinding,
  LayeredComponentFinding,
} from "../artifact-types/analysis.js";

type HostSignal =
  | "context"
  | "domElement"
  | "displayMode"
  | "dynamicData"
  | "pageContext"
  | "window"
  | "document"
  | "jQuery"
  | "domManipulation"
  | "contextService";

type HostAnalysis = Pick<
  AnalysisArtifact,
  "hostCoupling" | "uxFiles" | "hostFiles" | "layeredComponents" | "metrics"
>;

interface Source {
  path: string;
  file: string;
  node: ts.SourceFile;
}

interface Flow {
  fromComponent: string;
  fromProp: string;
  toComponent: string;
  toProp: string;
  evidence: Evidence;
}

interface SpreadFlow {
  fromComponent: string;
  props: string[];
  toComponent: string;
  evidence: Evidence;
}

interface Component {
  props: Map<string, string>;
  objectProps: Set<string>;
}

const hostSignals: HostSignal[] = [
  "context",
  "domElement",
  "displayMode",
  "dynamicData",
  "pageContext",
  "window",
  "document",
  "jQuery",
  "domManipulation",
  "contextService",
];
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
const layeredNames = new Set([
  "Callout",
  "Coachmark",
  "ContextualMenu",
  "Dialog",
  "Layer",
  "LayerHost",
  "Modal",
  "Panel",
  "TeachingBubble",
  "TooltipHost",
]);
const styleExtensions = [".css", ".scss", ".sass", ".less"];

async function findStyles(directory: string): Promise<Set<string>> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .filter(
        (entry) => !entry.isDirectory() || !ignoredDirectories.has(entry.name),
      )
      .map(async (entry) => {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) return findStyles(path);
        return entry.isFile() &&
          styleExtensions.some((ext) => path.endsWith(ext))
          ? new Set([path])
          : new Set<string>();
      }),
  );
  return new Set(nested.flatMap((set) => [...set]));
}

function repoPath(repo: string, file: string): string {
  return relative(repo, file).split(sep).join("/");
}

function evidenceFor(repo: string, source: Source, node: ts.Node): Evidence {
  const start = source.node.getLineAndCharacterOfPosition(
    node.getStart(source.node),
  );
  const end = source.node.getLineAndCharacterOfPosition(node.getEnd());
  return {
    file: repoPath(repo, source.path),
    startLine: start.line + 1,
    endLine: end.line + 1,
  };
}

function lineEvidence(
  repo: string,
  file: string,
  text: string,
  marker?: string,
): Evidence {
  const lines = text.split(/\r?\n/);
  const index = marker
    ? lines.findIndex((line) => line.includes(marker))
    : lines.findIndex((line) => line.trim().length > 0);
  const line = Math.max(index + 1, 1);
  return {
    file: repoPath(repo, file),
    startLine: line,
    endLine: line,
  };
}

function componentName(node: ts.Node): string | undefined {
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
  if (ts.isClassDeclaration(node)) return node.name?.text;
  return undefined;
}

function hasJsx(node: ts.Node): boolean {
  let result = false;
  const visit = (child: ts.Node): void => {
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child))
      result = true;
    if (!result) ts.forEachChild(child, visit);
  };
  visit(node);
  return result;
}

function hasComponentRender(node: ts.Node): boolean {
  if (hasJsx(node)) return true;
  let result = false;
  const visit = (child: ts.Node): void => {
    if (
      ts.isCallExpression(child) &&
      ((ts.isPropertyAccessExpression(child.expression) &&
        child.expression.name.text === "createElement") ||
        (ts.isIdentifier(child.expression) &&
          child.expression.text === "createElement"))
    ) {
      result = true;
    }
    if (!result) ts.forEachChild(child, visit);
  };
  visit(node);
  return result;
}

function isReactClass(node: ts.ClassDeclaration): boolean {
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

function componentProps(node: ts.Node): Component {
  const props = new Map<string, string>();
  const objectProps = new Set<string>();
  if (ts.isClassDeclaration(node)) {
    objectProps.add("this.props");
    const visit = (child: ts.Node): void => {
      if (
        ts.isPropertyAccessExpression(child) &&
        ts.isPropertyAccessExpression(child.expression) &&
        child.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        child.expression.name.text === "props"
      ) {
        props.set(`this.props.${child.name.text}`, child.name.text);
      }
      ts.forEachChild(child, visit);
    };
    visit(node);
    return { props, objectProps };
  }
  const functionNode =
    ts.isVariableDeclaration(node) &&
    node.initializer &&
    (ts.isArrowFunction(node.initializer) ||
      ts.isFunctionExpression(node.initializer))
      ? node.initializer
      : node;
  const parameter = ts.isFunctionLike(functionNode)
    ? functionNode.parameters[0]?.name
    : undefined;
  if (parameter && ts.isObjectBindingPattern(parameter)) {
    for (const element of parameter.elements) {
      if (!ts.isIdentifier(element.name)) continue;
      const property = element.propertyName?.getText() ?? element.name.text;
      props.set(element.name.text, property);
    }
  } else if (parameter && ts.isIdentifier(parameter)) {
    objectProps.add(parameter.text);
    const visit = (child: ts.Node): void => {
      if (
        ts.isPropertyAccessExpression(child) &&
        ts.isIdentifier(child.expression) &&
        child.expression.text === parameter.text
      ) {
        props.set(`${parameter.text}.${child.name.text}`, child.name.text);
      }
      ts.forEachChild(child, visit);
    };
    if (
      ts.isFunctionLike(functionNode) &&
      "body" in functionNode &&
      functionNode.body
    ) {
      visit(functionNode.body as ts.Node);
    }
  }
  return { props, objectProps };
}

function propReference(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression)) return expression.text;
  if (
    ts.isPropertyAccessExpression(expression) &&
    expression.expression.kind === ts.SyntaxKind.ThisKeyword
  ) {
    return `this.${expression.name.text}`;
  }
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
    expression.expression.name.text === "props"
  ) {
    return `this.props.${expression.expression.name.text}`;
  }
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression)
  ) {
    return `${expression.expression.text}.${expression.name.text}`;
  }
  return undefined;
}

function jsxName(node: ts.JsxTagNameExpression): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    return `${node.expression.text}.${node.name.text}`;
  }
  return undefined;
}

function expressionInAttribute(
  attribute: ts.JsxAttribute,
): ts.Expression | undefined {
  if (!attribute.initializer) return undefined;
  if (ts.isJsxExpression(attribute.initializer))
    return attribute.initializer.expression;
  return ts.isStringLiteral(attribute.initializer)
    ? attribute.initializer
    : undefined;
}

function signalInExpression(expression: ts.Expression): HostSignal[] {
  const text = expression.getText();
  const found: HostSignal[] = [];
  if (/\bthis\s*\.\s*context\b/.test(text)) found.push("context");
  if (/\bthis\s*\.\s*domElement\b/.test(text)) found.push("domElement");
  if (/\b(?:this\s*\.\s*)?displayMode\b/.test(text)) found.push("displayMode");
  if (/dynamicData/i.test(text)) found.push("dynamicData");
  if (/\bpageContext\b/.test(text)) found.push("pageContext");
  if (/\bwindow\b/.test(text)) found.push("window");
  if (/\b(?:document|ownerDocument)\b/.test(text)) found.push("document");
  if (/\b(?:jQuery|\$)\s*\(/.test(text)) found.push("jQuery");
  return found;
}

function isThemeRoot(
  node: ts.PropertyAccessExpression,
  source: Source,
): boolean {
  const parent = node.parent;
  if (
    ts.isPropertyAssignment(parent) &&
    /^(?:root|rootElement|container)$/i.test(
      parent.name.getText(source.node),
    ) &&
    ts.isObjectLiteralExpression(parent.parent)
  ) {
    const call = parent.parent.parent;
    return (
      (ts.isCallExpression(call) || ts.isNewExpression(call)) &&
      (/theme/i.test(call.expression.getText(source.node)) ||
        (ts.isCallExpression(call) &&
          /(?:^|\.)createElement$/.test(call.expression.getText(source.node)) &&
          !!call.arguments[0] &&
          /theme/i.test(call.arguments[0].getText(source.node))))
    );
  }
  if (
    ts.isJsxExpression(parent) &&
    ts.isJsxAttribute(parent.parent) &&
    /^(?:root|rootElement|container)$/i.test(
      parent.parent.name.getText(source.node),
    )
  ) {
    const element = parent.parent.parent.parent;
    return (
      (ts.isJsxOpeningElement(element) ||
        ts.isJsxSelfClosingElement(element)) &&
      /theme/i.test(element.tagName.getText(source.node))
    );
  }
  return false;
}

function hostFindings(
  repo: string,
  reachable: Source[],
  webpart: Source,
  webpartClass: ts.ClassDeclaration | undefined,
  checker: ts.TypeChecker,
): HostCouplingFinding[] {
  const components = new Map<string, Component>();
  const flows: Flow[] = [];
  const spreads: SpreadFlow[] = [];
  const hosts = new Map<HostSignal, Evidence[]>();
  const hostRoots = new Map<HostSignal, Set<string>>();
  const uxRoots = new Map<HostSignal, Set<string>>();
  const depths = new Map<HostSignal, number>();
  const uxDepths = new Map<HostSignal, number>();
  const addHost = (signal: HostSignal, evidence: Evidence): void => {
    const findings = hosts.get(signal) ?? [];
    findings.push(evidence);
    hosts.set(signal, findings);
  };
  for (const source of reachable) {
    const documentAliases = new Set<ts.Symbol>();
    const isDocumentReceiver = (expression: ts.Expression): boolean => {
      if (ts.isIdentifier(expression)) {
        const symbol = checker.getSymbolAtLocation(expression);
        return (
          expression.text === "document" ||
          (symbol !== undefined && documentAliases.has(symbol))
        );
      }
      if (ts.isPropertyAccessExpression(expression)) {
        return (
          expression.name.text === "ownerDocument" ||
          expression.getText(source.node) === "window.document" ||
          isDocumentReceiver(expression.expression)
        );
      }
      return false;
    };
    const aliases = new Map<string, ts.Expression>();
    const aliasScopes = new Map<string, string>();
    const aliasKey = (
      owner: string | undefined,
      scope: string,
      reference: string,
    ): string =>
      `${owner ?? ""}:${reference.startsWith("this.") ? "" : scope}:${reference}`;
    const collect = (node: ts.Node): void => {
      const name = componentName(node);
      const functionLike =
        ts.isFunctionLike(node) &&
        (ts.isFunctionDeclaration(node) ||
          ts.isArrowFunction(node) ||
          ts.isFunctionExpression(node));
      const reactClass = ts.isClassDeclaration(node) && isReactClass(node);
      if (
        name &&
        /^[A-Z]/.test(name) &&
        hasComponentRender(node) &&
        (functionLike || reactClass || ts.isVariableDeclaration(node))
      ) {
        components.set(name, componentProps(node));
      }
      ts.forEachChild(node, collect);
    };
    collect(source.node);

    const markSameFileUx = (node: ts.Node, signal: HostSignal): void => {
      if (source.path !== webpart.path) return;
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (parent === webpartClass) return;
        const name = componentName(parent);
        if (name && components.has(name)) {
          uxDepths.set(signal, Math.max(uxDepths.get(signal) ?? 0, 1));
          return;
        }
      }
    };
    const visitSignals = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        isDocumentReceiver(node.initializer)
      ) {
        const symbol = checker.getSymbolAtLocation(node.name);
        if (symbol) documentAliases.add(symbol);
      }
      if (
        ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
          node.tagName.getText(source.node).toLowerCase() === "iframe") ||
        (ts.isCallExpression(node) &&
          /(?:^|\.)createElement$/.test(node.expression.getText(source.node)) &&
          node.arguments[0] &&
          ts.isStringLiteralLike(node.arguments[0]) &&
          node.arguments[0].text.toLowerCase() === "iframe")
      ) {
        addHost("domManipulation", evidenceFor(repo, source, node));
      }
      if (
        source.path !== webpart.path &&
        ts.isParameter(node) &&
        node.type &&
        /\b(?:WebPartContext|BaseComponentContext)\b/.test(
          node.type.getText(source.node),
        )
      ) {
        addHost("contextService", evidenceFor(repo, source, node));
        depths.set("contextService", 1);
        uxDepths.set("contextService", 1);
      }
      if (ts.isPropertyAccessExpression(node)) {
        const member = node.name.text;
        if (
          member === "context" &&
          node.expression.kind === ts.SyntaxKind.ThisKeyword
        )
          addHost("context", evidenceFor(repo, source, node));
        if (
          member === "domElement" &&
          node.expression.kind === ts.SyntaxKind.ThisKeyword
        ) {
          addHost("domElement", evidenceFor(repo, source, node));
          const parent = node.parent;
          const method =
            ts.isCallExpression(parent) &&
            parent.expression.getText(source.node);
          const index = ts.isCallExpression(parent)
            ? parent.arguments.indexOf(node)
            : -1;
          const inWebpartClass =
            source.path === webpart.path &&
            webpartClass !== undefined &&
            node.pos >= webpartClass.pos &&
            node.end <= webpartClass.end;
          const mount =
            inWebpartClass &&
            ((index === 0 &&
              /(?:^|\.)(?:createRoot|unmountComponentAtNode)$/.test(
                method || "",
              )) ||
              (index === 1 &&
                /^(?:render|ReactDOM\.render|ReactDom\.render)$/.test(
                  method || "",
                )));
          const ownerDocument =
            ts.isPropertyAccessExpression(parent) &&
            parent.expression === node &&
            parent.name.text === "ownerDocument";
          if (
            !mount &&
            !ownerDocument &&
            !(inWebpartClass && isThemeRoot(node, source))
          )
            addHost("domManipulation", evidenceFor(repo, source, node));
        }
        if (
          member === "displayMode" &&
          node.expression.kind === ts.SyntaxKind.ThisKeyword
        ) {
          addHost("displayMode", evidenceFor(repo, source, node));
          markSameFileUx(node, "displayMode");
        }
        if (member === "pageContext") {
          addHost("pageContext", evidenceFor(repo, source, node));
          markSameFileUx(node, "pageContext");
        }
        if (member === "ownerDocument")
          addHost("document", evidenceFor(repo, source, node));
        if (/dynamicData/i.test(node.getText(source.node))) {
          addHost("dynamicData", evidenceFor(repo, source, node));
          markSameFileUx(node, "dynamicData");
        }
        if (
          ((member === "innerHTML" || member === "outerHTML") &&
            ts.isBinaryExpression(node.parent) &&
            node.parent.left === node &&
            node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) ||
          (([
            "querySelector",
            "querySelectorAll",
            "getElementById",
            "createElement",
            "appendChild",
            "removeChild",
            "replaceChild",
            "insertBefore",
            "append",
            "prepend",
            "replaceChildren",
          ].includes(member) ||
            (["add", "remove", "toggle", "replace"].includes(member) &&
              ts.isPropertyAccessExpression(node.expression) &&
              node.expression.name.text === "classList")) &&
            isDocumentReceiver(node.expression) &&
            ts.isCallExpression(node.parent) &&
            node.parent.expression === node)
        )
          addHost("domManipulation", evidenceFor(repo, source, node));
      }
      if (ts.isIdentifier(node)) {
        if (node.text === "window")
          addHost("window", evidenceFor(repo, source, node));
        if (node.text === "document")
          addHost("document", evidenceFor(repo, source, node));
        if (/dynamicData/i.test(node.text)) {
          addHost("dynamicData", evidenceFor(repo, source, node));
          markSameFileUx(node, "dynamicData");
        }
        if (
          (node.text === "$" || node.text === "jQuery") &&
          ts.isCallExpression(node.parent) &&
          node.parent.expression === node
        ) {
          addHost("jQuery", evidenceFor(repo, source, node.parent));
        }
      }
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === "jquery"
      ) {
        addHost("jQuery", evidenceFor(repo, source, node));
      }
      ts.forEachChild(node, visitSignals);
    };
    visitSignals(source.node);

    const collectAliases = (
      node: ts.Node,
      owner?: string,
      scope = "",
    ): void => {
      let current = owner;
      let currentScope = scope;
      if (ts.isClassDeclaration(node)) {
        current = node.name?.text;
        currentScope = "";
      } else {
        const name = componentName(node);
        if (name && components.has(name)) {
          current = name;
          currentScope = `${node.pos}`;
        } else if (
          ts.isMethodDeclaration(node) ||
          ts.isConstructorDeclaration(node)
        ) {
          currentScope = `${node.pos}`;
        }
      }
      const addAlias = (
        reference: string,
        initializer: ts.Expression,
      ): void => {
        const key = aliasKey(current, currentScope, reference);
        aliases.set(key, initializer);
        aliasScopes.set(key, currentScope);
      };
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer
      ) {
        addAlias(node.name.text, node.initializer);
      } else if (
        ts.isPropertyDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer
      ) {
        addAlias(`this.${node.name.text}`, node.initializer);
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        const key = propReference(node.left);
        if (key) addAlias(key, node.right);
      }
      ts.forEachChild(node, (child) =>
        collectAliases(child, current, currentScope),
      );
    };
    collectAliases(source.node);

    const visitJsx = (
      node: ts.Node,
      owner?: string,
      inWebpart = false,
      scope = "",
    ): void => {
      let current = owner;
      let isWebpart = inWebpart;
      let currentScope = scope;
      if (ts.isClassDeclaration(node)) {
        current = node.name?.text;
        isWebpart = source.path === webpart.path;
        currentScope = "";
      } else {
        const name = componentName(node);
        if (name && components.has(name)) {
          current = name;
          isWebpart = false;
          currentScope = `${node.pos}`;
        } else if (
          ts.isMethodDeclaration(node) ||
          ts.isConstructorDeclaration(node)
        ) {
          currentScope = `${node.pos}`;
        }
      }
      const parent = current ? components.get(current) : undefined;
      const track = (
        target: string,
        prop: string,
        expression: ts.Expression,
        evidenceNode: ts.Node,
        serviceArgument = false,
        expressionScope = currentScope,
      ): void => {
        const references = new Set<string>();
        const signals = new Set<HostSignal>();
        const directSignals = new Set<HostSignal>();
        const seen = new Set<string>();
        const inspect = (
          child: ts.Node,
          aliasScope: string,
          indirect = false,
        ): void => {
          if (
            ts.isArrowFunction(child) ||
            ts.isFunctionExpression(child) ||
            ts.isFunctionDeclaration(child)
          ) {
            return;
          }
          const nested =
            indirect || ts.isCallExpression(child) || ts.isNewExpression(child);
          const addSignal = (signal: HostSignal, direct = true): void => {
            signals.add(signal);
            if (!nested && direct) directSignals.add(signal);
          };
          if (ts.isExpression(child)) {
            const reference = propReference(child);
            if (reference) {
              if (parent?.props.has(reference)) {
                references.add(parent.props.get(reference)!);
              }
              const key = aliasKey(current, aliasScope, reference);
              const initializer = aliases.get(key);
              if (initializer && !seen.has(key)) {
                seen.add(key);
                // Class fields may be assigned in another method.
                const initializerScope = aliasScopes.get(key) ?? aliasScope;
                inspect(initializer, initializerScope, nested);
              }
            }
            if (
              ts.isPropertyAccessExpression(child) &&
              (child.expression.kind === ts.SyntaxKind.ThisKeyword ||
                child.name.text === "pageContext" ||
                child.name.text === "ownerDocument" ||
                /dynamicData/i.test(child.name.text))
            ) {
              for (const signal of signalInExpression(child)) {
                const isLeaf =
                  !ts.isPropertyAccessExpression(child.parent) ||
                  child.parent.expression !== child;
                const member = child.name.text;
                const direct =
                  isLeaf &&
                  (signal === "context"
                    ? member === "context"
                    : signal === "domElement"
                      ? member === "domElement"
                      : signal === "pageContext"
                        ? member === "pageContext"
                        : signal === "document"
                          ? member === "ownerDocument"
                          : true);
                addSignal(signal, direct);
              }
            } else if (
              ts.isIdentifier(child) &&
              (child.text === "window" || child.text === "document")
            ) {
              addSignal(child.text);
            } else if (
              ts.isIdentifier(child) &&
              /dynamicData/i.test(child.text)
            ) {
              addSignal("dynamicData");
            } else if (
              ts.isCallExpression(child) &&
              ts.isIdentifier(child.expression) &&
              (child.expression.text === "$" ||
                child.expression.text === "jQuery")
            ) {
              addSignal("jQuery");
            }
          }
          if (ts.isPropertyAccessExpression(child)) {
            inspect(child.expression, aliasScope, nested);
            return;
          }
          if (ts.isPropertyAssignment(child)) {
            inspect(child.initializer, aliasScope, nested);
            return;
          }
          ts.forEachChild(child, (item) => inspect(item, aliasScope, nested));
        };
        inspect(expression, expressionScope);
        for (const signal of signals) {
          depths.set(signal, Math.max(depths.get(signal) ?? 0, 1));
        }
        if (serviceArgument) return;
        if (isWebpart) {
          for (const signal of signals) {
            const roots = hostRoots.get(signal) ?? new Set<string>();
            roots.add(`${target}:${prop}`);
            hostRoots.set(signal, roots);
          }
          for (const signal of directSignals) {
            const roots = uxRoots.get(signal) ?? new Set<string>();
            roots.add(`${target}:${prop}`);
            uxRoots.set(signal, roots);
          }
        }
        for (const fromProp of references) {
          flows.push({
            fromComponent: current!,
            fromProp,
            toComponent: target,
            toProp: prop,
            evidence: evidenceFor(repo, source, evidenceNode),
          });
        }
      };
      const trackObject = (
        target: string,
        expression: ts.Expression,
        objectScope = currentScope,
        seen = new Set<string>(),
      ): void => {
        if (ts.isObjectLiteralExpression(expression)) {
          for (const property of expression.properties) {
            if (
              ts.isPropertyAssignment(property) &&
              (ts.isIdentifier(property.name) ||
                ts.isStringLiteral(property.name))
            ) {
              track(
                target,
                property.name.text,
                property.initializer,
                property,
                false,
                objectScope,
              );
            } else if (ts.isShorthandPropertyAssignment(property)) {
              track(
                target,
                property.name.text,
                property.name,
                property,
                false,
                objectScope,
              );
            } else if (ts.isSpreadAssignment(property)) {
              trackObject(target, property.expression, objectScope, seen);
            }
          }
        } else {
          const reference = propReference(expression);
          if (reference && parent?.objectProps.has(reference)) {
            spreads.push({
              fromComponent: current!,
              props: [...parent.props.values()],
              toComponent: target,
              evidence: evidenceFor(repo, source, expression),
            });
          }
          const key = reference && aliasKey(current, objectScope, reference);
          const initializer = key && aliases.get(key);
          if (key && initializer && !seen.has(key)) {
            seen.add(key);
            trackObject(
              target,
              initializer,
              aliasScopes.get(key) ?? objectScope,
              seen,
            );
          }
        }
      };
      if (
        (ts.isNewExpression(node) ||
          (ts.isCallExpression(node) &&
            (/(?:service|factory)/i.test(
              node.expression.getText(source.node),
            ) ||
              (ts.isIdentifier(node.expression) &&
                /^(?:create|make|build)[A-Z]/.test(node.expression.text) &&
                node.expression.text !== "createElement" &&
                node.expression.text !== "createRoot")))) &&
        node.arguments
      ) {
        for (const argument of node.arguments) {
          track("", "", argument, argument, true);
        }
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const target = jsxName(node.tagName);
        if (target) {
          for (const property of node.attributes.properties) {
            if (ts.isJsxAttribute(property) && ts.isIdentifier(property.name)) {
              const expression = expressionInAttribute(property);
              if (expression) {
                track(target, property.name.text, expression, property);
                for (const signal of signalInExpression(expression)) {
                  const evidence = evidenceFor(repo, source, property);
                  addHost(signal, evidence);
                }
              }
            } else if (ts.isJsxSpreadAttribute(property)) {
              const spread = property.expression;
              if (ts.isObjectLiteralExpression(spread)) {
                for (const member of spread.properties) {
                  if (ts.isPropertyAssignment(member)) {
                    const name =
                      ts.isIdentifier(member.name) ||
                      ts.isStringLiteral(member.name)
                        ? member.name.text
                        : undefined;
                    if (!name) continue;
                    track(target, name, member.initializer, member);
                    for (const signal of signalInExpression(
                      member.initializer,
                    )) {
                      addHost(signal, evidenceFor(repo, source, member));
                    }
                  } else if (ts.isShorthandPropertyAssignment(member)) {
                    track(target, member.name.text, member.name, member);
                  }
                }
              } else {
                trackObject(target, spread);
              }
            }
          }
        }
      }
      if (
        ts.isCallExpression(node) &&
        ((ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "createElement") ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === "createElement"))
      ) {
        const [type, properties] = node.arguments;
        const target = type && propReference(type);
        if (target && properties) trackObject(target, properties);
      }
      ts.forEachChild(node, (child) =>
        visitJsx(child, current, isWebpart, currentScope),
      );
    };
    visitJsx(source.node);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const spread of spreads) {
      const incoming = [
        ...flows
          .filter((flow) => flow.toComponent === spread.fromComponent)
          .map((flow) => flow.toProp),
        ...[...hostRoots.values()].flatMap((roots) =>
          [...roots]
            .filter((root) => root.startsWith(`${spread.fromComponent}:`))
            .map((root) => root.slice(spread.fromComponent.length + 1)),
        ),
      ];
      for (const prop of new Set([...spread.props, ...incoming])) {
        if (
          flows.some(
            (item) =>
              item.fromComponent === spread.fromComponent &&
              item.fromProp === prop &&
              item.toComponent === spread.toComponent &&
              item.toProp === prop,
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
        changed = true;
      }
    }
  }

  for (const signal of hosts.keys()) {
    if (
      hosts
        .get(signal)
        ?.some((item) =>
          reachable.some(
            (source) =>
              source.file === item.file &&
              source.path !== webpart.path &&
              ["component", "hook"].includes(roleFor(source.path, source)),
          ),
        )
    ) {
      uxDepths.set(signal, Math.max(uxDepths.get(signal) ?? 0, 1));
    }
    const follow = (
      state: string,
      depth: number,
      chain: Set<string>,
      ux: boolean,
    ): void => {
      if (chain.has(state)) return;
      depths.set(signal, Math.max(depths.get(signal) ?? 0, depth));
      const [component, prop] = state.split(":");
      if (ux && component && components.has(component)) {
        uxDepths.set(signal, Math.max(uxDepths.get(signal) ?? 0, depth));
      }
      const next = new Set(chain).add(state);
      for (const flow of flows) {
        if (flow.fromComponent !== component || flow.fromProp !== prop)
          continue;
        follow(`${flow.toComponent}:${flow.toProp}`, depth + 1, next, ux);
      }
    };
    for (const root of hostRoots.get(signal) ?? []) {
      follow(root, 1, new Set(), false);
    }
    for (const root of uxRoots.get(signal) ?? []) {
      follow(root, 1, new Set(), true);
    }
    if (!depths.has(signal)) depths.set(signal, 0);
  }

  return hostSignals.flatMap((kind) => {
    const evidence = hosts.get(kind);
    if (!evidence?.length) return [];
    const unique = [
      ...new Map(
        evidence.map((item) => [
          `${item.file}:${item.startLine}:${item.endLine}`,
          item,
        ]),
      ).values(),
    ];
    return [
      {
        kind,
        depth: depths.get(kind) ?? 0,
        ...(uxDepths.has(kind) || (depths.get(kind) ?? 0) > 0
          ? { uxDepth: uxDepths.get(kind) ?? 0 }
          : {}),
        evidence: unique as [Evidence, ...Evidence[]],
      },
    ];
  });
}

function graphFiles(
  project: Project,
  repo: string,
  entry: SourceFile,
): Set<string> {
  const sourceFiles = project.getSourceFiles();
  const known = new Set(
    sourceFiles.map((source) => resolve(source.getFilePath())),
  );
  const configPath = resolve(repo, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const configOptions = config.error
    ? {}
    : ts.parseJsonConfigFileContent(config.config, ts.sys, repo, {}, configPath)
        .options;
  const options = configOptions;
  const visited = new Set<string>();
  const queue = [resolve(entry.getFilePath())];
  while (queue.length) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const file = sourceFiles.find(
      (source) => resolve(source.getFilePath()) === current,
    );
    if (!file) continue;
    for (const declaration of file.getImportDeclarations()) {
      const specifier = declaration.getModuleSpecifierValue();
      const resolved = ts.resolveModuleName(specifier, current, options, ts.sys)
        .resolvedModule?.resolvedFileName;
      if (
        resolved &&
        known.has(resolve(resolved)) &&
        !visited.has(resolve(resolved))
      )
        queue.push(resolve(resolved));
    }
  }
  return visited;
}

function layeredComponents(
  repo: string,
  sources: Source[],
): LayeredComponentFinding[] {
  const matches = new Map<string, Evidence[]>();
  const add = (name: string, source: Source, node: ts.Node): void => {
    if (!layeredNames.has(name)) return;
    const items = matches.get(name) ?? [];
    items.push(evidenceFor(repo, source, node));
    matches.set(name, items);
  };
  for (const source of sources) {
    const bindings = new Map<string, string>();
    const namespaces = new Set<string>();
    for (const statement of source.node.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !(
          statement.moduleSpecifier.text === "@fluentui/react" ||
          statement.moduleSpecifier.text.startsWith("@fluentui/react/")
        ) ||
        !statement.importClause?.namedBindings
      ) {
        continue;
      }
      const named = statement.importClause.namedBindings;
      if (ts.isNamedImports(named)) {
        for (const element of named.elements) {
          const original = element.propertyName?.text ?? element.name.text;
          if (layeredNames.has(original))
            bindings.set(element.name.text, original);
        }
      } else if (ts.isNamespaceImport(named)) {
        namespaces.add(named.name.text);
      }
    }
    const visit = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const name = jsxName(node.tagName);
        if (name) {
          const [prefix, member] = name.split(".");
          if (member && namespaces.has(prefix!)) add(member, source, node);
          else if (bindings.has(name)) add(bindings.get(name)!, source, node);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source.node);
  }
  return [...matches.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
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

function roleFor(file: string, source?: Source): string {
  const path = file.toLowerCase();
  if (/\.(?:css|scss|sass|less)$/.test(path)) return "style";
  if (path.includes("/hooks/") || /(?:^|\/)use[A-Z]/.test(file)) return "hook";
  if (path.includes("/models/") || path.includes("/types/")) return "model";
  if (path.includes("/services/")) return "service";
  if (path.includes("/components/") || (source && hasJsx(source.node)))
    return "component";
  return "ux";
}

async function manifestFiles(repo: string, alias: string): Promise<string[]> {
  const result: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name))
          await visit(resolve(directory, entry.name));
      } else if (entry.isFile() && entry.name.endsWith(".manifest.json")) {
        const path = resolve(directory, entry.name);
        const parsed = ts.parseConfigFileTextToJson(
          path,
          await readFile(path, "utf8"),
        );
        if (parsed.config?.alias === alias) result.push(path);
      }
    }
  };
  await visit(repo);
  return result;
}

export async function analyzeHostCoupling(
  project: Project,
  repo: string,
  selectedAlias?: string,
): Promise<HostAnalysis> {
  const root = resolve(repo);
  const allSources: Source[] = project
    .getSourceFiles()
    .filter(
      (source) =>
        relative(root, resolve(source.getFilePath())).split(sep)[0] === "src",
    )
    .map((source) => {
      const path = resolve(source.getFilePath());
      return {
        path,
        file: repoPath(root, path),
        node: source.compilerNode as unknown as ts.SourceFile,
      };
    });
  const candidates = allSources.filter((source) =>
    source.node.statements.some(
      (statement) =>
        ts.isClassDeclaration(statement) &&
        Boolean(statement.name) &&
        statement.heritageClauses?.some((clause) =>
          clause.types.some((type) =>
            type.expression
              .getText(source.node)
              .includes("BaseClientSideWebPart"),
          ),
        ),
    ),
  );
  let webpart =
    candidates.find((source) =>
      source.node.statements.some(
        (statement) =>
          ts.isClassDeclaration(statement) &&
          statement.name?.text === selectedAlias,
      ),
    ) ?? (candidates.length === 1 ? candidates[0] : undefined);
  if (!webpart && selectedAlias) {
    const manifests = await manifestFiles(root, selectedAlias);
    const directory = manifests[0] ? dirname(manifests[0]) : undefined;
    webpart = allSources
      .filter(
        (source) =>
          directory &&
          source.path.startsWith(`${directory}${sep}`) &&
          hasJsx(source.node),
      )
      .sort((left, right) => left.path.length - right.path.length)[0];
  }
  if (!webpart)
    throw new Error("Could not locate webpart source for host analysis.");
  const webpartClass = webpart.node.statements.find(
    (statement): statement is ts.ClassDeclaration =>
      ts.isClassDeclaration(statement) &&
      Boolean(
        statement.heritageClauses?.some((clause) =>
          clause.types.some((type) =>
            type.expression
              .getText(webpart.node)
              .includes("BaseClientSideWebPart"),
          ),
        ),
      ),
  );
  const alias = webpartClass?.name?.text ?? selectedAlias;
  if (!alias) throw new Error("Webpart class has no name.");
  const reachablePaths = graphFiles(
    project,
    root,
    project.getSourceFileOrThrow(webpart.path),
  );
  const reachable = allSources.filter((source) =>
    reachablePaths.has(source.path),
  );
  const stylePaths = await findStyles(resolve(root, "src"));
  const reachableStyles = new Map<string, Evidence>();
  const configPath = resolve(root, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const compilerOptions = config.error
    ? {}
    : ts.parseJsonConfigFileContent(config.config, ts.sys, root, {}, configPath)
        .options;
  for (const source of reachable) {
    for (const statement of source.node.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        continue;
      }
      const specifier = statement.moduleSpecifier.text;
      const modulePath = ts.resolveModuleName(
        specifier,
        source.path,
        compilerOptions,
        ts.sys,
      ).resolvedModule?.resolvedFileName;
      const candidates = [
        ...(modulePath ? [resolve(modulePath)] : []),
        resolve(dirname(source.path), specifier),
        ...styleExtensions.map((ext) =>
          resolve(dirname(source.path), `${specifier}${ext}`),
        ),
      ];
      const style = candidates.find((candidate) => stylePaths.has(candidate));
      if (style) {
        reachableStyles.set(style, evidenceFor(root, source, statement));
      }
    }
  }
  const manifests = await manifestFiles(root, alias);
  const localizations = allSources
    .filter((source) => {
      const normalized = source.path.split(sep).join("/");
      return (
        (dirname(source.path) === dirname(webpart.path) ||
          source.path.startsWith(`${dirname(webpart.path)}${sep}loc${sep}`)) &&
        (normalized.includes("/loc/") || /\.loc\./i.test(source.path))
      );
    })
    .map((source) => source.path);
  const uxFiles = reachable
    .filter((source) => !webpartClass || source.path !== webpart.path)
    .map((source) => ({
      path: repoPath(root, source.path),
      role: roleFor(source.path, source),
      evidence: [lineEvidence(root, source.path, source.node.text)] as [
        Evidence,
        ...Evidence[],
      ],
    }));
  for (const [path, evidence] of reachableStyles) {
    uxFiles.push({
      path: repoPath(root, path),
      role: "style",
      evidence: [evidence] as [Evidence, ...Evidence[]],
    });
  }
  const hostFiles: AnalysisArtifact["hostFiles"] = webpartClass
    ? [
        {
          path: repoPath(root, webpart.path),
          role: "webpart",
          evidence: [evidenceFor(root, webpart, webpartClass)] as [
            Evidence,
            ...Evidence[],
          ],
        },
      ]
    : [];
  const manifestHostFiles = await Promise.all(
    manifests.map(async (path) => ({
      path: repoPath(root, path),
      role: "manifest",
      evidence: [
        lineEvidence(root, path, await readFile(path, "utf8"), '"alias"'),
      ] as [Evidence, ...Evidence[]],
    })),
  );
  hostFiles.push(...manifestHostFiles);
  hostFiles.push(
    ...localizations.map((path) => {
      const source = allSources.find((item) => item.path === path)!;
      return {
        path: repoPath(root, path),
        role: "localization",
        evidence: [lineEvidence(root, path, source.node.text)] as [
          Evidence,
          ...Evidence[],
        ],
      };
    }),
  );
  const packagePath = resolve(root, "package.json");
  let packageJson: {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  } = {};
  try {
    packageJson = JSON.parse(
      await readFile(packagePath, "utf8"),
    ) as typeof packageJson;
  } catch {
    // Analysis of an isolated fixture may not include package metadata.
  }
  const dependencies = [
    ...new Set([
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.peerDependencies ?? {}),
    ]),
  ]
    .filter(
      (name) =>
        !name.startsWith("@microsoft/sp-") && !name.startsWith("@types/"),
    )
    .sort();
  const measuredFiles = new Map<string, string>();
  for (const source of reachable)
    measuredFiles.set(source.path, source.node.text);
  for (const path of reachableStyles.keys()) {
    measuredFiles.set(path, await readFile(path, "utf8"));
  }
  for (const path of [...manifests, ...localizations]) {
    measuredFiles.set(path, await readFile(path, "utf8"));
  }
  const components = new Set<string>();
  for (const source of reachable) {
    const visit = (node: ts.Node): void => {
      const name = componentName(node);
      if (
        name &&
        /^[A-Z]/.test(name) &&
        hasJsx(node) &&
        (ts.isFunctionDeclaration(node) ||
          ts.isVariableDeclaration(node) ||
          (ts.isClassDeclaration(node) && isReactClass(node)))
      ) {
        components.add(`${source.path}:${name}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source.node);
  }
  return {
    hostCoupling: hostFindings(
      root,
      reachable,
      webpart,
      webpartClass,
      project.getTypeChecker().compilerObject as unknown as ts.TypeChecker,
    ),
    uxFiles: uxFiles.sort((a, b) => a.path.localeCompare(b.path)),
    hostFiles: hostFiles.sort((a, b) => a.path.localeCompare(b.path)),
    layeredComponents: layeredComponents(root, reachable),
    metrics: {
      files: measuredFiles.size,
      lines: [...measuredFiles.values()].reduce(
        (total, text) =>
          total + text.split(/\r?\n/).length - Number(text.endsWith("\n")),
        0,
      ),
      components: components.size,
      thirdPartyDependencies: dependencies,
    },
  };
}
