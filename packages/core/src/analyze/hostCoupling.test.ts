import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Project } from "ts-morph";
import { afterEach, expect, test } from "vitest";
import { analyzeProject } from "./analyze.js";
import { analyzeHostCoupling } from "./hostCoupling.js";

const corpusRoot = fileURLToPath(
  new URL("../../../../corpus/", import.meta.url),
);
const temporaryRoots: string[] = [];

async function analyzeSource(text: string) {
  const repo = `${corpusRoot}/deep-context`;
  const project = new Project({ useInMemoryFileSystem: true });
  project.createSourceFile(`${repo}/src/FlowWebPart.tsx`, text);
  return analyzeHostCoupling(project, repo, "FlowWebPart");
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("tracks context and display mode through four component levels", async () => {
  const analysis = await analyzeProject({
    repo: `${corpusRoot}/deep-context`,
  });
  const depths = new Map(
    analysis.hostCoupling.map(({ kind, depth }) => [kind, depth]),
  );
  expect(depths.get("context")).toBeGreaterThanOrEqual(4);
  expect(depths.get("displayMode")).toBeGreaterThanOrEqual(4);
});

test("does not discover host or UX entry points from scripts", async () => {
  const repo = `${corpusRoot}/deep-context`;
  const project = new Project({ useInMemoryFileSystem: true });
  project.createSourceFile(
    `${repo}/scripts/ScriptWebPart.tsx`,
    `class ScriptWebPart extends BaseClientSideWebPart {
  render() { return <App context={this.context} />; }
}
function App({ context }) { return <div>{context.pageContext.user.displayName}</div>; }`,
  );

  await expect(
    analyzeHostCoupling(project, repo, "ScriptWebPart"),
  ).rejects.toThrow("Could not locate webpart source for host analysis.");
});

test("tracks host values through service construction and createElement props", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      private service;
      onInit() {
        const client = this.context.client;
        this.service = new Service(client);
      }
      render() {
        const service = this.service;
        return React.createElement(First, { service, mode: this.displayMode });
      }
    }
    function First({ service, mode }) {
      const wrapped = createService(service);
      return <Second service={wrapped} mode={mode} />;
    }
    function Second(props) {
      return React.createElement(Third, { service: new Service(props.service), mode: props.mode });
    }
    function Third({ service, mode }) {
      return <div>{service}{mode}</div>;
    }
  `);
  const depths = new Map(
    analysis.hostCoupling.map(({ kind, depth }) => [kind, depth]),
  );
  expect(depths.get("context")).toBe(3);
  expect(depths.get("displayMode")).toBe(3);
});

test("tracks factory values and object spread props while ignoring unrelated values", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() {
        const service = makeService(this.context);
        const unrelated = makeService({});
        return <First {...{ service }} other={unrelated} />;
      }
    }
    function First({ service, other }) {
      return React.createElement(Second, { service, other });
    }
    function Second({ service, other }) {
      return <Third value={service} />;
    }
    function Third({ value }) { return <div>{value}</div>; }
  `);
  expect(
    analysis.hostCoupling.find(({ kind }) => kind === "context")?.depth,
  ).toBe(3);
  expect(analysis.hostCoupling.some(({ kind }) => kind === "displayMode")).toBe(
    false,
  );
});

test("counts host values passed to a service constructor or factory without rendering", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      onInit() {
        const context = this.context;
        const service = new Repository(context);
        const data = createService(this.domElement);
        const unrelated = log(this.displayMode);
      }
    }
  `);
  const depths = new Map(
    analysis.hostCoupling.map(({ kind, depth }) => [kind, depth]),
  );
  expect(depths.get("context")).toBe(1);
  expect(depths.get("domElement")).toBe(1);
  expect(depths.get("displayMode")).toBe(0);
});

test("follows aliased props objects and spreads through createElement and JSX", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() {
        const options = { context: this.context };
        return React.createElement(First, options);
      }
    }
    const First = (props) => React.createElement(Second, { ...props });
    const Second = (props) => <Third {...props} />;
    function Third({ context }) { return <div>{context}</div>; }
  `);
  expect(
    analysis.hostCoupling.find(({ kind }) => kind === "context")?.depth,
  ).toBe(3);
});

