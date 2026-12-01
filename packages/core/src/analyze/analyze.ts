import { readFile, readdir } from "node:fs/promises";
import {
  Node,
  Project,
  SyntaxKind,
  VariableDeclarationKind,
  type ArrowFunction,
  type Expression,
  type FunctionDeclaration,
  type FunctionExpression,
  type MethodDeclaration,
  type Node as MorphNode,
  type SourceFile,
} from "ts-morph";
import { relative, resolve, sep } from "node:path";
import { parseConfigFileTextToJson } from "typescript";
import type {
  AnalysisArtifact,
  Evidence,
  PropertyFinding,
} from "../artifact-types/analysis.js";
import { validateAnalysis } from "../schemas.js";

type JsonRecord = Record<string, unknown>;

interface Manifest {
  path: string;
  value: JsonRecord;
  text: string;
}

interface EvaluatedValue {
  resolved: boolean;
  value: unknown;
}

interface PropertyField {
  name: string;
  control: string;
  label: string | null;
  options: unknown[];
  unresolved: string[];
  evidence: Evidence;
}

interface AnalyzeOptions {
  repo: string;
  webpart?: string;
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

const controls: Record<string, string> = {
  PropertyPaneButton: "button",
  PropertyPaneCheckbox: "checkbox",
  PropertyPaneChoiceGroup: "choiceGroup",
  PropertyPaneDropdown: "dropdown",
  PropertyPaneLabel: "label",
  PropertyPaneLink: "link",
  PropertyPaneSlider: "slider",
  PropertyPaneTextField: "text",
  PropertyPaneToggle: "toggle",
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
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

async function loadManifests(repo: string): Promise<Manifest[]> {
  const paths = await findFiles(repo, (name) =>
    name.endsWith(".manifest.json"),
  );
  return Promise.all(
    paths.map(async (path) => {
      const text = await readFile(path, "utf8");
      const parsed = parseConfigFileTextToJson(path, text);
      if (parsed.error || !isRecord(parsed.config)) {
        throw new Error(
          `Invalid component manifest: ${relative(repo, path).split(sep).join("/")}.`,
        );
      }
      return { path, value: parsed.config, text };
    }),
  );
}

function evidenceFor(repo: string, file: string, node: MorphNode): Evidence {
  const path = relative(repo, file).split(sep).join("/");
  const startLine = node.getStartLineNumber();
  return {
    file: path,
    startLine,
    endLine: node.getEndLineNumber() || startLine,
  };
}

function evidenceForLine(repo: string, file: string, line: number): Evidence {
  const path = relative(repo, file).split(sep).join("/");
  return { file: path, startLine: line, endLine: line };
}

function jsonPropertyEvidence(
  repo: string,
  manifest: Manifest,
  property: string,
): Evidence {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^\\s*"${escaped}"\\s*:`).exec(manifest.text);
  const line = match
    ? manifest.text.slice(0, match.index).split(/\r?\n/).length
    : 1;
  return evidenceForLine(repo, manifest.path, line);
}

function literalValue(
  expression: Expression,
  environment: Map<string, Expression>,
  resolving: Set<string>,
): EvaluatedValue {
  const node = unwrapExpression(expression);
  if (
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node)
  ) {
    return { resolved: true, value: node.getLiteralValue() };
  }
  if (Node.isNumericLiteral(node)) {
    return { resolved: true, value: node.getLiteralValue() };
  }
  if (node.getKind() === SyntaxKind.TrueKeyword) {
    return { resolved: true, value: true };
  }
  if (node.getKind() === SyntaxKind.FalseKeyword) {
    return { resolved: true, value: false };
  }
  if (node.getKind() === SyntaxKind.NullKeyword) {
    return { resolved: true, value: null };
  }
  if (Node.isArrayLiteralExpression(node)) {
    const values = node.getElements().map((element) => {
      if (Node.isSpreadElement(element)) {
        return { resolved: false, value: null };
      }
      return literalValue(element, environment, resolving);
    });
    return {
      resolved: values.every((item) => item.resolved),
      value: values.map((item) => item.value),
    };
  }
  if (Node.isObjectLiteralExpression(node)) {
    const value: JsonRecord = {};
    let resolved = true;
    for (const property of node.getProperties()) {
      if (Node.isPropertyAssignment(property)) {
        const name = property.getNameNode();
        if (
          Node.isComputedPropertyName(name) ||
          !Node.isExpression(property.getInitializer())
        ) {
          resolved = false;
          continue;
        }
        const result = literalValue(
          property.getInitializer()!,
          environment,
          resolving,
        );
        value[property.getName()] = result.resolved ? result.value : null;
        resolved &&= result.resolved;
      } else if (Node.isShorthandPropertyAssignment(property)) {
        const result = resolveIdentifier(
          property.getName(),
          property,
          environment,
          resolving,
        );
        value[property.getName()] = result.resolved ? result.value : null;
        resolved &&= result.resolved;
      } else {
        resolved = false;
      }
    }
    return { resolved, value };
  }
  if (Node.isIdentifier(node)) {
    return resolveIdentifier(node.getText(), node, environment, resolving);
  }
  return { resolved: false, value: null };
}

function unwrapExpression(expression: Expression): Expression {
  let node = expression;
  while (
    Node.isParenthesizedExpression(node) ||
    Node.isAsExpression(node) ||
    Node.isTypeAssertion(node) ||
    Node.isNonNullExpression(node) ||
    Node.isSatisfiesExpression(node)
  ) {
    node = node.getExpression();
  }
  return node;
}

function resolveIdentifier(
  name: string,
  node: MorphNode,
  environment: Map<string, Expression>,
  resolving: Set<string>,
): EvaluatedValue {
  const argument = environment.get(name);
  if (argument) return literalValue(argument, environment, resolving);
  if (resolving.has(name)) return { resolved: false, value: null };
  const declaration = node.getSourceFile().getVariableDeclaration(name);
  const initializer = declaration?.getInitializer();
  if (
    !declaration ||
    !initializer ||
    declaration
      .getParentIfKind(SyntaxKind.VariableDeclarationList)
      ?.getDeclarationKind() !== VariableDeclarationKind.Const
  ) {
    return { resolved: false, value: null };
  }
  resolving.add(name);
  const result = literalValue(initializer, environment, resolving);
  resolving.delete(name);
  return result;
}

function getLocalFunction(
  call: MorphNode,
  name: string,
):
  | FunctionDeclaration
  | MethodDeclaration
  | ArrowFunction
  | FunctionExpression
  | undefined {
  const sourceFile = call.getSourceFile();
  const declaration = sourceFile.getFunction(name);
  if (declaration) return declaration;
  const variable = sourceFile.getVariableDeclaration(name);
  const initializer = variable?.getInitializer();
  if (
    initializer &&
    (Node.isArrowFunction(initializer) ||
      Node.isFunctionExpression(initializer))
  ) {
    return initializer;
  }
  const method = sourceFile
    .getClasses()
    .flatMap((classDeclaration) => classDeclaration.getMethods())
    .find((candidate) => candidate.getName() === name);
  return method;
}

function returnedExpressions(
  declaration:
    | FunctionDeclaration
    | MethodDeclaration
    | ArrowFunction
    | FunctionExpression,
): Expression[] {
  const body = declaration.getBody();
  if (!body) return [];
  if (Node.isBlock(body)) {
    return body
      .getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .flatMap((statement) => {
        const expression = statement.getExpression();
        return expression ? [expression] : [];
      });
  }
  return Node.isExpression(body) ? [body] : [];
}

function resolveFields(
  repo: string,
  sourceFile: SourceFile,
  className: string,
): PropertyField[] {
  const classDeclaration = sourceFile.getClass(className);
  const configuration = classDeclaration?.getMethod(
    "getPropertyPaneConfiguration",
  );
  if (!configuration?.getBody()) return [];
  const fields: PropertyField[] = [];

  const visit = (
    node: MorphNode,
    environment: Map<string, Expression>,
    resolving: Set<string>,
  ): void => {
    if (Node.isCallExpression(node)) {
      const expression = node.getExpression();
      const controlName = Node.isIdentifier(expression)
        ? expression.getText()
        : Node.isPropertyAccessExpression(expression)
          ? expression.getName()
          : "";
      if (controlName.startsWith("PropertyPane")) {
        const propertyArgument = node.getArguments()[0];
        const propertyValue =
          propertyArgument && Node.isExpression(propertyArgument)
            ? literalValue(propertyArgument, environment, new Set())
            : { resolved: false, value: null };
        const name =
          propertyValue.resolved && typeof propertyValue.value === "string"
            ? propertyValue.value
            : "unresolved";
        const unresolved: string[] = [];
        if (name === "unresolved") unresolved.push("name");
        const control = controls[controlName] ?? "unresolved";
        if (control === "unresolved") unresolved.push("control");

        const settingsArgument = node.getArguments()[1];
        const settings =
          settingsArgument && Node.isObjectLiteralExpression(settingsArgument)
            ? settingsArgument
            : undefined;
        const labelProperty = settings?.getProperty("label");
        const labelValue = labelProperty
          ? Node.isPropertyAssignment(labelProperty)
            ? literalValue(
                labelProperty.getInitializer()!,
                environment,
                new Set(),
              )
            : Node.isShorthandPropertyAssignment(labelProperty)
              ? resolveIdentifier(
                  labelProperty.getName(),
                  labelProperty,
                  environment,
                  new Set(),
                )
              : { resolved: false, value: null }
          : { resolved: false, value: null };
        const label =
          labelValue.resolved && typeof labelValue.value === "string"
            ? labelValue.value
            : null;
        if (label === null) unresolved.push("label");

        const optionsProperty = settings?.getProperty("options");
        const optionsValue = optionsProperty
          ? Node.isPropertyAssignment(optionsProperty)
            ? literalValue(
                optionsProperty.getInitializer()!,
                environment,
                new Set(),
              )
            : Node.isShorthandPropertyAssignment(optionsProperty)
              ? resolveIdentifier(
                  optionsProperty.getName(),
                  optionsProperty,
                  environment,
                  new Set(),
                )
              : { resolved: false, value: null }
          : { resolved: true, value: [] };
        const options = Array.isArray(optionsValue.value)
          ? optionsValue.value
          : [];
        if (!optionsValue.resolved) unresolved.push("options");

        fields.push({
          name,
          control,
          label,
          options,
          unresolved,
          evidence: evidenceFor(repo, sourceFile.getFilePath(), node),
        });
        return;
      }

      const functionName = Node.isIdentifier(expression)
        ? expression.getText()
        : Node.isPropertyAccessExpression(expression)
          ? expression.getName()
          : undefined;
      const helper =
        functionName && !resolving.has(functionName)
          ? getLocalFunction(node, functionName)
          : undefined;
      if (helper) {
        const nextEnvironment = new Map(environment);
        helper.getParameters().forEach((parameter, index) => {
          const argument = node.getArguments()[index];
          if (argument && Node.isExpression(argument)) {
            nextEnvironment.set(parameter.getName(), argument);
          }
        });
        const nextResolving = new Set(resolving);
        nextResolving.add(functionName!);
        for (const returned of returnedExpressions(helper)) {
          visit(returned, nextEnvironment, nextResolving);
        }
        return;
      }
    }

    if (Node.isIdentifier(node)) {
      const declaration = node
        .getSourceFile()
        .getVariableDeclaration(node.getText());
      const initializer = declaration?.getInitializer();
      if (
        declaration &&
        initializer &&
        declaration
          .getParentIfKind(SyntaxKind.VariableDeclarationList)
          ?.getDeclarationKind() === VariableDeclarationKind.Const &&
        !resolving.has(node.getText())
      ) {
        const nextResolving = new Set(resolving);
        nextResolving.add(node.getText());
        visit(initializer, environment, nextResolving);
        return;
      }
    }

    node.forEachChild((child) => visit(child, environment, resolving));
  };

  visit(configuration.getBody()!, new Map(), new Set());
  return fields;
}

function propertyMembers(
  typeName: string,
  sourceFiles: SourceFile[],
  visited = new Set<string>(),
): Array<{ name: string; type: string; evidence: Evidence }> {
  if (visited.has(typeName)) return [];
  visited.add(typeName);
  const shortName = typeName.split(".").at(-1) ?? typeName;
  const declarations = sourceFiles.flatMap((sourceFile) => [
    ...sourceFile
      .getInterfaces()
      .filter((item) => item.getName() === shortName),
    ...sourceFile
      .getTypeAliases()
      .filter((item) => item.getName() === shortName),
  ]);
  const members: Array<{ name: string; type: string; evidence: Evidence }> = [];
  for (const declaration of declarations) {
    if (Node.isInterfaceDeclaration(declaration)) {
      for (const base of declaration.getExtends()) {
        members.push(
          ...propertyMembers(
            base.getExpression().getText(),
            sourceFiles,
            visited,
          ),
        );
      }
      for (const member of declaration.getMembers()) {
        if (!Node.isPropertySignature(member)) continue;
        const name = member.getName();
        if (
          !Node.isIdentifier(member.getNameNode()) &&
          !Node.isStringLiteral(member.getNameNode())
        ) {
          continue;
        }
        members.push({
          name,
          type: member.getTypeNode()?.getText() ?? "unresolved",
          evidence: {
            file: member.getSourceFile().getFilePath(),
            startLine: member.getStartLineNumber(),
            endLine: member.getEndLineNumber(),
          },
        });
      }
    } else {
      const aliasType = declaration.getTypeNode();
      if (Node.isTypeLiteral(aliasType)) {
        for (const member of aliasType.getMembers()) {
          if (!Node.isPropertySignature(member)) continue;
          members.push({
            name: member.getName(),
            type: member.getTypeNode()?.getText() ?? "unresolved",
            evidence: {
              file: member.getSourceFile().getFilePath(),
              startLine: member.getStartLineNumber(),
              endLine: member.getEndLineNumber(),
            },
          });
        }
      } else if (Node.isTypeReference(aliasType)) {
        members.push(
          ...propertyMembers(
            aliasType.getTypeName().getText(),
            sourceFiles,
            visited,
          ),
        );
      }
    }
  }
  return members;
}

function manifestDefaults(manifest: Manifest): Map<string, unknown> {
  const defaults = new Map<string, unknown>();
  const entries = manifest.value.preconfiguredEntries;
  if (!Array.isArray(entries)) return defaults;
  for (const entry of entries) {
    if (!isRecord(entry) || !isRecord(entry.properties)) continue;
    for (const [name, value] of Object.entries(entry.properties)) {
      defaults.set(name, value);
    }
  }
  return defaults;
}

function findSourceForManifest(
  manifest: Manifest,
  alias: string,
  sourceFiles: SourceFile[],
): SourceFile | undefined {
  const directory = resolve(manifest.path, "..");
  const adjacent = sourceFiles.filter(
    (sourceFile) => resolve(sourceFile.getFilePath(), "..") === directory,
  );
  const exact = adjacent.find((sourceFile) => {
    const name = sourceFile.getBaseName().replace(/\.(?:tsx?|jsx?)$/i, "");
    return name === alias;
  });
  if (exact) return exact;
  return adjacent.find((sourceFile) =>
    sourceFile
      .getClass(alias)
      ?.getExtends()
      ?.getExpression()
      .getText()
      .endsWith("BaseClientSideWebPart"),
  );
}

function manifestEntryName(manifest: Manifest): string | undefined {
  return readString(manifest.value.alias);
}

export async function analyzeProject(
  options: AnalyzeOptions,
): Promise<AnalysisArtifact> {
  const repo = resolve(options.repo);
  const manifests = (await loadManifests(repo)).filter(
    (manifest) => manifest.value.componentType === "WebPart",
  );
  const selected = options.webpart
    ? manifests.find(
        (manifest) => manifestEntryName(manifest) === options.webpart,
      )
    : manifests.length === 1
      ? manifests[0]
      : undefined;
  if (!selected) {
    const available = manifests
      .map(manifestEntryName)
      .filter(Boolean)
      .join(", ");
    throw new Error(
      options.webpart
        ? `Unknown webpart "${options.webpart}". Available aliases: ${available}.`
        : `This solution has multiple webparts. Pass --webpart <alias>; available aliases: ${available}.`,
    );
  }
  const alias = manifestEntryName(selected);
  if (!alias) throw new Error("Selected webpart manifest has no alias.");

  const sourcePaths = await findFiles(repo, (name) =>
    /\.(?:tsx?|jsx?)$/i.test(name),
  );
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: true },
  });
  const sourceFiles = project.addSourceFilesAtPaths(sourcePaths);
  const sourceFile = findSourceForManifest(selected, alias, sourceFiles);
  if (!sourceFile) {
    throw new Error(
      `Could not find the source file for webpart "${alias}" next to its manifest.`,
    );
  }
  const classDeclaration = sourceFile.getClass(alias);
  const extendsClause = classDeclaration?.getExtends();
  const extendsName = extendsClause
    ?.getExpression()
    .getText()
    .split(".")
    .at(-1);
  if (extendsName !== "BaseClientSideWebPart") {
    throw new Error(
      `Webpart "${alias}" does not extend BaseClientSideWebPart.`,
    );
  }
  const propsType = extendsClause?.getTypeArguments()[0];
  const propsTypeName =
    propsType && Node.isTypeReference(propsType)
      ? propsType.getTypeName().getText()
      : undefined;

  const fieldList = resolveFields(repo, sourceFile, alias);
  const fields = new Map<string, PropertyField>();
  for (const field of fieldList) {
    fields.set(field.name, field);
  }
  const defaults = manifestDefaults(selected);
  const members = propsTypeName
    ? propertyMembers(propsTypeName, sourceFiles)
    : [];
  const propertyNames = new Set([
    ...members.map((member) => member.name),
    ...fieldList.map((field) => field.name),
    ...defaults.keys(),
  ]);

  const properties: PropertyFinding[] = [];
  for (const name of propertyNames) {
    const member = members.find((item) => item.name === name);
    const field = fields.get(name);
    const evidence: Evidence[] = [];
    const unresolved: string[] = field ? [...field.unresolved] : [];
    if (member) {
      evidence.push({
        ...member.evidence,
        file: relative(repo, member.evidence.file).split(sep).join("/"),
      });
      if (member.type === "unresolved") unresolved.push("type");
    } else {
      unresolved.push("type");
    }
    if (field) evidence.push(field.evidence);
    else unresolved.push("control", "label");
    if (defaults.has(name)) {
      evidence.push(jsonPropertyEvidence(repo, selected, name));
    }
    if (!field) unresolved.push("options");
    if (!defaults.has(name)) unresolved.push("default");
    if (evidence.length === 0) {
      throw new Error(`Property "${name}" has no source evidence.`);
    }
    properties.push({
      name,
      type: member?.type ?? "unresolved",
      control: field?.control ?? "unresolved",
      label: field?.label ?? null,
      options: field?.options ?? [],
      default: defaults.get(name) ?? null,
      unresolved: [...new Set(unresolved)],
      evidence: evidence as [Evidence, ...Evidence[]],
    });
  }

  const artifact: AnalysisArtifact = {
    schemaVersion: "1.0.0",
    webpart: alias,
    properties,
    dataAccess: [],
    apiPermissions: [],
    interactivity: [],
    hostCoupling: [],
    uxFiles: [],
    hostFiles: [],
  };
  if (!validateAnalysis(artifact)) {
    throw new Error("Generated analysis artifact does not match its schema.");
  }
  return artifact;
}
