import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Node, Project, type Type } from "ts-morph";

function acceptsProperty(type: Type, property: string): boolean {
  if (type.isAny() || type.isUnknown() || type.isTypeParameter()) return true;
  if (type.isUnion())
    return type.getUnionTypes().some((part) => acceptsProperty(part, property));
  return Boolean(type.getProperty(property) || type.getStringIndexType());
}

export function validateAppProps(
  repo: string,
  appPath: string,
  componentName: string,
  properties: string[],
): void {
  const config = resolve(repo, "tsconfig.json");
  const project = existsSync(config)
    ? new Project({ tsConfigFilePath: config, skipAddingFilesFromTsConfig: true })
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
    if (componentType.isAny() || componentType.isUnknown()) return;
    throw new Error(`Cannot determine props for shared app ${componentName}.`);
  }
  const missing = properties.filter((property) => !acceptsProperty(props, property));
  if (missing.length)
    throw new Error(
      `Shared app ${componentName} props do not declare adapter properties: ${missing.join(", ")}.`,
    );
}
