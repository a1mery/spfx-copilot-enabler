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
