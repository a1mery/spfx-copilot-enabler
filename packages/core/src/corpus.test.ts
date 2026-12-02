import { access, readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { validatePlan } from "./schemas.js";

const corpusRoot = fileURLToPath(new URL("../../../corpus/", import.meta.url));

async function fixtureFiles(directory: string): Promise<string[]> {
  const generatedDirectories = new Set([
    "dist",
    "jest-output",
    "lib",
    "lib-commonjs",
    "node_modules",
    "release",
    "sharepoint",
    "temp",
  ]);
  const entries = (await readdir(directory, { withFileTypes: true })).filter(
    (entry) => !entry.isDirectory() || !generatedDirectories.has(entry.name),
  );
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = `${directory}/${entry.name}`;
      return entry.isDirectory() ? fixtureFiles(path) : [path];
    }),
  );
  return nested.flat();
}

async function fixtureText(name: string): Promise<string> {
  const files = await fixtureFiles(`${corpusRoot}/${name}`);
  return Promise.all(files.map((file) => readFile(file, "utf8"))).then(
    (texts) => texts.join("\n"),
  );
}

const cases = [
  "already-dual",
  "webpart-only-good",
  "approvals-list",
  "cta-button",
  "teams-hosted",
  "multi-webpart",
  "too-old",
  "deep-context",
  "fluent-v8",
  "dom-jquery",
  "realistic-my-approvals",
];

