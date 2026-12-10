import * as ts from "typescript";

type Check =
  | "dark-theme"
  | "blocking-dialog"
  | "site-context"
  | "unregistered-icons";
type Input = { file: string; content: string; role: "shared" | "adapter" };
type Evidence = { file: string; startLine: number; endLine: number };
type Todo = {
  file: string;
  reason: string;
  evidence: Evidence[];
  source: "check";
  check: Check;
};

const reasons: Record<Check, string> = {
  "dark-theme": "The component may remain light in a dark Copilot host.",
  "blocking-dialog": "The dialog may be blocked in the Copilot host frame.",
  "site-context":
    "In Copilot, data is read from the site provided by the host; the required lists or data must exist there.",
  "unregistered-icons":
    "Fluent UI icons may render as empty squares in Copilot.",
};

interface Source {
  input: Input;
  ast: ts.SourceFile;
  imports: Map<string, { module: string; name: string }>;
  initializers: Map<string, ts.Expression>;
}

function visit(node: ts.Node, callback: (node: ts.Node) => void): void {
  callback(node);
  ts.forEachChild(node, (child) => visit(child, callback));
}

function parse(input: Input): Source {
  const ast = ts.createSourceFile(
    input.file,
    input.content,
    ts.ScriptTarget.Latest,
    true,
    input.file.endsWith(".tsx") || input.file.endsWith(".jsx")
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS,
  );
  const imports = new Map<string, { module: string; name: string }>();
  const initializers = new Map<string, ts.Expression>();
  visit(ast, (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const module = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (!element.isTypeOnly && !node.importClause?.isTypeOnly)
            imports.set(element.name.text, {
              module,
              name: (element.propertyName ?? element.name).text,
            });
        }
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        imports.set(bindings.name.text, { module, name: "*" });
      }
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    )
      initializers.set(node.name.text, node.initializer);
  });
  return { input, ast, imports, initializers };
}

function imported(
  source: Source,
  expression: ts.Expression | ts.JsxTagNameExpression,
  names: string[],
  modules: RegExp,
): boolean {
  if (ts.isIdentifier(expression)) {
    const item = source.imports.get(expression.text);
    return !!item && names.includes(item.name) && modules.test(item.module);
  }
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression)
  ) {
    const item = source.imports.get(expression.expression.text);
    return (
      !!item &&
      item.name === "*" &&
      names.includes(expression.name.text) &&
      modules.test(item.module)
    );
  }
  return false;
}

const fluent =
  /^(?:@fluentui\/react(?:\/.*)?|office-ui-fabric-react(?:\/.*)?)$/;
const iconModules =
  /^(?:@fluentui\/(?:react|font-icons-mdl2)(?:\/.*)?|office-ui-fabric-react(?:\/.*)?)$/;
const pnp = /^@pnp\/sp(?:\/.*)?$/;

function has(
  source: Source,
  node: ts.Node,
  predicate: (node: ts.Node) => boolean,
  seen = new Set<string>(),
): boolean {
  if (predicate(node)) return true;
  if (
    ts.isIdentifier(node) &&
    source.initializers.has(node.text) &&
    !seen.has(node.text)
  ) {
    const next = new Set(seen).add(node.text);
    if (has(source, source.initializers.get(node.text)!, predicate, next))
      return true;
  }
  return (
    ts.forEachChild(node, (child) => has(source, child, predicate, seen)) ??
    false
  );
}

function hostTheme(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "theme" &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "hostContext"
  );
}

