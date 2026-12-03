import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { PlanArtifact } from "../artifact-types/plan.js";
import { planApprovalHash } from "../plan/plan.js";
import { generateDeclarativeAgent } from "./declarative-agent.js";

const temporaryDirectories: string[] = [];

async function fixture(toolName = "getItems"): Promise<{
  repo: string;
  output: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "declarative-agent-"));
  temporaryDirectories.push(root);
  const repo = join(root, "project");
  const output = join(root, "artifacts");
  await mkdir(join(repo, "src/webparts/sample"), { recursive: true });
  await mkdir(join(repo, "src/copilotComponents/sample"), { recursive: true });
  await mkdir(join(repo, "config"), { recursive: true });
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
    join(repo, "config/package-solution.json"),
    JSON.stringify({
      solution: {
        developer: {
          name: "Sample Developer",
          websiteUrl: "https://sample.invalid",
          privacyUrl: "https://sample.invalid/privacy",
          termsOfUseUrl: "https://sample.invalid/terms",
        },
      },
    }),
  );
  const plan: PlanArtifact = {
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
    agent: {
      displayName: "Sample Agent",
      shortDescription: "A sample agent to help with sample items.",
      fullDescription: "Help the user retrieve and review sample items.",
      conversationStarters: [
        { title: "Get started", text: "Help me with sample items." },
      ],
      contactEmail: "maintainer@sample.test",
      publisher: {
        name: "Sample Developer",
        websiteUrl: "https://sample.invalid",
        privacyUrl: "https://sample.invalid/privacy",
        termsOfUseUrl: "https://sample.invalid/terms",
      },
    },
    agentInstructions: ["Use the sample tool to retrieve the items."],
    teamsHostsToRemove: ["TeamsTab"],
    filesToMoveToShared: [],
    approved: true,
    approvedBy: "test",
    approvedAt: "2026-12-01T00:00:00Z",
  };
  plan.approvalHash = planApprovalHash(plan);
  await writeFile(join(output, "plan.json"), JSON.stringify(plan));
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
  const packageSolutionPath = join(repo, "config/package-solution.json");
  const packageSolutionBefore = await readFile(packageSolutionPath, "utf8");
  await generateDeclarativeAgent(repo, output);

  const agent = JSON.parse(
    await readFile(join(repo, "copilot/declarativeAgent.json"), "utf8"),
  ) as {
    instructions: string;
    name: string;
    description: string;
    conversation_starters: { title: string; text: string }[];
    actions: { id: string; file: string }[];
  };
  const plugin = JSON.parse(
    await readFile(join(repo, "copilot/ai-plugin.json"), "utf8"),
  ) as {
    namespace: string;
    name_for_human: string;
    description_for_human: string;
    description_for_model: string;
    contact_email: string;
  };
  const teamsManifest = JSON.parse(
    await readFile(join(repo, "copilot/manifest.json"), "utf8"),
  ) as {
    developer: Record<string, string>;
    description: { short: string; full: string };
    copilotAgents: { declarativeAgents: { file: string; id: string }[] };
  };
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
  expect(agent.name).toBe("Sample Agent");
  expect(agent.description).toBe(
    "Help the user retrieve and review sample items.",
  );
  expect(agent.conversation_starters).toEqual([
    { title: "Get started", text: "Help me with sample items." },
  ]);
  expect(agent.actions[0]?.id).toBe("sampleAction");
  expect(plugin.namespace).toBe("sample");
  expect(plugin.name_for_human).toBe("Sample Agent");
  expect(plugin.description_for_human).toBe(
    "A sample agent to help with sample items.",
  );
  expect(plugin.contact_email).toBe("maintainer@sample.test");
  expect(instructions).toContain("Use the sample tool to retrieve the items.");
  expect(plugin.description_for_model).toContain("getItems");
  expect(plugin.description_for_model).toContain("Retrieve the sample items.");
  expect(teamsManifest.developer).toEqual({
    name: "Sample Developer",
    websiteUrl: "https://sample.invalid",
    privacyUrl: "https://sample.invalid/privacy",
    termsOfUseUrl: "https://sample.invalid/terms",
  });
  expect(await readFile(packageSolutionPath, "utf8")).toBe(
    packageSolutionBefore,
  );
  expect(teamsManifest.description).toEqual({
    short: "A sample agent to help with sample items.",
    full: "Help the user retrieve and review sample items.",
  });
  expect(colorIcon.subarray(0, 8)).toEqual(
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  );
  expect(colorIcon.readUInt32BE(16)).toBe(192);
  expect(colorIcon.readUInt32BE(20)).toBe(192);
  expect(outlineIcon.readUInt32BE(20)).toBe(32);
  expect(teamsManifest.copilotAgents.declarativeAgents[0]?.file).toBe(
    "declarativeAgent.json",
  );
  expect(teamsManifest.copilotAgents.declarativeAgents[0]?.id).toBe(
    "sampleAgent",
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

test("truncates the plan publisher name to its Teams schema limit", async () => {
  const { repo, output } = await fixture();
  const planPath = join(output, "plan.json");
  const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
  plan.agent.publisher!.name =
    "A developer name longer than thirty-two characters";
  plan.approvalHash = planApprovalHash(plan);
  await writeFile(planPath, JSON.stringify(plan));

  await generateDeclarativeAgent(repo, output);

  const teamsManifest = JSON.parse(
    await readFile(join(repo, "copilot/manifest.json"), "utf8"),
  ) as { developer: { name: string } };
  expect(Array.from(teamsManifest.developer.name)).toHaveLength(32);
  expect(teamsManifest.developer.name).toBe("A developer name longer than thi");
  expect(
    JSON.parse(
      await readFile(join(repo, "config/package-solution.json"), "utf8"),
    ),
  ).toMatchObject({
    solution: { developer: { name: "Sample Developer" } },
  });
});

test("rejects tool names absent from the component manifest", async () => {
  const { repo, output } = await fixture("differentTool");
  await expect(generateDeclarativeAgent(repo, output)).rejects.toThrow(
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

  await expect(generateDeclarativeAgent(repo, output)).rejects.toThrow(
    "Approve plan.json before generating the Copilot agent.",
  );
});

test("uses publisher metadata from the plan rather than package-solution", async () => {
  const { repo, output } = await fixture();
  const packageSolution = JSON.stringify({
    solution: {
      developer: {
        name: "Other Developer",
        websiteUrl: "https://other.example",
        privacyUrl: "https://other.example/privacy",
        termsOfUseUrl: "https://other.example/terms",
        contactEmail: "other@example.com",
      },
    },
  });
  const packagePath = join(repo, "config/package-solution.json");
  await writeFile(packagePath, packageSolution);

  await expect(generateDeclarativeAgent(repo, output)).resolves.toBeUndefined();
  const manifest = JSON.parse(
    await readFile(join(repo, "copilot/manifest.json"), "utf8"),
  ) as { developer: Record<string, string> };
  expect(manifest.developer).toEqual({
    name: "Sample Developer",
    websiteUrl: "https://sample.invalid",
    privacyUrl: "https://sample.invalid/privacy",
    termsOfUseUrl: "https://sample.invalid/terms",
  });
  expect(
    JSON.parse(await readFile(join(repo, "copilot/ai-plugin.json"), "utf8")),
  ).toMatchObject({
    contact_email: "maintainer@sample.test",
  });
  expect(await readFile(packagePath, "utf8")).toBe(packageSolution);
  expect(
    JSON.parse(await readFile(join(output, "publisher-warnings.json"), "utf8")),
  ).toEqual([]);
});

test.each(["package-solution", "mixed", "fallbacks"])(
  "resolves publisher metadata from %s",
  async (source) => {
    const { repo, output } = await fixture();
    const planPath = join(output, "plan.json");
    const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
    delete plan.agent.publisher;
    delete plan.agent.contactEmail;
    const developer = {
      name: "Package Developer",
      websiteUrl: "https://developer.example",
      privacyUrl: "https://developer.example/privacy",
      termsOfUseUrl: "https://developer.example/terms",
    };
    if (source === "mixed") {
      plan.agent.publisher = {
        name: "Plan Developer",
        websiteUrl: `https://developer.example/${"a".repeat(2048)}`,
        privacyUrl: "not a URL",
      };
      plan.agent.contactEmail = "copilot-agent@invalid.invalid";
    }
    plan.approvalHash = planApprovalHash(plan);
    await writeFile(planPath, JSON.stringify(plan));
    const packagePath = join(repo, "config/package-solution.json");
    const packageSolution = `// Package configuration\n${JSON.stringify({
      solution: {
        name: "Sample Solution",
        ...(source !== "fallbacks"
          ? { developer: { ...developer, contactEmail: "package@example.com" } }
          : {}),
      },
    })}`;
    await writeFile(packagePath, packageSolution);

    await generateDeclarativeAgent(repo, output);

    expect(
      JSON.parse(await readFile(join(repo, "copilot/manifest.json"), "utf8"))
        .developer,
    ).toEqual(
      source === "fallbacks"
        ? {
            name: "Sample Solution",
            websiteUrl: "https://www.example.com",
            privacyUrl: "https://www.example.com",
            termsOfUseUrl: "https://www.example.com",
          }
        : {
            ...developer,
            ...(source === "mixed" ? { name: "Plan Developer" } : {}),
          },
    );
    const plugin = JSON.parse(
      await readFile(join(repo, "copilot/ai-plugin.json"), "utf8"),
    );
    const warnings = JSON.parse(
      await readFile(join(output, "publisher-warnings.json"), "utf8"),
    );
    if (source === "fallbacks") {
      expect(plugin).not.toHaveProperty("contact_email");
      expect(warnings).toEqual([
        "Publisher metadata uses placeholders — replace before publishing to your org app catalog. Affected fields: name, websiteUrl, privacyUrl, termsOfUseUrl, contactEmail. Contact email was omitted.",
      ]);
    } else {
      expect(plugin.contact_email).toBe("package@example.com");
      expect(warnings).toEqual([]);
    }
    expect(await readFile(packagePath, "utf8")).toBe(packageSolution);
  },
);

test("rejects a changed plan before modifying Teams hosts", async () => {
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
  await expect(generateDeclarativeAgent(repo, output)).rejects.toThrow(
    "Plan changed since approval",
  );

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

  await generateDeclarativeAgent(repo, output);
  await generateDeclarativeAgent(repo, output);

  const config = JSON.parse(await readFile(configPath, "utf8")) as {
    agents: { name: { default: string }; components: string[] }[];
  };
  expect(config.agents).toHaveLength(2);
  expect(config.agents[0]).toMatchObject(unrelatedAgent);
  expect(config.agents[1]?.components).toEqual([
    "219195b9-6a4f-4231-82b4-c008d33fcdd2",
  ]);
});

test("generates Personal Links artifacts matching the corpus reference structure", async () => {
  const { repo, output } = await fixture();
  const corpus = new URL("../../../../corpus/already-dual/", import.meta.url);
  const sourceFiles = [
    "src/webparts/personalLinks/PersonalLinksWebPart.manifest.json",
    "src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.manifest.json",
    "config/package-solution.json",
  ];
  for (const path of sourceFiles) {
    const target = join(repo, path);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, await readFile(new URL(path, corpus)));
  }
  await writeFile(
    join(output, "plan.json"),
    await readFile(new URL("expected/plan.json", corpus)),
  );
  const plan = JSON.parse(
    await readFile(join(output, "plan.json"), "utf8"),
  ) as PlanArtifact;
  plan.agent.publisher = {
    name: "Microsoft 365 & Power Platform Community",
    websiteUrl: "https://aka.ms/community/home",
    privacyUrl: "https://aka.ms/community/home",
    termsOfUseUrl: "https://aka.ms/community/home",
  };
  plan.approvalHash = planApprovalHash(plan);
  await writeFile(join(output, "plan.json"), JSON.stringify(plan));

  await generateDeclarativeAgent(repo, output);

  const generated = await Promise.all(
    ["declarativeAgent.json", "ai-plugin.json", "manifest.json"].map(
      async (name) =>
        JSON.parse(
          await readFile(join(repo, "copilot", name), "utf8"),
        ) as Record<string, unknown>,
    ),
  );
  const reference = await Promise.all(
    [
      "copilot/declarativeAgent.json",
      "copilot/ai-plugin.json",
      "copilot/manifest.json",
    ].map(
      async (path) =>
        JSON.parse(await readFile(new URL(path, corpus), "utf8")) as Record<
          string,
          unknown
        >,
    ),
  );
  const [agent, plugin, teamsManifest] = generated as [
    {
      $schema: string;
      version: string;
      name: string;
      description: string;
      conversation_starters: { title: string; text: string }[];
      actions: { id: string; file: string }[];
    },
    {
      $schema: string;
      schema_version: string;
      namespace: string;
      name_for_human: string;
      description_for_human: string;
      description_for_model: string;
      contact_email: string;
    },
    {
      $schema: string;
      manifestVersion: string;
      id: string;
      developer: Record<string, string>;
      name: { short: string; full: string };
      description: { short: string; full: string };
      copilotAgents: { declarativeAgents: { id: string; file: string }[] };
    },
  ];
  const refAgent = reference[0]!;
  const refPlugin = reference[1]!;
  const refManifest = reference[2]!;

  expect(Object.keys(agent).sort()).toEqual(Object.keys(refAgent).sort());
  expect(Object.keys(plugin).sort()).toEqual(Object.keys(refPlugin).sort());
  expect(Object.keys(teamsManifest).sort()).toEqual(
    Object.keys(refManifest).sort(),
  );
  expect(agent.$schema).toBe(refAgent.$schema);
  expect(agent.version).toBe(refAgent.version);
  expect(plugin.$schema).toBe(refPlugin.$schema);
  expect(plugin.schema_version).toBe(refPlugin.schema_version);
  expect(teamsManifest.$schema).toBe(refManifest.$schema);
  expect(teamsManifest.manifestVersion).toBe(refManifest.manifestVersion);
  expect(agent.name).toBe(plan.agent.displayName);
  expect(agent.description).toBe(plan.agent.fullDescription);
  expect(agent.conversation_starters).toEqual(plan.agent.conversationStarters);
  expect(agent.actions[0]?.id).toBe("personalLinksAction");
  expect(plugin.namespace).toBe("personalLinks");
  expect(plugin.name_for_human).toBe(plan.agent.displayName);
  expect(plugin.description_for_human).toBe(plan.agent.shortDescription);
  expect(plugin.contact_email).toBe(plan.agent.contactEmail);
  expect(plugin.description_for_model).toContain(plan.tools[0]!.description);
  expect(plugin.description_for_human).not.toContain(
    plan.tools[0]!.description,
  );
  expect(agent.description).not.toContain(plan.tools[0]!.description);
  expect(teamsManifest.copilotAgents.declarativeAgents[0]?.id).toBe(
    "personalLinksAgent",
  );
  expect(teamsManifest.name.short.length).toBeLessThanOrEqual(30);
  expect(teamsManifest.description.short.length).toBeLessThanOrEqual(80);
  expect(plan.agent.shortDescription.length).toBeLessThanOrEqual(100);
  expect(plan.agent.conversationStarters.length).toBeGreaterThanOrEqual(1);
  expect(plan.agent.conversationStarters.length).toBeLessThanOrEqual(6);
  expect(teamsManifest.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});
