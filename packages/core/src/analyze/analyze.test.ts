import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { analyzeProject } from "./analyze.js";

const corpusRoot = new URL("../../../../corpus/", import.meta.url);
const temporaryRoots: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "spfx-analyze-"));
  temporaryRoots.push(path);
  return path;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("extracts property types, pane fields, and manifest defaults from the corpus", async () => {
  const actual = await analyzeProject({
    repo: new URL("webpart-only-good/", corpusRoot).pathname,
  });
  const expected = JSON.parse(
    await readFile(
      new URL("webpart-only-good/expected/analysis.json", corpusRoot),
      "utf8",
    ),
  ) as unknown;
  expect(actual).toEqual(expected);
  const properties = Object.fromEntries(
    actual.properties.map((property) => [property.name, property]),
  );

  expect(properties).toMatchObject({
    experienceMode: {
      type: "'auto' | PersonalLinksExperienceMode",
      control: "dropdown",
      options: [
        { key: "auto", text: null },
        { key: "compact", text: null },
        { key: "full", text: null },
      ],
      default: "auto",
      unresolved: ["label", "options"],
    },
    linksPerPage: {
      type: "number",
      control: "dropdown",
      options: [
        { key: 3, text: "3" },
        { key: 6, text: "6" },
        { key: 9, text: "9" },
        { key: 12, text: "12" },
      ],
      default: 6,
      unresolved: ["label"],
    },
    demoMode: {
      type: "boolean",
      control: "toggle",
      options: [],
      default: false,
      unresolved: ["label"],
    },
  });
  expect(actual.properties).toHaveLength(3);
  expect(properties.experienceMode?.evidence).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        file: "src/webparts/personalLinks/PersonalLinksWebPart.ts",
        startLine: 25,
      }),
      expect.objectContaining({
        file: "src/webparts/personalLinks/PersonalLinksWebPart.manifest.json",
        startLine: 25,
      }),
    ]),
  );
});

test("resolves same-file field helpers and constants and marks unknown values", async () => {
  const repo = await temporaryDirectory();
  const webpartDirectory = join(repo, "src/webparts/sample");
  await mkdir(webpartDirectory, { recursive: true });
  await writeFile(
    join(webpartDirectory, "SampleWebPart.manifest.json"),
    JSON.stringify({
      alias: "SampleWebPart",
      componentType: "WebPart",
      preconfiguredEntries: [{ properties: { mode: "a" } }],
    }),
  );
  await writeFile(
    join(webpartDirectory, "SampleProps.ts"),
    `export interface SourceProps {
  mode: string;
  title: string;
}`,
  );
  await writeFile(
    join(webpartDirectory, "SampleWebPart.ts"),
    `import type { SourceProps as BaseProps } from "./SampleProps";
type SampleProps = BaseProps & { extra: boolean };

const choices = [{ key: "a", text: "A" }];
const dropdown = (property: string, label: string) =>
  PropertyPaneDropdown(property, { label, options: choices });

class SampleWebPart extends BaseClientSideWebPart<SampleProps> {
  protected getPropertyPaneConfiguration() {
    const fields = [
      dropdown("mode", "Mode"),
      PropertyPaneTextField("title", { label: getLabel() }),
    ];
    return { pages: [{ groups: [{ groupFields: fields }] }] };
  }
}`,
  );

  const actual = await analyzeProject({ repo });
  expect(actual.properties).toMatchObject([
    {
      name: "mode",
      type: "string",
      control: "dropdown",
      label: "Mode",
      options: [{ key: "a", text: "A" }],
      default: "a",
      unresolved: [],
    },
    {
      name: "title",
      type: "string",
      control: "text",
      label: null,
      options: [],
      default: null,
      unresolved: ["label", "default"],
    },
    {
      name: "extra",
      type: "boolean",
      control: "unresolved",
      default: null,
      unresolved: ["control", "label", "options", "default"],
      evidence: [
        {
          file: "src/webparts/sample/SampleWebPart.ts",
          startLine: 2,
          endLine: 2,
        },
      ],
    },
  ]);
});

test("requires explicit selection when multiple webparts are present", async () => {
  await expect(
    analyzeProject({
      repo: new URL("multi-webpart/", corpusRoot).pathname,
    }),
  ).rejects.toThrow("Pass --webpart <alias>");
});

