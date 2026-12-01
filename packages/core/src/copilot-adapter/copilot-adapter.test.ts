import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { PlanArtifact } from "../artifact-types/plan.js";
import { generateCopilotAdapter } from "./copilot-adapter.js";

const temporaryDirectories: string[] = [];

async function fixture(toolName = "getItems"): Promise<{
  repo: string;
  output: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "copilot-adapter-"));
  temporaryDirectories.push(root);
  const repo = join(root, "project");
  const output = join(root, "artifacts");
  await mkdir(join(repo, "src/webparts/sample"), { recursive: true });
  await mkdir(join(repo, "src/copilotComponents/sample"), { recursive: true });
  await mkdir(output, { recursive: true });
  await writeFile(
    join(repo, "src/webparts/sample/SampleWebPart.manifest.json"),
    `{
  // Keep unrelated manifest content intact.
  "alias": "SampleWebPart",
  "componentType": "WebPart",
  "supportedHosts": ["SharePointWebPart", "TeamsTab", "TeamsPersonalApp"],
  "preconfiguredEntries": [{ "title": { "default": "Sample Links" } }]
}
`,
  );
  await writeFile(
    join(
      repo,
      "src/copilotComponents/sample/SampleCopilotComponent.manifest.json",
    ),
    JSON.stringify({
      id: "219195b9-6a4f-4231-82b4-c008d33fcdd2",
      alias: "SampleCopilotComponent",
      componentType: "CopilotComponent",
      tools: [
        {
          name: toolName,
          description: { default: "Retrieve the sample items." },
        },
      ],
    }),
  );
  await writeFile(
    join(output, "plan.json"),
    JSON.stringify({
      schemaVersion: "1.0.0",
      webpart: "sample",
      verdict: "Add Copilot UX",
      tools: [
        {
          name: "getItems",
          description: "Retrieve sample items.",
          inputSchema: { type: "object", properties: {} },
          displayModes: ["inline"],
        },
      ],
      propertyMapping: [],
      displayModeMapping: {
        Compact: "Inline Copilot and default webpart",
        Full: "Full screen Copilot and full-width webpart",
      },
      agentInstructions: ["Use the sample tool to retrieve the items."],
      teamsHostsToRemove: ["TeamsTab"],
      filesToMoveToShared: [],
      approved: true,
      approvedBy: "test",
      approvedAt: "2026-12-01T00:00:00Z",
    } satisfies PlanArtifact),
  );
  return { repo, output };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test("generates reference-format agent files and removes only approved hosts", async () => {
  const { repo, output } = await fixture();
  await generateCopilotAdapter(repo, output);

  const agent = JSON.parse(
    await readFile(join(repo, "copilot/declarativeAgent.json"), "utf8"),
  ) as { instructions: string };
  const plugin = JSON.parse(
    await readFile(join(repo, "copilot/ai-plugin.json"), "utf8"),
  ) as { description_for_model: string };
  const teamsManifest = JSON.parse(
    await readFile(join(repo, "copilot/manifest.json"), "utf8"),
  ) as { copilotAgents: { declarativeAgents: { file: string }[] } };
  const config = JSON.parse(
    await readFile(join(repo, "config/copilot-agent.json"), "utf8"),
  ) as { agents: { components: string[] }[] };
  const instructions = await readFile(
    join(repo, "copilot/instruction.txt"),
    "utf8",
  );
  const colorIcon = await readFile(join(repo, "copilot/color.png"));
  const outlineIcon = await readFile(join(repo, "copilot/outline.png"));
  const webpart = await readFile(
    join(repo, "src/webparts/sample/SampleWebPart.manifest.json"),
    "utf8",
  );
  const parsedWebpart = JSON.parse(webpart.replace(/\/\/.*$/gm, "")) as {
    supportedHosts: string[];
  };

  expect(agent.instructions).toBe("$[file('instruction.txt')]");
  expect(instructions).toContain("Use the sample tool to retrieve the items.");
  expect(instructions).toContain("getItems");
  expect(plugin.description_for_model).toContain("getItems");
  expect(colorIcon.subarray(0, 8)).toEqual(
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  );
  expect(colorIcon.readUInt32BE(16)).toBe(192);
  expect(colorIcon.readUInt32BE(20)).toBe(192);
  expect(outlineIcon.readUInt32BE(20)).toBe(32);
  expect(teamsManifest.copilotAgents.declarativeAgents[0]?.file).toBe(
    "declarativeAgent.json",
  );
  expect(config.agents[0]?.components).toEqual([
    "219195b9-6a4f-4231-82b4-c008d33fcdd2",
  ]);
  expect(parsedWebpart.supportedHosts).toEqual([
    "SharePointWebPart",
    "TeamsPersonalApp",
  ]);
  expect(webpart).toContain("// Keep unrelated manifest content intact.");
});

test("rejects tool names absent from the component manifest", async () => {
  const { repo, output } = await fixture("differentTool");
  await expect(generateCopilotAdapter(repo, output)).rejects.toThrow(
    "Plan tool names must exactly match the Copilot component manifest.",
  );
  await expect(
    readFile(join(repo, "copilot/declarativeAgent.json")),
  ).rejects.toThrow();
});

test("requires explicit plan approval before generating files", async () => {
  const { repo, output } = await fixture();
  const planPath = join(output, "plan.json");
  const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
  plan.approved = false;
  await writeFile(planPath, JSON.stringify(plan));

  await expect(generateCopilotAdapter(repo, output)).rejects.toThrow(
    "Approve plan.json before generating the Copilot agent.",
  );
});

test("leaves Teams hosts unchanged when the plan confirms no removals", async () => {
  const { repo, output } = await fixture();
  const planPath = join(output, "plan.json");
  const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
  plan.teamsHostsToRemove = [];
  await writeFile(planPath, JSON.stringify(plan));

  const manifestPath = join(
    repo,
    "src/webparts/sample/SampleWebPart.manifest.json",
  );
  const before = await readFile(manifestPath, "utf8");
  await generateCopilotAdapter(repo, output);

  await expect(readFile(manifestPath, "utf8")).resolves.toBe(before);
});

test("preserves other configured agents and is safe to rerun", async () => {
  const { repo, output } = await fixture();
  const configPath = join(repo, "config/copilot-agent.json");
  await mkdir(join(repo, "config"), { recursive: true });
  const unrelatedAgent = {
    name: { default: "Other agent" },
    description: { default: "Leave this configuration alone." },
    components: ["219195b9-6a4f-4231-82b4-c008d33fcdd3"],
  };
  await writeFile(
    configPath,
    JSON.stringify({
      $schema:
        "../node_modules/@microsoft/spfx-heft-plugins/lib-commonjs/plugins/copilotAgentPlugin/copilot-agent.schema.json",
      agents: [unrelatedAgent],
    }),
  );

  await generateCopilotAdapter(repo, output);
  await generateCopilotAdapter(repo, output);

  const config = JSON.parse(await readFile(configPath, "utf8")) as {
    agents: { name: { default: string }; components: string[] }[];
  };
  expect(config.agents).toHaveLength(2);
  expect(config.agents[0]).toMatchObject(unrelatedAgent);
  expect(config.agents[1]?.components).toEqual([
    "219195b9-6a4f-4231-82b4-c008d33fcdd2",
  ]);
});