test("each corpus case has SPFx metadata, source, and expected detect output", async () => {
  const directories = (await readdir(corpusRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  expect(directories).toEqual([...cases].sort());

  for (const name of cases) {
    const root = `${corpusRoot}/${name}`;
    const project = JSON.parse(
      await readFile(`${root}/package.json`, "utf8"),
    ) as { dependencies: Record<string, string> };
    const metadata = JSON.parse(
      await readFile(`${root}/.yo-rc.json`, "utf8"),
    ) as { "@microsoft/generator-sharepoint": { version: string } };
    const solution = JSON.parse(
      await readFile(`${root}/config/package-solution.json`, "utf8"),
    ) as {
      solution: {
        name: string;
        id: string;
        version: string;
        includeClientSideAssets: boolean;
      };
    };
    const files = await fixtureFiles(root);

    expect(project.dependencies["@microsoft/sp-core-library"]).toBeDefined();
    expect(metadata["@microsoft/generator-sharepoint"].version).toBeDefined();
    expect(solution.solution).toMatchObject({
      name: expect.any(String),
      id: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      ),
      version: expect.any(String),
      includeClientSideAssets: true,
    });
    const manifests = files.filter((file) => file.endsWith(".manifest.json"));
    expect(manifests.length).toBeGreaterThan(0);
    for (const manifest of manifests) {
      expect(await readFile(manifest, "utf8")).toMatch(
        /"componentType"\s*:\s*"(?:WebPart|CopilotComponent)"/,
      );
    }
    if (!["already-dual", "too-old"].includes(name)) {
      expect(files).toContain(`${root}/expected/detect.json`);
    }
  }
});

test("already-dual identifies a Copilot component targeting the personal-links webpart", async () => {
  const text = await fixtureText("already-dual");
  const manifest = JSON.parse(
    await readFile(
      `${corpusRoot}/already-dual/src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.manifest.json`,
      "utf8",
    ),
  ) as { capabilities: { availableDisplayModes: string[] } };
  expect(text).toContain('"componentType": "CopilotComponent"');
  expect(text).toContain("PersonalLinksWebPart");
  expect(manifest.capabilities.availableDisplayModes).toEqual([
    "inline",
    "fullscreen",
  ]);
  for (const path of [
    "copilot/declarativeAgent.json",
    "copilot/ai-plugin.json",
    "copilot/instruction.txt",
    "copilot/manifest.json",
    "config/copilot-agent.json",
    "UPSTREAM-LICENSE.txt",
  ]) {
    await expect(
      access(`${corpusRoot}/already-dual/${path}`),
    ).resolves.toBeUndefined();
  }
  await expect(
    access(`${corpusRoot}/webpart-only-good/UPSTREAM-LICENSE.txt`),
  ).resolves.toBeUndefined();
});

test("webpart-only-good removes Copilot sources and declares a build", async () => {
  const root = `${corpusRoot}/webpart-only-good`;
  const files = await fixtureFiles(root);
  const project = JSON.parse(
    await readFile(`${root}/package.json`, "utf8"),
  ) as { scripts: { build: string }; dependencies: Record<string, string> };
  const baselinePlan: unknown = JSON.parse(
    await readFile(`${root}/expected/plan.json`, "utf8"),
  );
  const webpart = await readFile(
    `${root}/src/webparts/personalLinks/PersonalLinksWebPart.ts`,
    "utf8",
  );
  const graphService = await readFile(
    `${root}/src/shared/services/GraphPersonalLinksService.ts`,
    "utf8",
  );
  const config = await readFile(`${root}/config/config.json`, "utf8");
  expect(files.some((file) => file.includes("/copilot/"))).toBe(false);
  expect(files.some((file) => file.includes("copilotComponents"))).toBe(false);
  expect(project.scripts.build).toContain("heft");
  expect(validatePlan(baselinePlan)).toBe(true);
  expect(project.dependencies["@microsoft/sp-webpart-base"]).toBe("1.24.2");
  expect(webpart).toContain("PropertyPaneDropdown('experienceMode'");
  expect(webpart).toContain("PropertyPaneDropdown('linksPerPage'");
  expect(webpart).toContain("PropertyPaneToggle('demoMode'");
  expect(graphService).toContain(".api(APP_ROOT_PATH)");
  expect(graphService).toContain(".api(FILE_ITEM_PATH)");
  expect(config).not.toContain("copilot");
});

test("approvals fixture has user-scoped Graph reads and approve/reject writes", async () => {
  const text = await fixtureText("approvals-list");
  expect(text).toContain("graph.microsoft.com");
  expect(text).toContain("/me/");
  expect(text).toContain('method: "POST"');
  expect(text).toContain("approve");
  expect(text).toContain("reject");
});

test("CTA fixture is presentation-only", async () => {
  const text = await fixtureText("cta-button");
  expect(text).not.toContain("graph.microsoft.com");
  expect(text).not.toContain("fetch(");
  expect(text).toContain("Open project");
});

test("Teams, selection, and minimum-version boundaries are represented", async () => {
  const teams = await fixtureText("teams-hosted");
  const multi = await fixtureFiles(`${corpusRoot}/multi-webpart`);
  const old = JSON.parse(
    await readFile(`${corpusRoot}/too-old/.yo-rc.json`, "utf8"),
  ) as { "@microsoft/generator-sharepoint": { version: string } };
  expect(teams).toContain('"TeamsTab"');
  expect(teams).toContain('"TeamsPersonalApp"');
  expect(multi.filter((file) => file.endsWith(".manifest.json")).length).toBe(
    3,
  );
  expect(old["@microsoft/generator-sharepoint"].version).toBe("1.21.0");
});

test("host coupling, Fluent v8, and jQuery signals are represented", async () => {
  const deep = await fixtureText("deep-context");
  const fluent = await fixtureText("fluent-v8");
  const jquery = await fixtureText("dom-jquery");
  expect(deep).toContain("displayMode");
  expect(deep).toContain("this.context");
  expect(deep).toContain("<LevelOne context={this.context}");
  expect(deep).toContain("<LevelTwo context={context}");
  expect(deep).toContain("<LevelThree context={context}");
  expect(deep).toContain("<LevelFour context={context}");
  expect(fluent).toContain("DetailsList");
  expect(fluent).toContain("Panel");
  expect(fluent).toContain("@fluentui/react");
  expect(jquery).toContain('from "jquery"');
  expect(jquery).toContain("$(element)");
});