test("reports when there are no webpart manifests, with or without a selection", async () => {
  const repo = await temporaryDirectory();
  await expect(analyzeProject({ repo })).rejects.toThrow(
    "No webpart manifest found",
  );
  await writeFile(
    join(repo, "Extension.manifest.json"),
    JSON.stringify({ alias: "Extension", componentType: "Extension" }),
  );
  await expect(analyzeProject({ repo })).rejects.toThrow(
    "No webpart manifest found",
  );
  await expect(
    analyzeProject({ repo, webpart: "MissingWebPart" }),
  ).rejects.toThrow("No webpart manifest found");
});

test("limits code analysis to src while continuing to read config and manifests", async () => {
  const repo = await temporaryDirectory();
  const webpartDirectory = join(repo, "src/webparts/sample");
  await mkdir(webpartDirectory, { recursive: true });
  await mkdir(join(repo, "src/shared"), { recursive: true });
  await mkdir(join(repo, "scripts"), { recursive: true });
  await mkdir(join(repo, "config"), { recursive: true });
  await writeFile(
    join(webpartDirectory, "SampleWebPart.manifest.json"),
    JSON.stringify({ alias: "SampleWebPart", componentType: "WebPart" }),
  );
  await writeFile(
    join(repo, "scripts/SampleMetadata.manifest.json"),
    JSON.stringify({ alias: "SampleWebPart", componentType: "Extension" }),
  );
  await writeFile(
    join(repo, "config/package-solution.json"),
    JSON.stringify({
      solution: {
        webApiPermissionRequests: [
          { resource: "Microsoft Graph", scope: "Sites.Read.All" },
        ],
      },
    }),
  );
  await writeFile(
    join(webpartDirectory, "SampleWebPart.tsx"),
    `import { App } from "../../shared/App";
class SampleWebPart extends BaseClientSideWebPart<{}> {
  render() {
    fetch("/src-write", { method: "POST" });
    return <App context={this.context} />;
  }
}`,
  );
  await writeFile(
    join(repo, "src/shared/App.tsx"),
    `import "../../scripts/deploy.scss";
export function App({ context }) {
  return <div>{context.pageContext.user.displayName}</div>;
}`,
  );
  await writeFile(
    join(repo, "scripts/deploy.tsx"),
    `class DeployWebPart extends BaseClientSideWebPart<{}> {
  render() {
    fetch("/script-write", { method: "POST" });
    return <button onClick={() => fetch("/script-button", { method: "POST" })}>Deploy</button>;
  }
}`,
  );
  await writeFile(
    join(repo, "scripts/deploy.scss"),
    ".deploy { display: block; }\n",
  );

  const actual = await analyzeProject({ repo });

  expect(actual.dataAccess).toEqual([
    expect.objectContaining({ endpoint: "/src-write", method: "POST" }),
  ]);
  expect(
    actual.interactivity.map(({ description }) => description),
  ).not.toEqual(
    expect.arrayContaining([
      expect.stringContaining("/script-write"),
      expect.stringContaining("/script-button"),
    ]),
  );
  expect(actual.apiPermissions).toEqual([
    expect.objectContaining({
      permission: "Microsoft Graph / Sites.Read.All",
      evidence: [
        expect.objectContaining({ file: "config/package-solution.json" }),
      ],
    }),
  ]);
  expect(actual.hostCoupling.flatMap(({ evidence }) => evidence)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        file: "src/webparts/sample/SampleWebPart.tsx",
      }),
    ]),
  );
  expect(
    actual.hostCoupling
      .flatMap(({ evidence }) => evidence)
      .some(({ file }) => file.startsWith("scripts/")),
  ).toBe(false);
  expect(actual.uxFiles.map(({ path }) => path)).toContain(
    "src/shared/App.tsx",
  );
  expect(actual.uxFiles.some(({ path }) => path.startsWith("scripts/"))).toBe(
    false,
  );
  expect(actual.hostFiles.map(({ path }) => path)).toContain(
    "scripts/SampleMetadata.manifest.json",
  );
});

