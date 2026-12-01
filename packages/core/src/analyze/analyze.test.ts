import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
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
    join(webpartDirectory, "SampleWebPart.ts"),
    `interface SampleProps {
  mode: string;
  title: string;
}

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
  ]);
});

test("requires explicit selection when multiple webparts are present", async () => {
  await expect(
    analyzeProject({
      repo: new URL("multi-webpart/", corpusRoot).pathname,
    }),
  ).rejects.toThrow("Pass --webpart <alias>");
});
