import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { generateCopilotComponent } from "./generate.js";
import { runGenerateCommand } from "./cli.js";
import { propertiesSource } from "./templates/properties.js";

const fixture = fileURLToPath(
  new URL("../../../../corpus/webpart-only-good/", import.meta.url),
);
const reference = fileURLToPath(
  new URL(
    "../../../../corpus/already-dual/src/copilotComponents/personalLinks/",
    import.meta.url,
  ),
);
const roots: string[] = [];

async function setup(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "copilot-generate-"));
  roots.push(root);
  await cp(fixture, root, { recursive: true });
  return root;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("generates the approved personal-links component from the CLI", async () => {
  const root = await setup();
  await runGenerateCommand(["--repo", root, "--out", join(root, "expected")]);
  const directory = join(root, "src/copilotComponents/personalLinks");
  const manifest = JSON.parse(
    await readFile(
      join(directory, "PersonalLinksCopilotComponent.manifest.json"),
      "utf8",
    ),
  );
  const webpart = (
    await readFile(
      join(
        root,
        "src/webparts/personalLinks/PersonalLinksWebPart.manifest.json",
      ),
      "utf8",
    )
  ).match(/"id":\s*"([^"]+)"/)![1];
  const example = JSON.parse(
    await readFile(
      join(reference, "PersonalLinksCopilotComponent.manifest.json"),
      "utf8",
    ),
  );
  expect(manifest.id).not.toBe(webpart);
  expect(manifest.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(manifest.componentType).toBe(example.componentType);
  expect(manifest.copilotType).toBe(example.copilotType);
  expect(manifest.tools[0].propertiesSchema.id).toBe(
    example.tools[0].propertiesSchema.id,
  );
  const firstId = manifest.id;
  manifest.id = "<new-guid>";
  const files = await Promise.all([
    Promise.resolve(JSON.stringify(manifest, null, 2)),
    readFile(
      join(directory, "PersonalLinksCopilotComponentProperties.ts"),
      "utf8",
    ),
    readFile(join(directory, "PersonalLinksCopilotComponent.tsx"), "utf8"),
    readFile(join(directory, "loc/en-us.js"), "utf8"),
    readFile(join(directory, "loc/mystrings.d.ts"), "utf8"),
  ]);
  expect(files).toMatchSnapshot();
  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("overwrite");
  await rm(directory, { recursive: true });
  await generateCopilotComponent(root, join(root, "expected"));
  const second = JSON.parse(
    await readFile(
      join(directory, "PersonalLinksCopilotComponent.manifest.json"),
      "utf8",
    ),
  );
  expect(second.id).not.toBe(firstId);
});

test("generates independent tool schemas and applies the four mapping categories", async () => {
  const root = await setup();
  const planPath = join(root, "expected/plan.json");
  const plan = JSON.parse(await readFile(planPath, "utf8"));
  plan.tools = [
    {
      name: "first",
      description: "First",
      inputSchema: {
        type: "object",
        properties: { title: { type: "string", description: "Title" } },
        required: ["title"],
      },
      displayModes: ["inline"],
    },
    {
      name: "second",
      description: "Second",
      inputSchema: {
        type: "object",
        properties: { count: { type: "integer", minimum: 1 } },
      },
      displayModes: ["fullscreen"],
    },
  ];
  const evidence = [{ file: "a.ts", startLine: 1, endLine: 1 }];
  plan.propertyMapping = [
    {
      property: "title",
      category: "toolInput",
      mapping: "Tool input",
      evidence,
    },
    {
      property: "experienceMode",
      category: "hostDerived",
      mapping: "hostContext.displayMode",
      evidence,
    },
    {
      property: "linksPerPage",
      category: "sharedDefault",
      mapping: "Default",
      evidence,
    },
    {
      property: "demoMode",
      category: "webpartOnly",
      mapping: "Webpart only",
      evidence,
    },
  ];
  await writeFile(planPath, JSON.stringify(plan));
  await generateCopilotComponent(root, join(root, "expected"));
  const directory = join(root, "src/copilotComponents/personalLinks");
  const adapter = await readFile(
    join(directory, "PersonalLinksCopilotComponent.tsx"),
    "utf8",
  );
  const properties = await readFile(
    join(directory, "PersonalLinksCopilotComponentProperties.ts"),
    "utf8",
  );
  const manifest = JSON.parse(
    await readFile(
      join(directory, "PersonalLinksCopilotComponent.manifest.json"),
      "utf8",
    ),
  );
  expect(adapter).toContain('"title": this.properties["title"]');
  expect(adapter).toContain('"experienceMode": mode');
  expect(adapter).not.toContain('"linksPerPage":');
  expect(adapter).not.toContain('"demoMode":');
  expect(properties).toContain('z.string().describe("Title")');
  expect(properties).toContain("z.number().int().min(1).optional()");
  expect(manifest.capabilities.availableDisplayModes).toEqual([
    "inline",
    "fullscreen",
  ]);
  expect(manifest.tools[1].propertiesSchema.id).toContain(":toolSchema1;");
});

test("rejects unapproved, unsupported and unsafe inputs before writing", async () => {
  const root = await setup();
  const planPath = join(root, "expected/plan.json");
  const plan = JSON.parse(await readFile(planPath, "utf8"));
  plan.approved = false;
  await writeFile(planPath, JSON.stringify(plan));
  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("Approve");
  plan.approved = true;
  plan.tools[0].inputSchema = { type: "object", oneOf: [] };
  await writeFile(planPath, JSON.stringify(plan));
  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("Unsupported");
  await expect(
    readFile(
      resolve(
        root,
        "src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.tsx",
      ),
    ),
  ).rejects.toThrow();
  expect(() =>
    propertiesSource("Sample", [
      {
        name: "x",
        description: "x",
        displayModes: ["inline"],
        inputSchema: JSON.parse(
          '{"type":"object","properties":{"__proto__":{"type":"string"}}}',
        ),
      },
    ]),
  ).toThrow("Unsafe");
});

test("refuses to write through a symlink", async () => {
  const root = await setup();
  const target = await mkdtemp(join(tmpdir(), "copilot-outside-"));
  roots.push(target);
  await mkdir(join(root, "src/copilotComponents"), { recursive: true });
  await symlink(target, join(root, "src/copilotComponents/personalLinks"));
  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("symbolic link");
});

test("rejects conflicting tool input types before writing", async () => {
  const root = await setup();
  const path = join(root, "expected/plan.json");
  const plan = JSON.parse(await readFile(path, "utf8"));
  plan.tools = [
    {
      name: "a",
      description: "a",
      inputSchema: {
        type: "object",
        properties: { value: { type: "string" } },
      },
      displayModes: ["inline"],
    },
    {
      name: "b",
      description: "b",
      inputSchema: {
        type: "object",
        properties: { value: { type: "number" } },
      },
      displayModes: ["inline"],
    },
  ];
  await writeFile(path, JSON.stringify(plan));
  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("Conflicting tool schemas");
});