test("recognizes common PnP property fields by function name", async () => {
  const repo = await temporaryDirectory();
  const webpartDirectory = join(repo, "src/webparts/sample");
  await mkdir(webpartDirectory, { recursive: true });
  await writeFile(
    join(webpartDirectory, "SampleWebPart.manifest.json"),
    JSON.stringify({ alias: "SampleWebPart", componentType: "WebPart" }),
  );
  const names = [
    "PropertyFieldMultiSelect",
    "PropertyFieldListPicker",
    "PropertyFieldPeoplePicker",
    "PropertyFieldDateTimePicker",
    "PropertyFieldCollectionData",
  ];
  await writeFile(
    join(webpartDirectory, "SampleWebPart.ts"),
    `import { ${names.join(", ")} } from "@pnp/spfx-property-controls";
class SampleWebPart extends BaseClientSideWebPart<{}> {
  protected getPropertyPaneConfiguration() {
    return { fields: [
      ${names.map((name, index) => `${name}("field${index}", { label: "Label ${index}" })`).join(",\n      ")},
      PropertyFieldUnknown("unknown", { label: "Unknown" }),
    ] };
  }
}`,
  );
  const actual = await analyzeProject({ repo });
  for (const [index, name] of names.entries()) {
    const field = actual.properties.find(
      (item) => item.name === `field${index}`,
    );
    expect(field).toMatchObject({
      control: name,
      label: `Label ${index}`,
      options: [],
    });
    expect(field?.unresolved).not.toContain("control");
    expect(field?.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: "src/webparts/sample/SampleWebPart.ts",
        }),
      ]),
    );
  }
  expect(
    actual.properties.find((item) => item.name === "unknown"),
  ).toMatchObject({
    control: "unresolved",
    unresolved: expect.arrayContaining(["control"]),
  });
});

test("counts runtime and peer dependencies but not development dependencies", async () => {
  const repo = await temporaryDirectory();
  const webpartDirectory = join(repo, "src/webparts/sample");
  await mkdir(webpartDirectory, { recursive: true });
  await writeFile(
    join(webpartDirectory, "SampleWebPart.manifest.json"),
    JSON.stringify({ alias: "SampleWebPart", componentType: "WebPart" }),
  );
  await writeFile(
    join(webpartDirectory, "SampleWebPart.ts"),
    "class SampleWebPart extends BaseClientSideWebPart<{}> {}",
  );
  await writeFile(
    join(repo, "package.json"),
    JSON.stringify({
      dependencies: {
        react: "18",
        shared: "1",
        "@microsoft/sp-core-library": "1",
      },
      peerDependencies: { peer: "1", shared: "1" },
      devDependencies: { eslint: "1", shared: "1", "@types/react": "18" },
    }),
  );
  const actual = await analyzeProject({ repo });
  expect(actual.metrics.thirdPartyDependencies).toEqual([
    "peer",
    "react",
    "shared",
  ]);
});

test("reports conflicting manifest defaults as unresolved with matching evidence", async () => {
  const repo = await temporaryDirectory();
  const webpartDirectory = join(repo, "src/webparts/sample");
  await mkdir(webpartDirectory, { recursive: true });
  await writeFile(
    join(webpartDirectory, "SampleWebPart.manifest.json"),
    `{
  // Both entries must be represented without choosing a default.
  "alias": "SampleWebPart",
  "componentType": "WebPart",
  "preconfiguredEntries": [
    {
      "properties": {
        "limit": 3,
      },
    },
    {
      "properties": {
        "limit": 6,
      },
    },
  ],
}`,
  );
  await writeFile(
    join(webpartDirectory, "SampleWebPart.ts"),
    `interface SampleProps {
  limit: number;
}

class SampleWebPart extends BaseClientSideWebPart<SampleProps> {}`,
  );

  const [property] = (await analyzeProject({ repo })).properties;
  expect(property).toMatchObject({
    name: "limit",
    type: "number",
    control: "unresolved",
    default: null,
    unresolved: ["control", "label", "default", "options"],
  });
  const manifestEvidence = property?.evidence.filter((item) =>
    item.file.endsWith(".manifest.json"),
  );
  expect(manifestEvidence).toHaveLength(2);
  expect(manifestEvidence?.[0]?.startLine).not.toBe(
    manifestEvidence?.[1]?.startLine,
  );
});
