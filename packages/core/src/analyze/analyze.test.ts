import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { analyzeProject } from "./analyze.js";
import { validateAnalysis } from "../schemas.js";

const corpusRoot = fileURLToPath(
  new URL("../../../../corpus/", import.meta.url),
);
const temporaryRoots: string[] = [];

async function copyFixture(name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "spfx-analyze-"));
  temporaryRoots.push(root);
  await cp(`${corpusRoot}/${name}`, root, { recursive: true });
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("tracks host values through each component level and separates host files", async () => {
  const analysis = await analyzeProject({
    repo: `${corpusRoot}/deep-context`,
  });
  const coupling = new Map(
    analysis.hostCoupling.map(({ kind, depth }) => [kind, depth]),
  );
  expect(coupling.get("context")).toBeGreaterThanOrEqual(4);
  expect(coupling.get("displayMode")).toBeGreaterThanOrEqual(4);
  expect(analysis.hostFiles.map(({ path }) => path)).toContain(
    "src/webparts/deepContext/DeepContextWebPart.manifest.json",
  );
  expect(analysis.uxFiles).toEqual([]);
  expect(analysis.metrics).toMatchObject({
    files: 2,
    components: 4,
  });
});

test("reports layered Fluent v8 components and dependency and size metrics", async () => {
  const analysis = await analyzeProject({
    repo: `${corpusRoot}/fluent-v8`,
  });
  expect(analysis.layeredComponents.map(({ name }) => name)).toContain("Panel");
  expect(analysis.uxFiles.map(({ path }) => path)).toContain(
    "src/webparts/listPanel/ListPanel.tsx",
  );
  expect(analysis.hostFiles.map(({ path }) => path)).toContain(
    "src/webparts/listPanel/FluentV8WebPart.manifest.json",
  );
  expect(analysis.metrics.files).toBeGreaterThan(0);
  expect(analysis.metrics.lines).toBeGreaterThan(0);
  expect(analysis.metrics.thirdPartyDependencies).toContain("@fluentui/react");
});

test("follows webpart imports to shared UX, styles, models, and services", async () => {
  const analysis = await analyzeProject({
    repo: `${corpusRoot}/webpart-only-good`,
  });
  const uxPaths = analysis.uxFiles.map(({ path }) => path);
  expect(uxPaths).toContain("src/shared/components/PersonalLinksApp.tsx");
  expect(uxPaths.some((path) => path.includes("/services/"))).toBe(true);
  expect(analysis.hostFiles.some(({ path }) => path.includes("/loc/"))).toBe(
    true,
  );
  expect(
    analysis.hostFiles.some(({ path }) => path.endsWith(".manifest.json")),
  ).toBe(true);
});

test("selects source classes by manifest alias", async () => {
  const repo = await copyFixture("webpart-only-good");
  const manifest = join(
    repo,
    "src/webparts/personalLinks/PersonalLinksWebPart.manifest.json",
  );
  const contents = await readFile(manifest, "utf8");
  await writeFile(
    manifest,
    contents.replace(
      '"alias": "PersonalLinksWebPart"',
      '"alias": "PersonalLinksAlias"',
    ),
  );
  const analysis = await analyzeProject({
    repo,
    webpart: "PersonalLinksAlias",
  });
  expect(analysis.webpart).toBe("PersonalLinksAlias");
  expect(analysis.hostFiles.map(({ path }) => path)).toContain(
    "src/webparts/personalLinks/PersonalLinksWebPart.manifest.json",
  );
});

test("resolves TypeScript path aliases in the webpart import graph", async () => {
  const repo = await copyFixture("webpart-only-good");
  await writeFile(
    join(repo, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        baseUrl: ".",
        paths: { "@ux/*": ["src/shared/*"] },
      },
    }),
  );
  await writeFile(
    join(repo, "src/shared/components/AliasUx.tsx"),
    "export function AliasUx(): JSX.Element { return <div>{window.document.title}</div>; }\n",
  );
  const webpart = join(
    repo,
    "src/webparts/personalLinks/PersonalLinksWebPart.ts",
  );
  const source = await readFile(webpart, "utf8");
  await writeFile(
    webpart,
    `import { AliasUx } from "@ux/components/AliasUx";\n${source.replace(
      "export default class",
      "void AliasUx;\n\nexport default class",
    )}`,
  );
  const analysis = await analyzeProject({ repo });
  expect(analysis.uxFiles.map(({ path }) => path)).toContain(
    "src/shared/components/AliasUx.tsx",
  );
  expect(analysis.hostCoupling.map(({ kind }) => kind)).toContain("window");
  expect(analysis.hostCoupling.map(({ kind }) => kind)).toContain("document");
});

test.each(["deep-context", "fluent-v8"])(
  "matches the %s analysis corpus artifact",
  async (name) => {
    const analysis = await analyzeProject({ repo: `${corpusRoot}/${name}` });
    const expected = JSON.parse(
      await readFile(`${corpusRoot}/${name}/expected/analysis.json`, "utf8"),
    ) as unknown;
    expect(analysis).toEqual(expected);
  },
);

test("analysis artifacts validate against the versioned schema", async () => {
  const analysis = await analyzeProject({
    repo: `${corpusRoot}/deep-context`,
  });
  expect(validateAnalysis(analysis)).toBe(true);
  expect(analysis.schemaVersion).toBe("1.0.0");
  expect(
    analysis.hostCoupling.every((finding) => finding.evidence.length > 0),
  ).toBe(true);
});

