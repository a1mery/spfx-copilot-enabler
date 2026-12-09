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
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterEach, expect, test, vi } from "vitest";
import type { PlanArtifact } from "../artifact-types/plan.js";
import { planApprovalHash } from "../plan/plan.js";
import { generateCopilotComponent } from "./generate.js";
import { runGenerateCommand } from "./cli.js";
import { propertiesSource } from "./templates/properties.js";
import { adapterPropNames, adapterSource } from "./templates/adapter.js";
import { validateAppProps } from "./validateAppProps.js";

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
  const configPath = join(root, "config/config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  expect(config.bundles["personal-links-copilot-component"]).toEqual({
    components: [
      {
        entrypoint:
          "./lib/copilotComponents/personalLinks/PersonalLinksCopilotComponent.js",
        manifest:
          "./src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.manifest.json",
      },
    ],
  });
  expect(config.localizedResources.PersonalLinksCopilotComponentStrings).toBe(
    "lib/copilotComponents/personalLinks/loc/{locale}.js",
  );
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
  delete config.bundles["personal-links-copilot-component"];
  delete config.localizedResources.PersonalLinksCopilotComponentStrings;
  await writeFile(configPath, JSON.stringify(config));
  await generateCopilotComponent(root, join(root, "expected"));
  const second = JSON.parse(
    await readFile(
      join(directory, "PersonalLinksCopilotComponent.manifest.json"),
      "utf8",
    ),
  );
  expect(second.id).not.toBe(firstId);
});

test.each([
  {
    initial: undefined,
    expected: "teams/*.zip\nteams/.copilot-agent-hotfix.json\n",
  },
  {
    initial: "node_modules\n# teams/*.zip\n",
    expected:
      "node_modules\n# teams/*.zip\nteams/*.zip\nteams/.copilot-agent-hotfix.json\n",
  },
  {
    initial: "node_modules\r\nteams/*.zip",
    expected:
      "node_modules\r\nteams/*.zip\r\nteams/.copilot-agent-hotfix.json\r\n",
  },
  {
    initial: "teams/*.zip\nteams/.copilot-agent-hotfix.json",
    expected: "teams/*.zip\nteams/.copilot-agent-hotfix.json",
  },
])(
  "adds missing Teams ignore entries without disturbing existing content",
  async ({ initial, expected }) => {
    const root = await setup();
    const path = join(root, ".gitignore");
    if (initial === undefined) await rm(path, { force: true });
    else await writeFile(path, initial);

    await generateCopilotComponent(root, join(root, "expected"));
    expect(await readFile(path, "utf8")).toBe(expected);

    await rm(join(root, "src/copilotComponents/personalLinks"), {
      recursive: true,
    });
    const configPath = join(root, "config/config.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    delete config.bundles["personal-links-copilot-component"];
    delete config.localizedResources.PersonalLinksCopilotComponentStrings;
    await writeFile(configPath, JSON.stringify(config));
    await generateCopilotComponent(root, join(root, "expected"));
    expect(await readFile(path, "utf8")).toBe(expected);
  },
);

test("does not update .gitignore when generation is rejected", async () => {
  const root = await setup();
  const path = join(root, ".gitignore");
  await writeFile(path, "existing\n");
  const planPath = join(root, "expected/plan.json");
  const plan = JSON.parse(await readFile(planPath, "utf8"));
  plan.approved = false;
  await writeFile(planPath, JSON.stringify(plan));

  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("Approve");
  expect(await readFile(path, "utf8")).toBe("existing\n");
});

test("refuses a symbolic link for .gitignore before writing", async () => {
  const root = await setup();
  const path = join(root, ".gitignore");
  const target = join(root, "ignore-target");
  await writeFile(target, "existing\n");
  await rm(path, { force: true });
  await symlink(target, path);

  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("symbolic link");
  expect(await readFile(target, "utf8")).toBe("existing\n");
  await expect(
    readFile(
      join(
        root,
        "src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.tsx",
      ),
    ),
  ).rejects.toThrow();
});

test.each(["bundle", "resource"])(
  "rejects an existing %s without writing files",
  async (key) => {
    const root = await setup();
    const path = join(root, "config/config.json");
    const config = JSON.parse(await readFile(path, "utf8"));
    if (key === "bundle")
      config.bundles["personal-links-copilot-component"] = {};
    else
      config.localizedResources.PersonalLinksCopilotComponentStrings =
        "existing";
    await writeFile(path, JSON.stringify(config));
    const pkg = await readFile(join(root, "package.json"), "utf8");
    await expect(
      generateCopilotComponent(root, join(root, "expected")),
    ).rejects.toThrow("already exists");
    expect(await readFile(path, "utf8")).toBe(JSON.stringify(config));
    expect(await readFile(join(root, "package.json"), "utf8")).toBe(pkg);
    await expect(
      readFile(
        join(
          root,
          "src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.tsx",
        ),
      ),
    ).rejects.toThrow();
  },
);

test("adds and reports only missing dependencies without changing the lockfile", async () => {
  const root = await setup();
  const path = join(root, "package.json");
  const pkg = JSON.parse(await readFile(path, "utf8"));
  delete pkg.dependencies["@microsoft/sp-copilot-component"];
  delete pkg.dependencies.zod;
  pkg.dependencies["zod-to-json-schema"] = "3.25.2";
  await writeFile(path, JSON.stringify(pkg));
  const lock = await readFile(join(root, "package-lock.json"), "utf8");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await runGenerateCommand(["--repo", root, "--out", join(root, "expected")]);
    expect(log).toHaveBeenCalledWith(
      "Added dependency: @microsoft/sp-copilot-component@1.24.2",
    );
    expect(log).toHaveBeenCalledWith("Added dependency: zod@4.6.6");
    expect(log).not.toHaveBeenCalledWith(
      "Added dependency: zod-to-json-schema@3.25.2",
    );
  } finally {
    log.mockRestore();
  }
  const updated = JSON.parse(await readFile(path, "utf8"));
  expect(updated.dependencies["@microsoft/sp-copilot-component"]).toBe(
    pkg.dependencies["@microsoft/sp-core-library"],
  );
  expect(updated.dependencies.zod).toBe("4.6.6");
  expect(updated.dependencies["zod-to-json-schema"]).toBe("3.25.2");
  expect(await readFile(join(root, "package-lock.json"), "utf8")).toBe(lock);
});

