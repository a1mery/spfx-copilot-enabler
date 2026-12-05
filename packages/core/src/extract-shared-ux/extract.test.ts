import { execFile as execFileCallback } from "node:child_process";
import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Project, SyntaxKind } from "ts-morph";
import { expect, test } from "vitest";
import type {
  AnalysisArtifact,
  Evidence,
  FileFinding,
} from "../artifact-types/analysis.js";
import type { PlanArtifact } from "../artifact-types/plan.js";
import { planApprovalHash } from "../plan/plan.js";
import { extractSharedUx } from "./extract.js";

const execFile = promisify(execFileCallback);
const evidence: [Evidence, ...Evidence[]] = [
  { file: "src/webparts/sample/SampleWebPart.tsx", startLine: 1, endLine: 1 },
];

function findings(): FileFinding[] {
  return [
    {
      path: "src/webparts/sample/components/SampleView.tsx",
      role: "component",
      evidence,
    },
    {
      path: "src/webparts/sample/models/SampleModel.ts",
      role: "model",
      evidence,
    },
    {
      path: "src/webparts/sample/services/SampleService.ts",
      role: "service",
      evidence,
    },
    {
      path: "src/webparts/sample/styles/SampleView.module.scss",
      role: "style",
      evidence,
    },
  ];
}

function artifacts(): { analysis: AnalysisArtifact; plan: PlanArtifact } {
  const uxFiles = findings();
  const analysis: AnalysisArtifact = {
    schemaVersion: "1.0.0",
    webpart: "sample",
    properties: [],
    dataAccess: [],
    apiPermissions: [],
    interactivity: [],
    hostCoupling: [],
    uxFiles,
    hostFiles: [
      {
        path: "src/webparts/sample/SampleWebPart.tsx",
        role: "webpart",
        evidence,
      },
    ],
    layeredComponents: [],
    metrics: {
      files: uxFiles.length,
      lines: 1,
      components: 1,
      thirdPartyDependencies: [],
    },
  };
  const plan: PlanArtifact = {
    schemaVersion: "1.0.0",
    webpart: "sample",
    verdict: "Add Copilot UX",
    tools: [
      {
        name: "getSample",
        description: "Retrieve sample information.",
        inputSchema: { type: "object", properties: {} },
        displayModes: ["inline"],
      },
    ],
    propertyMapping: [],
    displayModeMapping: { Compact: "Inline", Full: "Full screen" },
    agent: {
      displayName: "Sample",
      shortDescription: "A sample agent.",
      fullDescription: "A sample agent for the shared UX.",
      conversationStarters: [
        { title: "Show sample", text: "Show the sample information." },
      ],
      contactEmail: "owner@contoso.com",
      publisher: {
        name: "Contoso",
        websiteUrl: "https://contoso.com",
        privacyUrl: "https://contoso.com/privacy",
        termsOfUseUrl: "https://contoso.com/terms",
      },
    },
    agentInstructions: ["Preserve the current UX."],
    teamsHostsToRemove: [],
    filesToMoveToShared: uxFiles.map(({ path }) => path),
    approved: true,
    approvedBy: "test",
    approvedAt: "2026-01-01T00:00:00.000Z",
  };
  plan.approvalHash = planApprovalHash(plan);
  return { analysis, plan };
}

async function writeProject(repo: string): Promise<void> {
  const files: Record<string, string> = {
    "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx" } }),
    "src/webparts/sample/SampleWebPart.tsx": `
import { SampleView } from "./components/SampleView";
export function SampleWebPart(): JSX.Element {
  return <SampleView />;
}
`,
    "src/webparts/sample/components/SampleView.tsx": `
import * as React from "react";
import styles from "../styles/SampleView.module.scss";
import { SampleModel } from "../models/SampleModel";
import { SampleService } from "../services/SampleService";
export interface ISampleViewProps { mode: "compact" | "full"; }
export function SampleView(props: ISampleViewProps): React.ReactElement {
  return <div className={styles.root} data-mode={props.mode}>{SampleService(SampleModel)}</div>;
}
`,
    "src/webparts/sample/models/SampleModel.ts":
      "export const SampleModel = 'sample';\n",
    "src/webparts/sample/services/SampleService.ts":
      "export function SampleService(value: string): string { return value; }\n",
    "src/webparts/sample/styles/SampleView.module.scss":
      ".root { color: red; }\n",
  };
  for (const [path, content] of Object.entries(files)) {
    const file = join(repo, path);
    await mkdir(resolve(file, ".."), { recursive: true });
    await writeFile(file, content);
  }
  const { analysis, plan } = artifacts();
  const out = join(repo, "artifacts");
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "analysis.json"), JSON.stringify(analysis));
  await writeFile(join(out, "plan.json"), JSON.stringify(plan));
  await writeFile(
    join(out, "baseline.json"),
    JSON.stringify({
      schemaVersion: "1.0.0",
      webpart: "sample",
      branch: "copilot/sample",
      build: { status: "passed", exitCode: 0, output: "" },
      tests: { status: "passed", exitCode: 0, count: 1, output: "" },
    }),
  );
  await initializeGit(repo, "copilot/sample");
}