function palette(node: ts.Node): node is ts.PropertyAssignment {
  return (
    ts.isPropertyAssignment(node) &&
    (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
    node.name.text === "palette"
  );
}

function mappedTheme(source: Source, root: ts.Node): boolean {
  const darkLike = (node: ts.Node): boolean =>
    has(source, node, (child) => {
      if (ts.isIdentifier(child) && /dark/i.test(child.text)) return true;
      if (!ts.isStringLiteralLike(child)) return false;
      const color = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(child.text)?.[1];
      if (!color) return false;
      const hex =
        color.length === 3 ? [...color].map((c) => c + c).join("") : color;
      return [0, 2, 4].every(
        (offset) => parseInt(hex.slice(offset, offset + 2), 16) < 96,
      );
    });
  const hostChoice = (node: ts.Node): node is ts.ConditionalExpression => {
    if (
      !ts.isConditionalExpression(node) ||
      !has(source, node.condition, hostTheme) ||
      node.whenTrue.getText(source.ast) === node.whenFalse.getText(source.ast)
    )
      return false;
    let darkOnTrue: boolean | undefined;
    has(source, node.condition, (child) => {
      if (!ts.isBinaryExpression(child)) return false;
      const literal = ts.isStringLiteralLike(child.left)
        ? child.left
        : ts.isStringLiteralLike(child.right)
          ? child.right
          : undefined;
      if (!literal || !/^(?:dark|light)$/i.test(literal.text)) return false;
      const negated =
        child.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken ||
        child.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
      darkOnTrue = (literal.text.toLowerCase() === "dark") !== negated;
      return true;
    });
    return (
      darkOnTrue !== undefined &&
      darkLike(darkOnTrue ? node.whenTrue : node.whenFalse)
    );
  };
  const mappedPalette = (node: ts.Node): boolean =>
    has(source, node, (child) => hostChoice(child));
  return has(source, root, (node) => {
    if (palette(node) && mappedPalette(node.initializer)) return true;
    if (
      ts.isShorthandPropertyAssignment(node) &&
      node.name.text === "palette" &&
      mappedPalette(node.name)
    )
      return true;
    if (hostChoice(node)) {
      return (
        has(source, node.whenTrue, palette) &&
        has(source, node.whenFalse, palette)
      );
    }
    return false;
  });
}

function hasMappedTheme(source: Source): boolean {
  let found = false;
  visit(source.ast, (node) => {
    if (found) return;
    if (
      ts.isCallExpression(node) &&
      imported(source, node.expression, ["createTheme", "loadTheme"], fluent)
    ) {
      found = node.arguments.some((arg) => mappedTheme(source, arg));
    }
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      imported(source, node.tagName, ["ThemeProvider"], fluent)
    ) {
      for (const prop of node.attributes.properties) {
        if (
          ts.isJsxAttribute(prop) &&
          prop.name.getText(source.ast) === "theme" &&
          prop.initializer &&
          ts.isJsxExpression(prop.initializer) &&
          prop.initializer.expression
        )
          found ||= mappedTheme(source, prop.initializer.expression);
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "createElement" &&
      node.arguments[0] &&
      imported(source, node.arguments[0], ["ThemeProvider"], fluent) &&
      node.arguments[1]
    ) {
      const props = node.arguments[1];
      if (ts.isObjectLiteralExpression(props)) {
        for (const prop of props.properties)
          if (
            ts.isPropertyAssignment(prop) &&
            prop.name.getText(source.ast) === "theme"
          )
            found ||= mappedTheme(source, prop.initializer);
      }
    }
  });
  return found;
}

function isShadowed(node: ts.Identifier): boolean {
  const binds = (name: ts.BindingName): boolean =>
    ts.isIdentifier(name)
      ? name.text === node.text
      : name.elements.some(
          (element) => ts.isBindingElement(element) && binds(element.name),
        );
  for (
    let scope: ts.Node | undefined = node.parent;
    scope;
    scope = scope.parent
  ) {
    if (
      !ts.isSourceFile(scope) &&
      !ts.isBlock(scope) &&
      !ts.isFunctionLike(scope)
    )
      continue;
    let shadowed = false;
    const inspect = (child: ts.Node): void => {
      if (shadowed) return;
      if (child !== scope && (ts.isFunctionLike(child) || ts.isBlock(child))) {
        if (ts.isFunctionDeclaration(child) && child.name?.text === node.text)
          shadowed = true;
        return;
      }
      if (
        ((ts.isVariableDeclaration(child) || ts.isParameter(child)) &&
          binds(child.name)) ||
        ((ts.isImportSpecifier(child) || ts.isNamespaceImport(child)) &&
          child.name.text === node.text) ||
        (ts.isImportClause(child) && child.name?.text === node.text)
      )
        shadowed = true;
      ts.forEachChild(child, inspect);
    };
    inspect(scope);
    if (shadowed) return true;
  }
  return false;
}

function contextExpression(source: Source, node: ts.Node): boolean {
  return has(
    source,
    node,
    (child) =>
      (ts.isIdentifier(child) && /^(?:context|ctx)$/i.test(child.text)) ||
      (ts.isPropertyAccessExpression(child) && child.name.text === "context"),
  );
}

function explicitUrl(source: Source, node: ts.Node): boolean {
  return has(
    source,
    node,
    (child) =>
      (ts.isStringLiteralLike(child) &&
        /^(?:https?:\/\/|\/)/i.test(child.text)) ||
      (ts.isIdentifier(child) && /(?:^url$|url$)/i.test(child.text)),
  );
}

function surroundingSpfiHasUrl(
  source: Source,
  node: ts.CallExpression,
): boolean {
  let current: ts.Node = node;
  while (current.parent && !ts.isStatement(current.parent)) {
    current = current.parent;
    if (
      ts.isCallExpression(current) &&
      imported(source, current.expression, ["spfi"], pnp) &&
      current.arguments.some((arg) => explicitUrl(source, arg))
    )
      return true;
    if (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      current.expression.name.text === "using" &&
      ts.isCallExpression(current.expression.expression) &&
      imported(
        source,
        current.expression.expression.expression,
        ["spfi"],
        pnp,
      ) &&
      current.expression.expression.arguments.some((arg) =>
        explicitUrl(source, arg),
      )
    )
      return true;
  }
  return false;
}

function evidence(source: Source, node: ts.Node): Evidence {
  return {
    file: source.input.file,
    startLine:
      source.ast.getLineAndCharacterOfPosition(node.getStart(source.ast)).line +
      1,
    endLine:
      source.ast.getLineAndCharacterOfPosition(node.getEnd() - 1).line + 1,
  };
}

export function findCopilotTodos(files: Input[]): Todo[] {
  const sources = files
    .map(parse)
    .sort((a, b) => a.input.file.localeCompare(b.input.file));
  const result = new Map<string, Todo>();
  const add = (source: Source, node: ts.Node, check: Check): void => {
    const key = JSON.stringify([source.input.file, check]);
    let todo = result.get(key);
    if (!todo) {
      todo = {
        file: source.input.file,
        reason: reasons[check],
        evidence: [],
        source: "check",
        check,
      };
      result.set(key, todo);
    }
    const item = evidence(source, node);
    if (
      !todo.evidence.some(
        (entry) =>
          entry.startLine === item.startLine && entry.endLine === item.endLine,
      )
    )
      todo.evidence.push(item);
  };
  const fluentSources = sources.filter((source) =>
    [...source.imports.values()].some((item) => fluent.test(item.module)),
  );
  if (
    fluentSources.length &&
    !sources.some(
      (source) => source.input.role === "adapter" && hasMappedTheme(source),
    )
  ) {
    const source = fluentSources[0]!;
    const declaration = source.ast.statements.find(
      (node) =>
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        fluent.test(node.moduleSpecifier.text),
    );
    if (declaration) add(source, declaration, "dark-theme");
  }

  const iconUses: { source: Source; node: ts.Node; name?: string }[] = [];
  let iconsInitialized = false;
  const registeredIcons = new Set<string>();
  for (const source of sources) {
    visit(source.ast, (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (
          (ts.isIdentifier(callee) &&
            ["alert", "confirm", "prompt"].includes(callee.text) &&
            !isShadowed(callee)) ||
          (ts.isPropertyAccessExpression(callee) &&
            ts.isIdentifier(callee.expression) &&
            callee.expression.text === "window" &&
            ["alert", "confirm", "prompt"].includes(callee.name.text) &&
            !isShadowed(callee.expression))
        )
          add(source, node, "blocking-dialog");
        if (
          imported(source, callee, ["SPFx"], pnp) &&
          node.arguments[0] &&
          contextExpression(source, node.arguments[0]) &&
          !surroundingSpfiHasUrl(source, node)
        )
          add(source, node, "site-context");
        if (
          imported(source, callee, ["spfi"], pnp) &&
          node.arguments[0] &&
          contextExpression(source, node.arguments[0]) &&
          !node.arguments.some((arg) => explicitUrl(source, arg))
        )
          add(source, node, "site-context");
        if (
          source.input.role === "adapter" &&
          imported(source, callee, ["initializeIcons"], iconModules)
        )
          iconsInitialized = true;
        if (
          source.input.role === "adapter" &&
          imported(source, callee, ["registerIcons"], iconModules) &&
          node.arguments[0]
        ) {
          visit(node.arguments[0], (child) => {
            if (
              ts.isPropertyAssignment(child) &&
              child.name.getText(source.ast) === "icons" &&
              ts.isObjectLiteralExpression(child.initializer)
            )
              for (const icon of child.initializer.properties)
                if (
                  icon.name &&
                  (ts.isIdentifier(icon.name) || ts.isStringLiteral(icon.name))
                )
                  registeredIcons.add(icon.name.text.toLowerCase());
          });
        }
      }
      if (
        ts.isPropertyAccessExpression(node) &&
        ["web", "site"].includes(node.name.text) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "pageContext"
      )
        add(source, node, "site-context");
      if (source.input.role !== "shared" || !fluentSources.length) return;
      const fluentJsxAttribute =
        ts.isJsxAttribute(node) &&
        (ts.isJsxOpeningElement(node.parent.parent) ||
          ts.isJsxSelfClosingElement(node.parent.parent)) &&
        imported(
          source,
          node.parent.parent.tagName,
          [
            "Icon",
            "FontIcon",
            "IconButton",
            "Button",
            "DefaultButton",
            "PrimaryButton",
            "ActionButton",
            "CommandBarButton",
            "CompoundButton",
            "SplitButton",
          ],
          fluent,
        );
      if (
        ts.isJsxAttribute(node) &&
        fluentJsxAttribute &&
        node.name.getText(source.ast) === "iconName"
      ) {
        const value =
          node.initializer && ts.isStringLiteral(node.initializer)
            ? node.initializer.text
            : undefined;
        iconUses.push(
          value === undefined
            ? { source, node }
            : { source, node, name: value },
        );
      }
      if (
        ts.isJsxAttribute(node) &&
        fluentJsxAttribute &&
        node.name.getText(source.ast) === "iconProps" &&
        node.initializer &&
        ts.isJsxExpression(node.initializer) &&
        node.initializer.expression
      ) {
        has(source, node.initializer.expression, (child) => {
          if (
            ts.isPropertyAssignment(child) &&
            child.name.getText(source.ast) === "iconName"
          ) {
            const value = ts.isStringLiteral(child.initializer)
              ? child.initializer.text
              : undefined;
            iconUses.push(
              value === undefined
                ? { source, node: child }
                : { source, node: child, name: value },
            );
          }
          return false;
        });
      }
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        imported(source, node.tagName, ["Icon"], fluent) &&
        !node.attributes.properties.some(
          (prop) =>
            ts.isJsxAttribute(prop) &&
            prop.name.getText(source.ast) === "iconName",
        )
      )
        iconUses.push({ source, node });
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "createElement" &&
        node.arguments[0] &&
        imported(
          source,
          node.arguments[0],
          [
            "Icon",
            "FontIcon",
            "IconButton",
            "Button",
            "DefaultButton",
            "PrimaryButton",
            "ActionButton",
            "CommandBarButton",
            "CompoundButton",
            "SplitButton",
          ],
          fluent,
        )
      ) {
        const props = node.arguments[1];
        let found = false;
        if (props)
          has(source, props, (child) => {
            if (
              ts.isPropertyAssignment(child) &&
              child.name.getText(source.ast) === "iconName"
            ) {
              const value = ts.isStringLiteral(child.initializer)
                ? child.initializer.text
                : undefined;
              iconUses.push(
                value === undefined
                  ? { source, node: child }
                  : { source, node: child, name: value },
              );
              found = true;
            }
            return false;
          });
        if (
          !found &&
          imported(source, node.arguments[0], ["Icon", "FontIcon"], fluent)
        )
          iconUses.push({ source, node });
      }
    });
  }
  if (!iconsInitialized)
    for (const use of iconUses)
      if (!use.name || !registeredIcons.has(use.name.toLowerCase()))
        add(use.source, use.node, "unregistered-icons");
  return [...result.values()].sort(
    (a, b) => a.file.localeCompare(b.file) || a.check.localeCompare(b.check),
  );
}
