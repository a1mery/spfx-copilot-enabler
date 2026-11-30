import { execFile as execFileCallback } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { detectProject } from "./detect.js";

const execFile = promisify(execFileCallback);
const corpusRoot = new URL("../../../../corpus/", import.meta.url);
const temporaryRoots: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "spfx-detect-"));
  temporaryRoots.push(path);
  return path;
}

async function cleanCorpusCopy(name: string): Promise<string> {
  const root = await temporaryDirectory();
  await cp(new URL(`${name}/`, corpusRoot), root, { recursive: true });
  await execFile("git", ["init", "--quiet", root]);
  await execFile("git", ["-C", root, "config", "user.name", "Detect tests"]);
  await execFile("git", [
    "-C",
    root,
    "config",
    "user.email",
    "detect-tests@example.invalid",
  ]);
  await execFile("git", ["-C", root, "add", "-A"]);
  await execFile("git", ["-C", root, "commit", "--quiet", "-m", "fixture"]);
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test.each([
  "approvals-list",
  "cta-button",
  "deep-context",
  "dom-jquery",
  "fluent-v8",
  "teams-hosted",
  "webpart-only-good",
])("matches the %s detect corpus artifact", async (name) => {
  const repo = await cleanCorpusCopy(name);
  const actual = await detectProject({ repo });
  const expected = JSON.parse(
    await readFile(new URL(`${name}/expected/detect.json`, corpusRoot), "utf8"),
  ) as unknown;
  expect(actual).toEqual(expected);
});

test("selects an explicitly named webpart in the multi-webpart corpus", async () => {
  const repo = await cleanCorpusCopy("multi-webpart");
  const actual = await detectProject({
    repo,
    webpart: "AnnouncementsWebPart",
  });
  const expected = JSON.parse(
    await readFile(
      new URL("multi-webpart/expected/detect.json", corpusRoot),
      "utf8",
    ),
  ) as unknown;
  expect(actual).toEqual(expected);
});

test("requires a git repository root and a clean working tree", async () => {
  const notGit = await temporaryDirectory();
  await expect(detectProject({ repo: notGit })).rejects.toThrow(
    "root of a git repository",
  );

  const repo = await cleanCorpusCopy("webpart-only-good");
  await writeFile(join(repo, "untracked.txt"), "not committed");
  await expect(detectProject({ repo })).rejects.toThrow(
    "working tree is dirty",
  );
});

test("rejects unsupported SPFx and React versions with upgrade guidance", async () => {
  const oldSpfx = await cleanCorpusCopy("too-old");
  await expect(detectProject({ repo: oldSpfx })).rejects.toThrow(
    "Upgrade SPFx before continuing",
  );

  const wrongReact = await cleanCorpusCopy("webpart-only-good");
  const packagePath = join(wrongReact, "package.json");
  const packageJson = JSON.parse(await readFile(packagePath, "utf8")) as {
    dependencies: Record<string, string>;
  };
  packageJson.dependencies.react = "17.0.2";
  await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
  await execFile("git", ["-C", wrongReact, "add", "package.json"]);
  await execFile("git", [
    "-C",
    wrongReact,
    "-c",
    "user.name=Detect tests",
    "-c",
    "user.email=detect-tests@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "set React version",
  ]);
  await expect(detectProject({ repo: wrongReact })).rejects.toThrow(
    "Upgrade React to version 18",
  );
});

test("requires a webpart selection when multiple webparts exist", async () => {
  const repo = await cleanCorpusCopy("multi-webpart");
  await expect(detectProject({ repo })).rejects.toThrow(
    "AnnouncementsWebPart, LinksWebPart, QuickTasksWebPart",
  );
});

test("stops when a Copilot component already targets the selected webpart", async () => {
  const repo = await cleanCorpusCopy("already-dual");
  await expect(detectProject({ repo })).rejects.toThrow(
    'already targets webpart "PersonalLinksWebPart"',
  );
});

test("requires an SPFx project and at least one webpart", async () => {
  const plain = await temporaryDirectory();
  await execFile("git", ["init", "--quiet", plain]);
  await execFile("git", ["-C", plain, "config", "user.name", "Detect tests"]);
  await execFile("git", [
    "-C",
    plain,
    "config",
    "user.email",
    "detect-tests@example.invalid",
  ]);
  await writeFile(join(plain, "placeholder"), "");
  await execFile("git", ["-C", plain, "add", "-A"]);
  await execFile("git", ["-C", plain, "commit", "--quiet", "-m", "fixture"]);
  await expect(detectProject({ repo: plain })).rejects.toThrow(
    "Not an SPFx project",
  );

  const noWebpart = await cleanCorpusCopy("webpart-only-good");
  const manifestPath = join(
    noWebpart,
    "src/webparts/personalLinks/PersonalLinksWebPart.manifest.json",
  );
  const manifest = await readFile(manifestPath, "utf8");
  await writeFile(
    manifestPath,
    manifest.replace(
      '"componentType": "WebPart"',
      '"componentType": "Extension"',
    ),
  );
  await execFile("git", ["-C", noWebpart, "add", "-A"]);
  await execFile("git", [
    "-C",
    noWebpart,
    "-c",
    "user.name=Detect tests",
    "-c",
    "user.email=detect-tests@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "remove webpart",
  ]);
  await expect(detectProject({ repo: noWebpart })).rejects.toThrow(
    "no webparts",
  );
});

test("Fluent UI detection follows imports rather than dependencies", async () => {
  const repo = await cleanCorpusCopy("webpart-only-good");
  const packagePath = join(repo, "package.json");
  const packageJson = JSON.parse(await readFile(packagePath, "utf8")) as {
    dependencies: Record<string, string>;
  };
  packageJson.dependencies["@pnp/sp"] = "3.28.0";
  await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
  await execFile("git", ["-C", repo, "add", "package.json"]);
  await execFile("git", [
    "-C",
    repo,
    "-c",
    "user.name=Detect tests",
    "-c",
    "user.email=detect-tests@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "add PnPjs dependency",
  ]);
  const expected = await detectProject({ repo });
  expect(expected.fluentUiVersion).toBe("9.74.6");
  expect(expected.pnpjsVersion).toBe("3.28.0");

  const sourceFiles = [
    "src/shared/components/PersonalLinksApp.tsx",
    "src/shared/components/PersonalLinksErrorBoundary.tsx",
    "src/shared/components/PersonalLinksThemeProvider.tsx",
  ];
  for (const file of sourceFiles) {
    const path = join(repo, file);
    const text = await readFile(path, "utf8");
    await writeFile(
      path,
      text.replace(/from ['"]@fluentui\/[^'"]+['"];?\n/g, ""),
    );
  }
  await execFile("git", ["-C", repo, "add", "-A"]);
  await execFile("git", [
    "-C",
    repo,
    "-c",
    "user.name=Detect tests",
    "-c",
    "user.email=detect-tests@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "remove Fluent imports",
  ]);
  const withoutImports = await detectProject({ repo });
  expect(withoutImports.fluentUiVersion).toBeNull();
});