async function initializeGit(repo: string, branch: string): Promise<void> {
  await execFile("git", ["init", "--quiet", "--initial-branch=main", repo]);
  await execFile("git", [
    "-C",
    repo,
    "config",
    "user.name",
    "Extraction tests",
  ]);
  await execFile("git", [
    "-C",
    repo,
    "config",
    "user.email",
    "extraction-tests@example.invalid",
  ]);
  await execFile("git", ["-C", repo, "add", "-A"]);
  await execFile("git", ["-C", repo, "commit", "--quiet", "-m", "fixture"]);
  await execFile("git", ["-C", repo, "switch", "--quiet", "-c", branch]);
}

test("moves approved UX files, rewrites imports, and creates a mode-aware shared app", async () => {
  const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
  try {
    await writeProject(repo);
    const result = await extractSharedUx({
      repo,
      out: join(repo, "artifacts"),
    });

    expect(result).toEqual({
      movedFiles: [
        "src/shared/components/SampleView.tsx",
        "src/shared/models/SampleModel.ts",
        "src/shared/services/SampleService.ts",
        "src/shared/components/SampleView.module.scss",
      ],
      appFile: "src/shared/components/SampleApp.tsx",
    });
    const app = await readFile(join(repo, result.appFile), "utf8");
    const view = await readFile(
      join(repo, "src/shared/components/SampleView.tsx"),
      "utf8",
    );
    const webpart = await readFile(
      join(repo, "src/webparts/sample/SampleWebPart.tsx"),
      "utf8",
    );
    expect(app).toContain('mode: "compact" | "full"');
    expect(app).toContain("<SharedRoot {...props} />");
    const wrapper = new Project({
      useInMemoryFileSystem: true,
    }).createSourceFile("SampleApp.tsx", app);
    expect(wrapper.getDescendantsOfKind(SyntaxKind.AsExpression)).toHaveLength(
      0,
    );
    expect(
      wrapper.getDescendantsOfKind(SyntaxKind.TypeAssertionExpression),
    ).toHaveLength(0);
    expect(view).toContain('from "../models/SampleModel"');
    expect(view).toContain('from "../services/SampleService"');
    expect(view).toContain('from "./SampleView.module.scss"');
    expect(webpart).toContain('from "../../shared/components/SampleView"');
    const repeated = await extractSharedUx({
      repo,
      out: join(repo, "artifacts"),
    });
    expect(repeated).toEqual(result);
    await expect(
      readFile(
        join(repo, "src/webparts/sample/components/SampleView.tsx"),
        "utf8",
      ),
    ).rejects.toThrow();
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("rejects an unapproved plan without moving source files", async () => {
  const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
  try {
    await writeProject(repo);
    const planPath = join(repo, "artifacts/plan.json");
    const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
    plan.approved = false;
    delete plan.approvedBy;
    delete plan.approvedAt;
    await writeFile(planPath, JSON.stringify(plan));

    await expect(
      extractSharedUx({ repo, out: join(repo, "artifacts") }),
    ).rejects.toThrow("Approve the plan before extracting shared UX.");
    await expect(
      readFile(
        join(repo, "src/webparts/sample/components/SampleView.tsx"),
        "utf8",
      ),
    ).resolves.toContain("SampleView");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("rejects a plan changed since approval without moving source files", async () => {
  const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
  try {
    await writeProject(repo);
    const planPath = join(repo, "artifacts/plan.json");
    const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
    plan.agentInstructions = ["Changed after approval."];
    await writeFile(planPath, JSON.stringify(plan));

    await expect(
      extractSharedUx({ repo, out: join(repo, "artifacts") }),
    ).rejects.toThrow("Plan changed since approval");
    await expect(
      readFile(
        join(repo, "src/webparts/sample/components/SampleView.tsx"),
        "utf8",
      ),
    ).resolves.toContain("SampleView");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test.each([
  ["failed build", "failed", "copilot/sample", "sample"],
  ["different alias", "passed", "copilot/sample", "other"],
  ["different branch", "passed", "copilot/other", "sample"],
])(
  "requires a passed baseline for the same webpart and branch (%s)",
  async (_reason, buildStatus, branch, webpart) => {
    const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
    try {
      await writeProject(repo);
      const baselinePath = join(repo, "artifacts/baseline.json");
      const baseline = JSON.parse(await readFile(baselinePath, "utf8")) as {
        build: { status: string };
        branch: string;
        webpart: string;
      };
      baseline.build.status = buildStatus!;
      baseline.branch = branch!;
      baseline.webpart = webpart!;
      await writeFile(baselinePath, JSON.stringify(baseline));

      await expect(
        extractSharedUx({ repo, out: join(repo, "artifacts") }),
      ).rejects.toThrow(
        branch !== "copilot/sample"
          ? "does not match baseline branch"
          : "passed build baseline",
      );
      await expect(
        readFile(
          join(repo, "src/webparts/sample/components/SampleView.tsx"),
          "utf8",
        ),
      ).resolves.toContain("SampleView");
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  },
);

test("requires baseline.json before moving any UX files", async () => {
  const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
  try {
    await writeProject(repo);
    await rm(join(repo, "artifacts/baseline.json"));
    await expect(
      extractSharedUx({ repo, out: join(repo, "artifacts") }),
    ).rejects.toThrow();
    await expect(
      readFile(
        join(repo, "src/webparts/sample/components/SampleView.tsx"),
        "utf8",
      ),
    ).resolves.toContain("SampleView");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("rejects a conflicting shared app before moving any UX files", async () => {
  const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
  try {
    await writeProject(repo);
    const app = join(repo, "src/shared/components/SampleApp.tsx");
    await mkdir(resolve(app, ".."), { recursive: true });
    await writeFile(app, "export const unrelated = true;\n");

    await expect(
      extractSharedUx({ repo, out: join(repo, "artifacts") }),
    ).rejects.toThrow("Refusing to overwrite an existing shared app");
    await expect(
      readFile(
        join(repo, "src/webparts/sample/components/SampleView.tsx"),
        "utf8",
      ),
    ).resolves.toContain("SampleView");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("requires the approved move list to include the root component", async () => {
  const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
  try {
    await writeProject(repo);
    const planPath = join(repo, "artifacts/plan.json");
    const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
    plan.filesToMoveToShared = plan.filesToMoveToShared.filter(
      (path) => !path.endsWith("SampleView.tsx"),
    );
    plan.approvalHash = planApprovalHash(plan);
    await writeFile(planPath, JSON.stringify(plan));

    await expect(
      extractSharedUx({ repo, out: join(repo, "artifacts") }),
    ).rejects.toThrow("The approved plan must include the root UX component.");
    await expect(
      readFile(join(repo, "src/webparts/sample/models/SampleModel.ts"), "utf8"),
    ).resolves.toContain("SampleModel");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("forwards the mode prop without requiring the original root to declare it", async () => {
  const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
  try {
    await writeProject(repo);
    const viewPath = join(
      repo,
      "src/webparts/sample/components/SampleView.tsx",
    );
    const view = await readFile(viewPath, "utf8");
    await writeFile(
      viewPath,
      view
        .replace(
          'export interface ISampleViewProps { mode: "compact" | "full"; }',
          "export interface ISampleViewProps {}",
        )
        .replace("data-mode={props.mode}", ""),
    );

    await extractSharedUx({ repo, out: join(repo, "artifacts") });
    const appPath = join(repo, "src/shared/components/SampleApp.tsx");
    const app = await readFile(appPath, "utf8");
    expect(app).not.toMatch(/\bas\s+unknown\s+as\b/);
    expect(app).toContain("<SharedRoot {...props} />");
    await writeFile(
      appPath,
      app.replace(
        "return <SharedRoot",
        "const value = props as ITest;\n  return <SharedRoot",
      ),
    );
    await expect(
      extractSharedUx({ repo, out: join(repo, "artifacts") }),
    ).rejects.toThrow("wrapper must not contain type assertions");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("generates a correct relative import for an already-shared nested root", async () => {
  const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
  try {
    await writeProject(repo);
    const oldRoot = join(repo, "src/webparts/sample/components/SampleView.tsx");
    const nestedRoot = join(
      repo,
      "src/shared/components/nested/SampleView.tsx",
    );
    await mkdir(resolve(nestedRoot, ".."), { recursive: true });
    await rename(oldRoot, nestedRoot);
    const webpartPath = join(repo, "src/webparts/sample/SampleWebPart.tsx");
    const webpart = await readFile(webpartPath, "utf8");
    await writeFile(
      webpartPath,
      webpart.replace(
        '"./components/SampleView"',
        '"../../shared/components/nested/SampleView"',
      ),
    );

    const out = join(repo, "artifacts");
    const analysisPath = join(out, "analysis.json");
    const planPath = join(out, "plan.json");
    const analysis = JSON.parse(
      await readFile(analysisPath, "utf8"),
    ) as AnalysisArtifact;
    analysis.uxFiles[0]!.path = "src/shared/components/nested/SampleView.tsx";
    await writeFile(analysisPath, JSON.stringify(analysis));
    const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
    plan.filesToMoveToShared = [];
    plan.approvalHash = planApprovalHash(plan);
    await writeFile(planPath, JSON.stringify(plan));

    await extractSharedUx({ repo, out });
    const app = await readFile(
      join(repo, "src/shared/components/SampleApp.tsx"),
      "utf8",
    );
    expect(app).toContain(
      'import { SampleView as SharedRoot } from "./nested/SampleView";',
    );
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("rejects a root file that would collide with the generated app path", async () => {
  const repo = await mkdtemp(join(tmpdir(), "extract-shared-ux-"));
  try {
    await writeProject(repo);
    const rootPath = join(
      repo,
      "src/webparts/sample/components/SampleView.tsx",
    );
    const renamedRoot = join(
      repo,
      "src/webparts/sample/components/SampleApp.tsx",
    );
    await rename(rootPath, renamedRoot);
    const webpartPath = join(repo, "src/webparts/sample/SampleWebPart.tsx");
    const webpart = await readFile(webpartPath, "utf8");
    await writeFile(
      webpartPath,
      webpart.replace('"./components/SampleView"', '"./components/SampleApp"'),
    );
    const out = join(repo, "artifacts");
    const analysisPath = join(out, "analysis.json");
    const planPath = join(out, "plan.json");
    const analysis = JSON.parse(
      await readFile(analysisPath, "utf8"),
    ) as AnalysisArtifact;
    analysis.uxFiles[0]!.path = "src/webparts/sample/components/SampleApp.tsx";
    await writeFile(analysisPath, JSON.stringify(analysis));
    const plan = JSON.parse(await readFile(planPath, "utf8")) as PlanArtifact;
    plan.filesToMoveToShared = plan.filesToMoveToShared.map((path) =>
      path.endsWith("SampleView.tsx")
        ? "src/webparts/sample/components/SampleApp.tsx"
        : path,
    );
    plan.approvalHash = planApprovalHash(plan);
    await writeFile(planPath, JSON.stringify(plan));

    await expect(extractSharedUx({ repo, out })).rejects.toThrow(
      "The root UX component conflicts with the generated shared app",
    );
    await expect(readFile(renamedRoot, "utf8")).resolves.toContain(
      "SampleView",
    );
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("leaves the pre-shared personal-links corpus structure unchanged", async () => {
  const source = fileURLToPath(
    new URL("../../../../corpus/webpart-only-good/", import.meta.url),
  );
  const repo = await mkdtemp(join(tmpdir(), "extract-personal-links-"));
  try {
    await cp(join(source, "src"), join(repo, "src"), { recursive: true });
    const out = join(repo, "expected");
    await mkdir(out, { recursive: true });
    for (const artifact of ["analysis.json", "plan.json"]) {
      await cp(join(source, "expected", artifact), join(out, artifact));
    }
    await writeFile(
      join(out, "baseline.json"),
      JSON.stringify({
        schemaVersion: "1.0.0",
        webpart: "PersonalLinksWebPart",
        branch: "copilot/personal-links",
        build: { status: "passed", exitCode: 0, output: "" },
        tests: { status: "passed", exitCode: 0, count: 1, output: "" },
      }),
    );
    await initializeGit(repo, "copilot/personal-links");
    const appPath = join(repo, "src/shared/components/PersonalLinksApp.tsx");
    const webpartPath = join(
      repo,
      "src/webparts/personalLinks/PersonalLinksWebPart.ts",
    );
    const before = await Promise.all([
      readFile(appPath, "utf8"),
      readFile(webpartPath, "utf8"),
    ]);
    const result = await extractSharedUx({ repo, out });
    const after = await Promise.all([
      readFile(appPath, "utf8"),
      readFile(webpartPath, "utf8"),
    ]);

    expect(result).toEqual({
      movedFiles: [],
      appFile: "src/shared/components/PersonalLinksApp.tsx",
    });
    expect(after).toEqual(before);
    expect(after[0]).toContain("mode: PersonalLinksExperienceMode");
    expect(after[1]).toContain("PersonalLinksApp");
    expect(after[1]).toContain("onOpenLink");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