test("rejects conflicting SPFx versions before writing", async () => {
  const root = await setup();
  const path = join(root, "package.json");
  const pkg = JSON.parse(await readFile(path, "utf8"));
  pkg.dependencies["@microsoft/sp-copilot-component"] = "1.25.0";
  await writeFile(path, JSON.stringify(pkg));
  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("must match");
});

test("adds all missing dependencies using the project's SPFx version", async () => {
  const root = await setup();
  const path = join(root, "package.json");
  const pkg = JSON.parse(await readFile(path, "utf8"));
  pkg.dependencies["@microsoft/sp-core-library"] = "1.25.0";
  delete pkg.dependencies["@microsoft/sp-copilot-component"];
  delete pkg.dependencies.zod;
  delete pkg.dependencies["zod-to-json-schema"];
  delete pkg.dependencies["@fluentui/react-components"];
  await writeFile(path, JSON.stringify(pkg));
  const result = await generateCopilotComponent(root, join(root, "expected"));
  expect(result.addedDependencies).toEqual({
    "@microsoft/sp-copilot-component": "1.25.0",
    zod: "4.6.6",
    "zod-to-json-schema": "3.25.2",
    "@fluentui/react": "8.122.6",
  });
  const updated = JSON.parse(await readFile(path, "utf8"));
  expect(updated.dependencies).toMatchObject(result.addedDependencies);
  const adapter = await readFile(
    join(
      root,
      "src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.tsx",
    ),
    "utf8",
  );
  expect(adapter).toContain(
    'import { MessageBar, MessageBarType } from "@fluentui/react";',
  );
  expect(adapter).toContain("messageBarType: MessageBarType.error");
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
      mapping: "Derive presentation from the Copilot host display mode.",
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
  plan.approvalHash = planApprovalHash(plan as PlanArtifact);
  await writeFile(planPath, JSON.stringify(plan));
  const appPath = join(root, "src/shared/components/PersonalLinksApp.tsx");
  const app = await readFile(appPath, "utf8");
  await writeFile(
    appPath,
    app.replace(
      "  service: IPersonalLinksService;",
      "  title: string;\n  service: IPersonalLinksService;",
    ),
  );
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
  expect(adapter).not.toContain('"experienceMode":');
  expect(adapter).toContain('mode: mode as "full" | "compact"');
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
  plan.approvalHash = planApprovalHash(plan as PlanArtifact);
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

test("rejects a plan changed since approval before writing", async () => {
  const root = await setup();
  const planPath = join(root, "expected/plan.json");
  const plan = JSON.parse(await readFile(planPath, "utf8"));
  plan.agentInstructions = ["Changed after approval."];
  await writeFile(planPath, JSON.stringify(plan));

  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("Plan changed since approval");
  await expect(
    readFile(
      join(
        root,
        "src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.tsx",
      ),
    ),
  ).rejects.toThrow();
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

test("rejects missing emitted properties before changing the project", async () => {
  const root = await setup();
  const appPath = join(root, "src/shared/components/PersonalLinksApp.tsx");
  const app = await readFile(appPath, "utf8");
  await writeFile(
    appPath,
    app.replace("  onOpenLink: (url: string) => Promise<void>;", ""),
  );
  const planPath = join(root, "expected/plan.json");
  const plan = JSON.parse(await readFile(planPath, "utf8"));
  plan.tools[0].inputSchema.properties = { missingInput: { type: "string" } };
  const evidence = [{ file: "a.ts", startLine: 1, endLine: 1 }];
  plan.propertyMapping = [
    {
      property: "missingInput",
      category: "toolInput",
      mapping: "Input",
      evidence,
    },
    {
      property: "missingTheme",
      category: "hostDerived",
      mapping: "hostContext.theme",
      evidence,
    },
    {
      property: "experienceMode",
      category: "hostDerived",
      mapping: "Copilot host display mode",
      evidence,
    },
    {
      property: "notEmitted",
      category: "sharedDefault",
      mapping: "Default",
      evidence,
    },
  ];
  plan.approvalHash = planApprovalHash(plan as PlanArtifact);
  await writeFile(planPath, JSON.stringify(plan));
  const config = await readFile(join(root, "config/config.json"), "utf8");
  const pkg = await readFile(join(root, "package.json"), "utf8");
  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow(/onOpenLink, missingInput, missingTheme/);
  expect(await readFile(join(root, "config/config.json"), "utf8")).toBe(config);
  expect(await readFile(join(root, "package.json"), "utf8")).toBe(pkg);
  await expect(
    readFile(
      join(
        root,
        "src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.tsx",
      ),
    ),
  ).rejects.toThrow();
});

test.each([
  "mode",
  "onOpenLink",
  "canRequestFullScreen",
  "onRequestFullScreen",
])("rejects the missing built-in adapter prop %s", async (missing) => {
  const root = await setup();
  const app = join(root, "src/shared/components/PersonalLinksApp.tsx");
  const props = [
    "mode",
    "onOpenLink",
    "canRequestFullScreen",
    "onRequestFullScreen",
  ]
    .filter((name) => name !== missing)
    .map((name) => `${name}: unknown;`)
    .join("\n");
  await writeFile(
    app,
    `export function PersonalLinksApp(props: { ${props} }) { return null; }`,
  );
  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow(missing);
});

test.each([
  `export function PersonalLinksApp(props: Props) { return null; }`,
  `export const PersonalLinksApp: React.FC<Props> = () => null;`,
  `export class PersonalLinksApp extends React.Component<Props> {}`,
])(
  "resolves imported inherited props for component form: %s",
  async (component) => {
    const root = await setup();
    const directory = join(root, "src/shared/components");
    await writeFile(
      join(directory, "props.ts"),
      `interface Base { mode: string; onOpenLink: unknown; }
    export interface Props extends Base { canRequestFullScreen?: boolean; onRequestFullScreen?: unknown; }`,
    );
    const app = join(directory, "PersonalLinksApp.tsx");
    await writeFile(app, `import type { Props } from "./props"; ${component}`);
    expect(() =>
      validateAppProps(root, app, "PersonalLinksApp", [
        "mode",
        "onOpenLink",
        "canRequestFullScreen",
        "onRequestFullScreen",
      ]),
    ).not.toThrow();
    expect(() =>
      validateAppProps(root, app, "PersonalLinksApp", ["absent"]),
    ).toThrow("absent");
  },
);

test.each([
  `export function PersonalLinksApp(props: any) { return null; }`,
  `export function PersonalLinksApp(props: unknown) { return null; }`,
  `export function PersonalLinksApp(props: { [key: string]: unknown }) { return null; }`,
  `export const PersonalLinksApp: React.FC<MissingProps> = () => null;`,
  `interface Props extends MissingBase { } export function PersonalLinksApp(props: Props) { return null; }`,
])(
  "reports unknown or indexed props as unverifiable: %s",
  async (component) => {
    const root = await setup();
    const app = join(root, "src/shared/components/PersonalLinksApp.tsx");
    await writeFile(app, component);
    expect(() =>
      validateAppProps(root, app, "PersonalLinksApp", ["mode"]),
    ).toThrow("Cannot verify");
  },
);

test("requires props in every union variant", async () => {
  const root = await setup();
  const app = join(root, "src/shared/components/PersonalLinksApp.tsx");
  await writeFile(
    app,
    `export function PersonalLinksApp(props: { mode: string } | { other: number }) { return null; }`,
  );
  expect(() =>
    validateAppProps(root, app, "PersonalLinksApp", ["mode"]),
  ).toThrow("do not declare adapter properties: mode");
});

test("resolves class props inherited through a base component", async () => {
  const root = await setup();
  const app = join(root, "src/shared/components/PersonalLinksApp.tsx");
  await writeFile(
    app,
    `class Base<P> { props!: P; }
    interface Props { mode: string; }
    export class PersonalLinksApp extends Base<Props> {}`,
  );
  expect(() =>
    validateAppProps(root, app, "PersonalLinksApp", ["mode"]),
  ).not.toThrow();
  expect(() =>
    validateAppProps(root, app, "PersonalLinksApp", ["missing"]),
  ).toThrow("missing");
});

test("requires the named shared app export", async () => {
  const root = await setup();
  const app = join(root, "src/shared/components/PersonalLinksApp.tsx");
  await writeFile(app, `export function DifferentApp() { return null; }`);
  expect(() =>
    validateAppProps(root, app, "PersonalLinksApp", ["mode"]),
  ).toThrow("must export PersonalLinksApp");
});

test("identifies only props actually emitted by the adapter", () => {
  const evidence: [{ file: string; startLine: number; endLine: number }] = [
    { file: "a.ts", startLine: 1, endLine: 1 },
  ];
  expect(
    adapterPropNames([
      {
        property: "mode",
        category: "hostDerived",
        mapping: "hostContext.displayMode",
        evidence,
      },
      {
        property: "experienceMode",
        category: "hostDerived",
        mapping: "Copilot host display mode",
        evidence,
      },
      {
        property: "theme",
        category: "hostDerived",
        mapping: "hostContext.theme",
        evidence,
      },
      {
        property: "view",
        category: "hostDerived",
        mapping: "hostContext.displayMode",
        evidence,
      },
      { property: "input", category: "toolInput", mapping: "input", evidence },
      {
        property: "defaulted",
        category: "sharedDefault",
        mapping: "default",
        evidence,
      },
      {
        property: "webpart",
        category: "webpartOnly",
        mapping: "webpart",
        evidence,
      },
    ]),
  ).toEqual([
    "mode",
    "onOpenLink",
    "canRequestFullScreen",
    "onRequestFullScreen",
    "theme",
    "view",
    "input",
  ]);
});

test("fullscreen callback checks the host's actual display mode", async () => {
  const source = ts.transpileModule(adapterSource("Sample", [], false, true), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const exports: {
    default?: new () => {
      hostContext: { displayMode: string; availableDisplayModes: string[] };
      requestDisplayModeAsync: (mode: string) => Promise<{ mode: string }>;
      renderApp: (services: object) => {
        onRequestFullScreen?: () => Promise<void>;
      };
    };
  } = {};
  const modules: Record<string, unknown> = {
    react: { createElement: (_component: unknown, props: unknown) => props },
    "react-dom/client": {},
    "@fluentui/react-components": {},
    "@microsoft/sp-copilot-component": { BaseCopilotComponent: class {} },
    "../../shared/components/SampleApp": { SampleApp: () => null },
  };
  runInNewContext(source, {
    exports,
    require: (id: string) => {
      if (!Object.hasOwn(modules, id))
        throw new Error(`Unexpected import: ${id}`);
      return modules[id];
    },
  });
  const adapter = new exports.default!();
  adapter.hostContext = {
    displayMode: "inline",
    availableDisplayModes: ["inline", "fullscreen"],
  };
  const request = vi.fn<(mode: string) => Promise<{ mode: string }>>();
  adapter.requestDisplayModeAsync = request;
  const callback = adapter.renderApp({}).onRequestFullScreen!;
  request
    .mockResolvedValueOnce({ mode: "fullscreen" })
    .mockResolvedValueOnce({ mode: "inline" });
  await expect(callback()).resolves.toBeUndefined();
  await expect(callback()).rejects.toThrow(
    "Copilot did not enter fullscreen mode.",
  );
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledWith("fullscreen");
  request.mockRejectedValueOnce(new Error("Host unavailable"));
  await expect(callback()).rejects.toThrow("Host unavailable");
  adapter.hostContext.availableDisplayModes = ["inline"];
  expect(adapter.renderApp({}).onRequestFullScreen).toBeUndefined();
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
  plan.approvalHash = planApprovalHash(plan as PlanArtifact);
  await writeFile(path, JSON.stringify(plan));
  await expect(
    generateCopilotComponent(root, join(root, "expected")),
  ).rejects.toThrow("Conflicting tool schemas");
});

test("observes inline content, debounces clamped sizes, and cleans up in fullscreen and teardown", async () => {
  vi.useFakeTimers();
  try {
    const mount = { style: {}, className: "", remove: vi.fn() };
    const element = {
      clientWidth: 540,
      ownerDocument: { createElement: vi.fn(() => mount) },
      appendChild: vi.fn(),
    };
    let resize!: (entries: { contentRect: { height: number } }[]) => void;
    const observe = vi.fn();
    const disconnect = vi.fn();
    const render = vi.fn();
    const unmount = vi.fn();
    const request = vi.fn().mockResolvedValue(undefined);
    class Base {
      context = { domElement: element };
      hostContext = { displayMode: "inline", theme: "light" };
      requestSizeChangeAsync = request;
      async onTeardown(): Promise<void> {}
    }
    const exports: {
      default?: new () => {
        _services: object;
        hostContext: { displayMode: string };
        render: () => void;
        onTeardown: () => Promise<void>;
      };
    } = {};
    const modules: Record<string, unknown> = {
      react: { createElement: (_type: unknown, props: unknown) => props },
      "react-dom/client": { createRoot: () => ({ render, unmount }) },
      "@fluentui/react-components": {},
      "@microsoft/sp-copilot-component": { BaseCopilotComponent: Base },
      "../../shared/components/SampleApp": { SampleApp: () => null },
    };
    const source = ts.transpileModule(
      adapterSource("Sample", [], false, true),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText;
    runInNewContext(source, {
      exports,
      require: (id: string) => modules[id],
      ResizeObserver: class {
        constructor(callback: typeof resize) {
          resize = callback;
        }
        observe = observe;
        disconnect = disconnect;
      },
      setTimeout,
      clearTimeout,
      console,
    });
    const adapter = new exports.default!();
    adapter._services = {};
    adapter.render();
    expect(observe).toHaveBeenCalledWith(mount);
    const change = (height: number): void =>
      resize([{ contentRect: { height } }]);
    change(40);
    change(100);
    expect(request).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenLastCalledWith(540, 200);
    change(100);
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledTimes(1);
    change(300);
    change(900);
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith(540, 720);
    element.clientWidth = 0;
    change(350.2);
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenLastCalledWith(680, 351);
    change(400);
    adapter.hostContext.displayMode = "fullscreen";
    adapter.render();
    expect(mount.className).toBe("spfx-copilot-full");
    expect(mount.style).toEqual({
      height: "100%",
      overflow: "auto",
      boxSizing: "border-box",
    });
    expect(render).toHaveBeenLastCalledWith(
      expect.objectContaining({ style: { height: "100%" } }),
    );
    change(500);
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledTimes(3);
    adapter.hostContext.displayMode = "inline";
    adapter.render();
    expect(mount.className).toBe("");
    expect(mount.style).toMatchObject({ height: "auto", overflow: "visible" });
    change(351);
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledTimes(4);
    change(500);
    await adapter.onTeardown();
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledTimes(4);
    expect(disconnect).toHaveBeenCalled();
    expect(unmount).toHaveBeenCalledOnce();
    expect(mount.remove).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