test("records a direct createElement prop even without a service", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() {
        return React.createElement(App, { context: this.context });
      }
    }
    function App({ context }) { return <div>{context}</div>; }
  `);
  expect(
    analysis.hostCoupling.find(({ kind }) => kind === "context")?.depth,
  ).toBe(1);
});

test("does not treat a host value used only inside a callback as a passed value", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() {
        return <App onClick={() => window.open("https://example.com")} />;
      }
    }
    function App({ onClick }) { return <button onClick={onClick} />; }
  `);
  expect(
    analysis.hostCoupling.find(({ kind }) => kind === "window")?.depth,
  ).toBe(0);
});

test("distinguishes webpart-only coupling from context passed to UX", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() {
        const service = createService(this.context);
        return <App service={service} mode={this.displayMode} />;
      }
    }
    function App({ service, mode }) { return <div>{mode}</div>; }
  `);
  expect(
    analysis.hostCoupling.find(({ kind }) => kind === "context"),
  ).toMatchObject({
    depth: 1,
    uxDepth: 0,
  });
  expect(
    analysis.hostCoupling.find(({ kind }) => kind === "displayMode"),
  ).toMatchObject({
    depth: 1,
    uxDepth: 1,
  });
});

test("distinguishes a plain page-context value from passing page context", async () => {
  const scalar = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() { return <App name={this.context.pageContext.user.displayName} />; }
    }
    function App({ name }) { return <div>{name}</div>; }
  `);
  const context = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() { return <App pageContext={this.context.pageContext} />; }
    }
    function App({ pageContext }) { return <div>{pageContext.user.displayName}</div>; }
  `);
  expect(
    scalar.hostCoupling.find(({ kind }) => kind === "pageContext"),
  ).toMatchObject({ uxDepth: 0 });
  expect(
    context.hostCoupling.find(({ kind }) => kind === "pageContext"),
  ).toMatchObject({ uxDepth: 1 });
});

test("counts page context read by a UX component in the webpart file", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() { return <App context={this.context} />; }
    }
    function App({ context }) { return <div>{context.pageContext.user.displayName}</div>; }
  `);
  expect(
    analysis.hostCoupling.find(({ kind }) => kind === "pageContext"),
  ).toMatchObject({ uxDepth: 1 });
});

test.each([
  "ReactDOM.render(element, this.domElement);",
  "createRoot(this.domElement);",
  "ReactDOM.unmountComponentAtNode(this.domElement);",
  "const targetDocument = this.domElement.ownerDocument;",
  "const targetDocument = this.context.domElement.ownerDocument;",
  "new ThemeProvider({ root: this.domElement });",
  "React.createElement(ThemeProvider, { root: this.domElement });",
  "const theme = <ThemeProvider root={this.domElement} />;",
  "window.addEventListener('resize', handler); window.removeEventListener('resize', handler);",
])(
  "does not classify React mounting or window listeners as DOM manipulation: %s",
  async (statement) => {
    const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() { ${statement} }
    }
  `);
    expect(
      analysis.hostCoupling.some(({ kind }) => kind === "domManipulation"),
    ).toBe(false);
  },
);

test.each([
  "this.domElement.innerHTML = html;",
  "this.domElement.appendChild(element);",
  "document.querySelector('.item');",
  "window.document.querySelector('.item');",
  "this.domElement.ownerDocument.querySelector('.item');",
  "this.domElement.ownerDocument.body.appendChild(element);",
  "this.domElement.ownerDocument.body.classList.add('item');",
  "const doc = this.domElement.ownerDocument; doc.body.appendChild(element);",
  "document.getElementById('item');",
  "document.createElement('iframe');",
  "element.outerHTML = html;",
  "const frame = <iframe />;",
  "React.createElement('iframe', {});",
  "someObject.render(element, this.domElement);",
  "new OtherProvider({ root: this.domElement });",
])("identifies DOM manipulation: %s", async (statement) => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() { ${statement} }
    }
  `);
  expect(
    analysis.hostCoupling.some(({ kind }) => kind === "domManipulation"),
  ).toBe(true);
});