test("finds dynamic data, page context, browser globals, and jQuery", async () => {
  const repo = await copyFixture("deep-context");
  const entry = join(repo, "src/webparts/deepContext/DeepContextWebPart.tsx");
  const source = (await readFile(entry, "utf8"))
    .replaceAll("context={context}", "context")
    .replaceAll("displayMode={displayMode}", "displayMode");
  await writeFile(entry, `import "./Signals";\n${source}`);
  await writeFile(
    join(repo, "src/webparts/deepContext/Signals.ts"),
    `
      import $ from "jquery";
      export function inspect(data: { dynamicData: unknown; pageContext: unknown }): unknown {
        return [data.dynamicData, data.pageContext, window.location.href, document.title, $(document.body)];
      }
    `,
  );
  const analysis = await analyzeProject({ repo });
  const kinds = new Set(analysis.hostCoupling.map(({ kind }) => kind));
  for (const kind of [
    "dynamicData",
    "pageContext",
    "window",
    "document",
    "jQuery",
  ]) {
    expect(kinds).toContain(kind);
  }
  const coupling = new Map(
    analysis.hostCoupling.map(({ kind, depth }) => [kind, depth]),
  );
  expect(coupling.get("context")).toBeGreaterThanOrEqual(4);
  expect(coupling.get("displayMode")).toBeGreaterThanOrEqual(4);
});

test("continues host-value depth through React class components", async () => {
  const repo = await copyFixture("deep-context");
  const entry = join(repo, "src/webparts/deepContext/DeepContextWebPart.tsx");
  const source = await readFile(entry, "utf8");
  const classRelay = `
    class Relay extends React.Component<Props> {
      public render(): React.ReactElement {
        return <LevelTwo context={this.props.context} displayMode={this.props.displayMode} />;
      }
    }

  `;
  await writeFile(
    entry,
    source
      .replace(
        "<LevelTwo context={context} displayMode={displayMode} />",
        "<Relay context={context} displayMode={displayMode} />",
      )
      .replace(
        "export default class DeepContextWebPart",
        `${classRelay}export default class DeepContextWebPart`,
      ),
  );
  const analysis = await analyzeProject({ repo });
  const coupling = new Map(
    analysis.hostCoupling.map(({ kind, depth }) => [kind, depth]),
  );
  expect(coupling.get("context")).toBeGreaterThanOrEqual(5);
  expect(coupling.get("displayMode")).toBeGreaterThanOrEqual(5);
});

test("revisits shared components when a deeper path is found", async () => {
  const repo = await copyFixture("deep-context");
  const entry = join(repo, "src/webparts/deepContext/DeepContextWebPart.tsx");
  const source = await readFile(entry, "utf8");
  const sharedBranches = `
    function Shared({ context, displayMode }: Props): React.ReactElement {
      return <LevelFour context={context} displayMode={displayMode} />;
    }
    function Short({ context, displayMode }: Props): React.ReactElement {
      return <Shared context={context} displayMode={displayMode} />;
    }
    function Middle({ context, displayMode }: Props): React.ReactElement {
      return <Shared context={context} displayMode={displayMode} />;
    }
    function Long({ context, displayMode }: Props): React.ReactElement {
      return <Middle context={context} displayMode={displayMode} />;
    }
    function Root({ context, displayMode }: Props): React.ReactElement {
      return <><Short context={context} displayMode={displayMode} /><Long context={context} displayMode={displayMode} /></>;
    }

  `;
  await writeFile(
    entry,
    source
      .replaceAll(
        "<LevelOne context={this.context} displayMode={this.displayMode} />",
        "<Root context={this.context} displayMode={this.displayMode} />",
      )
      .replace(
        "export default class DeepContextWebPart",
        `${sharedBranches}export default class DeepContextWebPart`,
      ),
  );
  const analysis = await analyzeProject({ repo });
  const coupling = new Map(
    analysis.hostCoupling.map(({ kind, depth }) => [kind, depth]),
  );
  expect(coupling.get("context")).toBeGreaterThanOrEqual(5);
  expect(coupling.get("displayMode")).toBeGreaterThanOrEqual(5);
});

test("traces host props spread through JSX component levels", async () => {
  const repo = await copyFixture("deep-context");
  const entry = join(repo, "src/webparts/deepContext/DeepContextWebPart.tsx");
  const source = await readFile(entry, "utf8");
  const spreadComponents = `
    function SpreadOne(props: Props): React.ReactElement { return <SpreadTwo {...props} />; }
    function SpreadTwo(props: Props): React.ReactElement { return <SpreadThree {...props} />; }
    function SpreadThree(props: Props): React.ReactElement { return <SpreadFour {...props} />; }
    function SpreadFour(props: Props): React.ReactElement { return <SpreadFive {...props} />; }
    function SpreadFive(props: Props): React.ReactElement { return <span>{String(props.context)}{String(props.displayMode)}</span>; }
    function SpreadRoot(props: Props): React.ReactElement { return <SpreadOne {...props} />; }

  `;
  await writeFile(
    entry,
    source
      .replaceAll(
        "<LevelOne context={this.context} displayMode={this.displayMode} />",
        "<SpreadRoot {...{ context: this.context, displayMode: this.displayMode }} />",
      )
      .replace(
        "export default class DeepContextWebPart",
        `${spreadComponents}export default class DeepContextWebPart`,
      ),
  );
  const analysis = await analyzeProject({ repo });
  const coupling = new Map(
    analysis.hostCoupling.map(({ kind, depth }) => [kind, depth]),
  );
  expect(coupling.get("context")).toBeGreaterThanOrEqual(6);
  expect(coupling.get("displayMode")).toBeGreaterThanOrEqual(6);
});
