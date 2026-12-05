import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Node, Project, type Type } from "ts-morph";

type PropStatus = "present" | "missing" | "unverifiable";

function propertyStatus(type: Type, property: string): PropStatus {
  if (type.isAny() || type.isUnknown() || type.isTypeParameter())
    return "unverifiable";
  if (type.isUnion()) {
    const statuses = type
      .getUnionTypes()
      .map((part) => propertyStatus(part, property));
    if (statuses.includes("missing")) return "missing";
    return statuses.includes("unverifiable") ? "unverifiable" : "present";
  }
  if (type.getProperty(property)) return "present";
  if (
    type.getStringIndexType() ||
    (/^(0|[1-9]\d*)$/.test(property) && type.getNumberIndexType())
  )
    return "unverifiable";
  const declarations = type.getSymbol()?.getDeclarations() ?? [];
  if (
    declarations.some(
      (declaration) =>
        Node.isInterfaceDeclaration(declaration) &&
        declaration.getExtends().some((base) => base.getType().isAny()),
    )
  )
    return "unverifiable";
  return "missing";
}

export function validateAppProps(
  repo: string,
  appPath: string,
  componentName: string,
  properties: string[],
): void {
  const config = resolve(repo, "tsconfig.json");
  const project = existsSync(config)
    ? new Project({
        tsConfigFilePath: config,
        skipAddingFilesFromTsConfig: true,
      })
    : new Project({ skipAddingFilesFromTsConfig: true });
  const source = project.addSourceFileAtPath(appPath);
  const declarations = source.getExportedDeclarations().get(componentName);
  if (!declarations?.length)
    throw new Error(`Shared app must export ${componentName}: ${appPath}`);

  const declaration = declarations[0]!;
  const componentType = declaration.getType();
  let props: Type | undefined;
  const call = componentType.getCallSignatures()[0];
  if (call) {
    const parameter = call.getParameters()[0];
    if (parameter) props = parameter.getTypeAtLocation(declaration);
    else {
      throw new Error(
        `Shared app ${componentName} accepts no props; adapter passes: ${properties.join(", ")}.`,
      );
    }
  }
  const construct = componentType.getConstructSignatures()[0];
  if (!props && construct) {
    const instance = construct.getReturnType();
    props = instance.getProperty("props")?.getTypeAtLocation(declaration);
  }
  if (!props && Node.isClassDeclaration(declaration)) {
    props = componentType.getProperty("props")?.getTypeAtLocation(declaration);
  }
  // React's own declarations may be unavailable in the target checkout.
  if (!props && Node.isVariableDeclaration(declaration)) {
    const annotation = declaration.getTypeNode();
    if (annotation && Node.isTypeReference(annotation))
      props = annotation.getTypeArguments()[0]?.getType();
  }
  if (!props && Node.isClassDeclaration(declaration)) {
    props = declaration.getExtends()?.getTypeArguments()[0]?.getType();
  }
  if (!props) {
    throw new Error(`Cannot determine props for shared app ${componentName}.`);
  }
  const missing = properties.filter(
    (property) => propertyStatus(props!, property) === "missing",
  );
  if (missing.length)
    throw new Error(
      `Shared app ${componentName} props do not declare adapter properties: ${missing.join(", ")}.`,
    );
  const unverifiable = properties.filter(
    (property) => propertyStatus(props!, property) === "unverifiable",
  );
  if (unverifiable.length)
    throw new Error(
      `Cannot verify shared app ${componentName} props for adapter properties: ${unverifiable.join(", ")} (unresolved type or index signature).`,
    );
}