test("ownerDocument access in a UX component is not DOM manipulation", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() { return <App context={this.context} />; }
    }
    function App({ context }) {
      const targetDocument = context.domElement.ownerDocument;
      return <div />;
    }
  `);
  expect(
    analysis.hostCoupling.some(({ kind }) => kind === "domManipulation"),
  ).toBe(false);
});

test("does not mistake a shadowed document alias for a DOM operation", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() {
        const doc = this.domElement.ownerDocument;
        function helper(doc) { doc.body.appendChild(element); }
      }
    }
  `);
  expect(
    analysis.hostCoupling.some(({ kind }) => kind === "domManipulation"),
  ).toBe(false);
});

test("DOM manipulation in a UX component is still detected", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() { return <App context={this.context} />; }
    }
    function App({ context }) {
      context.domElement.innerHTML = "content";
      return <div />;
    }
  `);
  expect(
    analysis.hostCoupling.some(({ kind }) => kind === "domManipulation"),
  ).toBe(true);
});

test("theme roots in a UX class are not mistaken for webpart adapter use", async () => {
  const analysis = await analyzeSource(`
    class FlowWebPart extends BaseClientSideWebPart {
      render() { return <App />; }
    }
    class App extends React.Component {
      render() { return <ThemeProvider root={this.domElement} />; }
    }
  `);
  expect(
    analysis.hostCoupling.some(({ kind }) => kind === "domManipulation"),
  ).toBe(true);
});

test("maps imported shared UX separately from webpart, manifest, and loc files", async () => {
  const analysis = await analyzeProject({
    repo: `${corpusRoot}/webpart-only-good`,
  });
  expect(analysis.uxFiles.map(({ path }) => path)).toContain(
    "src/shared/components/PersonalLinksApp.tsx",
  );
  expect(analysis.uxFiles.some(({ path }) => path.includes("/services/"))).toBe(
    true,
  );
  expect(
    analysis.hostFiles.some(({ path }) => path.endsWith(".manifest.json")),
  ).toBe(true);
  expect(analysis.hostFiles.some(({ path }) => path.includes("/loc/"))).toBe(
    true,
  );
});

test("includes imported styles in the UX file map", async () => {
  const repo = await mkdtemp(join(tmpdir(), "spfx-host-coupling-"));
  temporaryRoots.push(repo);
  await cp(`${corpusRoot}/webpart-only-good`, repo, { recursive: true });
  const component = join(repo, "src/shared/components/PersonalLinksApp.tsx");
  const source = await readFile(component, "utf8");
  await writeFile(
    component,
    `import "./PersonalLinksApp.module.scss";\n${source}`,
  );
  await writeFile(
    join(repo, "src/shared/components/PersonalLinksApp.module.scss"),
    ".root { display: block; }\n",
  );
  const analysis = await analyzeProject({ repo });
  expect(analysis.uxFiles).toContainEqual(
    expect.objectContaining({
      path: "src/shared/components/PersonalLinksApp.module.scss",
      role: "style",
    }),
  );
});

test("lists Fluent v8 Panel as a layered component", async () => {
  const analysis = await analyzeProject({
    repo: `${corpusRoot}/fluent-v8`,
  });
  expect(analysis.layeredComponents.map(({ name }) => name)).toContain("Panel");
});

test.each(["deep-context", "fluent-v8", "webpart-only-good"])(
  "matches the %s analysis corpus snapshot",
  async (name) => {
    const analysis = await analyzeProject({ repo: `${corpusRoot}/${name}` });
    const expected = JSON.parse(
      await readFile(`${corpusRoot}/${name}/expected/analysis.json`, "utf8"),
    ) as unknown;
    expect(analysis).toEqual(expected);
  },
);

test.each([
  ["approvals-list", "PendingApprovalsWebPart"],
  ["cta-button", "LaunchButtonWebPart"],
])("matches %s host analysis corpus results", async (name, alias) => {
  const repo = `${corpusRoot}/${name}`;
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: true },
  });
  project.addSourceFilesAtPaths(`${repo}/src/**/*.{ts,tsx,js,jsx}`);
  const actual = await analyzeHostCoupling(project, repo, alias);
  const expected = JSON.parse(
    await readFile(`${repo}/expected/analysis.json`, "utf8"),
  ) as typeof actual;
  expect(actual).toEqual({
    hostCoupling: expected.hostCoupling,
    hostFiles: expected.hostFiles,
    uxFiles: expected.uxFiles,
    layeredComponents: expected.layeredComponents,
    metrics: expected.metrics,
  });
});
