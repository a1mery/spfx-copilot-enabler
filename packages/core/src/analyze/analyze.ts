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
  type TypeNode,
} from "ts-morph";
import { relative, resolve, sep } from "node:path";
import type {
  AnalysisArtifact,
  Evidence,
  PropertyFinding,
} from "../artifact-types/analysis.js";
import { validateAnalysis } from "../schemas.js";
import { analyzeDataAccess } from "./dataAccess.js";
import { analyzeHostCoupling } from "./hostCoupling.js";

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

interface ManifestDefault {
  value: unknown;
  evidence: Evidence[];
  unresolved: boolean;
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

const propertyFieldControls = new Set([
  "PropertyFieldCodeEditor",
  "PropertyFieldCollectionData",
  "PropertyFieldColorPicker",
  "PropertyFieldDateTimePicker",
  "PropertyFieldDropdownWithCallout",
  "PropertyFieldFilePicker",
  "PropertyFieldFolderPicker",
  "PropertyFieldGroupPicker",
  "PropertyFieldIconPicker",
  "PropertyFieldListPicker",
  "PropertyFieldMaskedInput",
  "PropertyFieldMessage",
  "PropertyFieldMultiSelect",
  "PropertyFieldNumber",
  "PropertyFieldPeoplePicker",
  "PropertyFieldSitePicker",
  "PropertyFieldSliderWithCallout",
  "PropertyFieldSpinButton",
  "PropertyFieldTermPicker",
  "PropertyFieldTextWithCallout",
  "PropertyFieldToggleWithCallout",
  "PropertyFieldWebPartInformation",
]);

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
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let index = 0; index < output.length; index += 1) {
    const character = output[index]!;
    if (inString) {
      cleaned += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
      cleaned += character;
    } else if (character === ",") {
      let nextIndex = index + 1;
      while (/\s/.test(output[nextIndex] ?? "")) nextIndex += 1;
      if (output[nextIndex] === "}" || output[nextIndex] === "]") {
        cleaned += " ";
      } else {
        cleaned += character;
      }
    } else {
      cleaned += character;
    }
  }
  return JSON.parse(cleaned);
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
      let value: unknown;
      try {
        value = parseJsonWithComments(text);
      } catch {
        value = null;
      }
      if (!isRecord(value)) {
        throw new Error(
          `Invalid component manifest: ${relative(repo, path).split(sep).join("/")}.`,
        );
      }
      return { path, value, text };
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
  occurrence: number,
): Evidence {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = manifest.text.indexOf('"preconfiguredEntries"');
  const text = start < 0 ? manifest.text : manifest.text.slice(start);
  const match = [...text.matchAll(new RegExp(`^\\s*"${escaped}"\\s*:`, "gm"))][
    occurrence
  ];
  const line = match
    ? manifest.text
        .slice(0, start < 0 ? match.index! : start + match.index!)
        .split(/\r?\n/).length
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
      if (
        controlName.startsWith("PropertyPane") ||
        controlName.startsWith("PropertyField")
      ) {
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
        const control =
          controls[controlName] ??
          (propertyFieldControls.has(controlName) ? controlName : "unresolved");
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
  typeNode: TypeNode,
): Array<{ name: string; type: string; evidence: Evidence[] }> {
  return typeNode
    .getType()
    .getProperties()
    .flatMap((property) => {
      const declarations = property
        .getDeclarations()
        .filter(Node.isPropertySignature);
      if (declarations.length === 0) return [];
      const types = [
        ...new Set(
          declarations.map(
            (declaration) =>
              declaration.getTypeNode()?.getText() ?? "unresolved",
          ),
        ),
      ];
      return [
        {
          name: declarations[0]!.getName(),
          type: types.length === 1 ? types[0]! : "unresolved",
          evidence: declarations.map((declaration) => ({
            file: declaration.getSourceFile().getFilePath(),
            startLine: declaration.getStartLineNumber(),
            endLine: declaration.getEndLineNumber(),
          })),
        },
      ];
    });
}

function manifestDefaults(
  repo: string,
  manifest: Manifest,
): Map<string, ManifestDefault> {
  const defaults = new Map<string, ManifestDefault>();
  const occurrences = new Map<string, number>();
  const entries = manifest.value.preconfiguredEntries;
  if (!Array.isArray(entries)) return defaults;
  for (const entry of entries) {
    if (!isRecord(entry) || !isRecord(entry.properties)) continue;
    for (const [name, value] of Object.entries(entry.properties)) {
      const occurrence = occurrences.get(name) ?? 0;
      occurrences.set(name, occurrence + 1);
      const evidence = jsonPropertyEvidence(repo, manifest, name, occurrence);
      const existing = defaults.get(name);
      if (!existing) {
        defaults.set(name, { value, evidence: [evidence], unresolved: false });
      } else {
        existing.evidence.push(evidence);
        if (JSON.stringify(existing.value) !== JSON.stringify(value)) {
          existing.value = null;
          existing.unresolved = true;
        }
      }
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
  if (manifests.length === 0) {
    throw new Error("No webpart manifest found.");
  }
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

  const sourcePaths = await findFiles(resolve(repo, "src"), (name) =>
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
  const fieldList = resolveFields(repo, sourceFile, alias);
  const fields = new Map<string, PropertyField>();
  for (const field of fieldList) {
    fields.set(field.name, field);
  }
  const defaults = manifestDefaults(repo, selected);
  const members = propsType ? propertyMembers(propsType) : [];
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
      evidence.push(
        ...member.evidence.map((item) => ({
          ...item,
          file: relative(repo, item.file).split(sep).join("/"),
        })),
      );
      if (member.type === "unresolved") unresolved.push("type");
    } else {
      unresolved.push("type");
    }
    if (field) evidence.push(field.evidence);
    else unresolved.push("control", "label");
    const defaultValue = defaults.get(name);
    if (defaultValue) {
      evidence.push(...defaultValue.evidence);
      if (defaultValue.unresolved) unresolved.push("default");
    }
    if (!field) unresolved.push("options");
    if (!defaultValue) unresolved.push("default");
    if (evidence.length === 0) {
      throw new Error(`Property "${name}" has no source evidence.`);
    }
    properties.push({
      name,
      type: member?.type ?? "unresolved",
      control: field?.control ?? "unresolved",
      label: field?.label ?? null,
      options: field?.options ?? [],
      default: defaultValue?.value ?? null,
      unresolved: [...new Set(unresolved)],
      evidence: evidence as [Evidence, ...Evidence[]],
    });
  }

  const dataAccess = await analyzeDataAccess(project, repo);
  const hostAnalysis = await analyzeHostCoupling(project, repo, alias);
  const artifact: AnalysisArtifact = {
    schemaVersion: "1.0.0",
    webpart: alias,
    properties,
    ...dataAccess,
    ...hostAnalysis,
  };
  if (!validateAnalysis(artifact)) {
    throw new Error("Generated analysis artifact does not match its schema.");
  }
  return artifact;
}
