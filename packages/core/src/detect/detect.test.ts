import { execFile as execFileCallback } from "node:child_process";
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
  await initializeGit(root);
  return root;
}

async function initializeGit(root: string): Promise<void> {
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
}

async function commitChanges(root: string, message: string): Promise<void> {
  await execFile("git", ["-C", root, "add", "-A"]);
  await execFile("git", [
    "-C",
    root,
    "-c",
    "user.name=Detect tests",
    "-c",
    "user.email=detect-tests@example.invalid",
    "commit",
    "--quiet",
    "-m",
    message,
  ]);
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

test("requires a folder inside a git work tree with no local changes", async () => {
  const notGit = await temporaryDirectory();
  await expect(detectProject({ repo: notGit })).rejects.toThrow(
    "inside a git work tree",
  );

  const repo = await cleanCorpusCopy("webpart-only-good");
  await writeFile(join(repo, "untracked.txt"), "not committed");
  await expect(detectProject({ repo })).rejects.toThrow(
    "working tree is dirty",
  );
});

test("adds artifact output to local excludes and ignores it on subsequent detection", async () => {
  const repo = await cleanCorpusCopy("webpart-only-good");
  await expect(detectProject({ repo })).resolves.toMatchObject({
    selectedWebpart: "PersonalLinksWebPart",
  });
  const excludePath = join(repo, ".git/info/exclude");
  const initialExcludes = await readFile(excludePath, "utf8");
  expect(initialExcludes.match(/^\.spfx-copilot\/$/gm)).toHaveLength(1);

  const artifacts = join(repo, ".spfx-copilot");
  await mkdir(artifacts);
  await writeFile(join(artifacts, "detect.json"), "{}\n");
  await expect(detectProject({ repo })).resolves.toMatchObject({
    selectedWebpart: "PersonalLinksWebPart",
  });
  expect(await readFile(excludePath, "utf8")).toBe(initialExcludes);
  await expect(
    execFile("git", ["-C", repo, "status", "--porcelain"]),
  ).resolves.toMatchObject({ stdout: "" });
  await expect(
    readFile(join(repo, ".gitignore"), "utf8"),
  ).resolves.not.toContain(".spfx-copilot");
});

test.each(["tracked", "untracked"])(
  "rejects %s symlinks in the artifact directory",
  async (state) => {
    const repo = await cleanCorpusCopy("webpart-only-good");
    const sentinel = join(await temporaryDirectory(), "outside.txt");
    await writeFile(sentinel, "keep this file unchanged");
    const artifactDirectory = join(repo, ".spfx-copilot");
    await mkdir(artifactDirectory);
    await symlink(sentinel, join(artifactDirectory, "detect.json"));
    if (state === "tracked") {
      await commitChanges(repo, "add artifact symlink");
    }

    await expect(detectProject({ repo })).rejects.toThrow(
      "must not contain tracked files or symbolic links",
    );
    await expect(readFile(sentinel, "utf8")).resolves.toBe(
      "keep this file unchanged",
    );
  },
);

test("accepts an SPFx project in a clean subfolder when the parent has unrelated changes", async () => {
  const root = await temporaryDirectory();
  const gitRoot = join(root, "repo");
  const project = join(gitRoot, "spfx");
  await mkdir(project, { recursive: true });
  await cp(new URL("webpart-only-good/", corpusRoot), project, {
    recursive: true,
  });
  await initializeGit(gitRoot);
  await writeFile(join(gitRoot, "outside.txt"), "unrelated untracked file");
  await expect(detectProject({ repo: project })).resolves.toMatchObject({
    selectedWebpart: "PersonalLinksWebPart",
  });

  await writeFile(join(project, "inside.txt"), "untracked project file");
  await expect(detectProject({ repo: project })).rejects.toThrow(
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

test("uses package.json SPFx version before .yo-rc.json and checks it before webpart selection", async () => {
  const repo = await cleanCorpusCopy("too-old");
  const packagePath = join(repo, "package.json");
  const packageJson = JSON.parse(await readFile(packagePath, "utf8")) as {
    dependencies: Record<string, string>;
  };
  packageJson.dependencies["@microsoft/sp-core-library"] = "1.24.2";
  packageJson.dependencies.react = "18.3.1";
  await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
  await commitChanges(repo, "use package SPFx version");
  await expect(detectProject({ repo })).resolves.toMatchObject({
    spfxVersion: "1.24.2",
    selectedWebpart: "LegacyTasksWebPart",
  });

  const metadataFallback = await cleanCorpusCopy("webpart-only-good");
  const fallbackPackagePath = join(metadataFallback, "package.json");
  const fallbackPackage = JSON.parse(
    await readFile(fallbackPackagePath, "utf8"),
  ) as { dependencies: Record<string, string> };
  delete fallbackPackage.dependencies["@microsoft/sp-core-library"];
  await writeFile(
    fallbackPackagePath,
    `${JSON.stringify(fallbackPackage, null, 2)}\n`,
  );
  await commitChanges(metadataFallback, "use metadata SPFx version fallback");
  await expect(
    detectProject({ repo: metadataFallback }),
  ).resolves.toMatchObject({ spfxVersion: "1.24.2" });

  const multi = await cleanCorpusCopy("multi-webpart");
  const multiPackagePath = join(multi, "package.json");
  const multiPackage = JSON.parse(await readFile(multiPackagePath, "utf8")) as {
    dependencies: Record<string, string>;
  };
  multiPackage.dependencies["@microsoft/sp-core-library"] = "1.21.0";
  await writeFile(
    multiPackagePath,
    `${JSON.stringify(multiPackage, null, 2)}\n`,
  );
  const yoPath = join(multi, ".yo-rc.json");
  const yo = JSON.parse(await readFile(yoPath, "utf8")) as {
    "@microsoft/generator-sharepoint": { version: string };
  };
  yo["@microsoft/generator-sharepoint"].version = "1.21.0";
  await writeFile(yoPath, `${JSON.stringify(yo, null, 2)}\n`);
  await commitChanges(multi, "set old SPFx versions");
  await expect(detectProject({ repo: multi })).rejects.toThrow(
    "Upgrade SPFx before continuing",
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

  delete packageJson.dependencies["@pnp/sp"];
  packageJson.dependencies["@pnp/graph"] = "3.28.0";
  await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
  await commitChanges(repo, "use PnP Graph dependency");
  expect((await detectProject({ repo })).pnpjsVersion).toBe("3.28.0");

  delete packageJson.dependencies["@pnp/graph"];
  packageJson.dependencies["@pnp/core"] = "3.28.0";
  await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`);
  await commitChanges(repo, "use PnP core dependency");
  expect((await detectProject({ repo })).pnpjsVersion).toBe("3.28.0");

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
