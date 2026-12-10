import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { validateReport } from "../schemas.js";
import { generateReport } from "./cli.js";

const execFile = promisify(execFileCallback);

test("writes reports for partial runs with commit and branch summaries", async () => {
  const root = await mkdtemp(join(tmpdir(), "spfx-report-"));
  const repo = join(root, "repo");
  const output = join(root, "artifacts");
  try {
    await mkdir(repo);
    await mkdir(output);
    await execFile("git", ["init", "--quiet", "--initial-branch=main", repo]);
    await execFile("git", ["-C", repo, "config", "user.name", "Report test"]);
    await execFile("git", [
      "-C",
      repo,
      "config",
      "user.email",
      "report-test@example.invalid",
    ]);
    await writeFile(join(repo, "base.txt"), "base\n");
    await writeFile(join(repo, "old-shared.txt"), "shared\n");
    await execFile("git", ["-C", repo, "add", "base.txt", "old-shared.txt"]);
    await execFile("git", ["-C", repo, "commit", "--quiet", "-m", "baseline"]);
    await execFile("git", ["-C", repo, "checkout", "-b", "copilot/sample"]);
    await execFile("git", ["-C", repo, "mv", "old-shared.txt", "shared.txt"]);
    await execFile("git", [
      "-C",
      repo,
      "commit",
      "--quiet",
      "-m",
      "refactor: extract shared UX",
    ]);
    await writeFile(join(repo, "component.txt"), "component\n");
    await execFile("git", ["-C", repo, "add", "component.txt"]);
    await execFile("git", [
      "-C",
      repo,
      "commit",
      "--quiet",
      "-m",
      "feat: add Copilot UX component",
    ]);
    await writeFile(join(repo, "docs.md"), "docs\n");
    await execFile("git", ["-C", repo, "add", "docs.md"]);
    await execFile("git", [
      "-C",
      repo,
      "commit",
      "--quiet",
      "-m",
      "docs: update instructions",
    ]);
    await writeFile(
      join(output, "detect.json"),
      `${JSON.stringify({
        schemaVersion: "1.0.0",
        project: "sample",
        spfxVersion: "1.24.2",
        reactVersion: "18.3.1",
        fluentUiVersion: null,
        pnpjsVersion: null,
        selectedWebpart: null,
        components: [],
        teamsHosts: [],
        copilotComponents: [],
      })}\n`,
    );
    await writeFile(
      join(output, "baseline.json"),
      `${JSON.stringify({
        schemaVersion: "1.0.0",
        webpart: "sample",
        branch: "copilot/sample",
        build: {
          status: "passed",
          exitCode: 0,
          output: "Baseline build passed.",
        },
        tests: {
          status: "passed",
          exitCode: 0,
          count: 12,
          output: "12 tests passed.",
        },
      })}\n`,
    );
    await writeFile(
      join(output, "final-build.json"),
      `${JSON.stringify({
        status: "passed",
        exitCode: 0,
        output: "Final build passed.",
      })}\n`,
    );
    await writeFile(
      join(output, "publisher-warnings.json"),
      JSON.stringify(["Publisher warning"]),
    );

    await generateReport(repo, output);

    const report: unknown = JSON.parse(
      await readFile(join(output, "report.json"), "utf8"),
    );
    const markdown = await readFile(join(output, "report.md"), "utf8");
    expect(validateReport(report)).toBe(true);
    expect(report).toMatchObject({
      status: "Failed at Analyze",
      buildStatus: "Passed",
      branchDiffStat: expect.stringContaining("docs.md"),
      commits: [
        {
          message: "feat: add Copilot UX component",
          files: ["A component.txt"],
        },
        {
          message: "refactor: extract shared UX",
          files: ["R100 old-shared.txt → shared.txt"],
        },
      ],
    });
    expect(markdown).toContain("docs.md");
    expect(markdown).toContain("App Catalog");
    expect(markdown).not.toContain("API access");
    expect(markdown).toContain("Install the Copilot agent");
    expect(markdown).toContain("Baseline commit missing");
    expect(markdown).toContain("use merge-base");
    expect(report).toMatchObject({
      warnings: ["Publisher warning", expect.stringContaining("merge-base")],
    });

    await writeFile(
      join(output, "final-build.json"),
      `${JSON.stringify({
        status: "passed",
        exitCode: 1,
        output: "Contradictory result.",
      })}\n`,
    );
    await expect(generateReport(repo, output)).rejects.toThrow(
      "Input final-build.json",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("uses the recorded non-main base commit, not a guessed merge-base", async () => {
  const root = await mkdtemp(join(tmpdir(), "spfx-report-base-"));
  const repo = join(root, "repo");
  const output = join(root, "artifacts");
  try {
    await mkdir(repo);
    await mkdir(output);
    const git = (...args: string[]) => execFile("git", ["-C", repo, ...args]);
    await execFile("git", ["init", "--quiet", "--initial-branch=main", repo]);
    await git("config", "user.name", "Report test");
    await git("config", "user.email", "report-test@example.invalid");
    await writeFile(join(repo, "main.txt"), "main\n");
    await git("add", "main.txt");
    await git("commit", "--quiet", "-m", "initial");
    await git("switch", "-c", "release");
    await writeFile(join(repo, "release.txt"), "release\n");
    await git("add", "release.txt");
    await git(
      "commit",
      "--quiet",
      "-m",
      "refactor: extract shared UX from release",
    );
    const baseCommit = (await git("rev-parse", "HEAD")).stdout.trim();
    await git("switch", "-c", "copilot/sample");
    await writeFile(join(repo, "component.txt"), "component\n");
    await git("add", "component.txt");
    await git("commit", "--quiet", "-m", "feat: add Copilot UX component");
    const baseline = {
      schemaVersion: "1.0.0",
      webpart: "sample",
      branch: "copilot/sample",
      baseCommit,
      build: { status: "passed", exitCode: 0, output: "" },
      tests: { status: "not-run", exitCode: null, count: 0, output: "" },
    };
    await writeFile(join(output, "baseline.json"), JSON.stringify(baseline));
    await writeFile(
      join(output, "publisher-warnings.json"),
      JSON.stringify(["Publisher warning"]),
    );

    await generateReport(repo, output);
    const report = JSON.parse(
      await readFile(join(output, "report.json"), "utf8"),
    );
    expect(report.branchDiffStat).toContain("component.txt");
    expect(report.branchDiffStat).not.toContain("release.txt");
    expect(report.commits).toHaveLength(1);
    expect(report.commits[0].message).toContain("add Copilot UX component");
    expect(report.warnings).toEqual(["Publisher warning"]);
    expect(await readFile(join(output, "report.md"), "utf8")).not.toContain(
      "Baseline commit missing",
    );

    await writeFile(
      join(output, "baseline.json"),
      JSON.stringify({ ...baseline, baseCommit: "a".repeat(40) }),
    );
    await expect(generateReport(repo, output)).rejects.toThrow(
      "unavailable or not an ancestor",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("discloses the limited fallback when no merge-base can be found", async () => {
  const root = await mkdtemp(join(tmpdir(), "spfx-report-fallback-"));
  const repo = join(root, "repo");
  const output = join(root, "artifacts");
  try {
    await mkdir(repo);
    await mkdir(output);
    const git = (...args: string[]) => execFile("git", ["-C", repo, ...args]);
    await execFile("git", [
      "init",
      "--quiet",
      "--initial-branch=feature",
      repo,
    ]);
    await git("config", "user.name", "Report test");
    await git("config", "user.email", "report-test@example.invalid");
    for (let i = 0; i < 4; i++) {
      await writeFile(join(repo, `file${i}.txt`), `${i}\n`);
      await git("add", `file${i}.txt`);
      await git(
        "commit",
        "--quiet",
        "-m",
        i === 1 ? "refactor: extract shared UX" : `commit ${i}`,
      );
    }

    await generateReport(repo, output);
    const report = JSON.parse(
      await readFile(join(output, "report.json"), "utf8"),
    );
    expect(report.branchDiffStat).toContain("file2.txt");
    expect(report.branchDiffStat).not.toContain("file1.txt");
    expect(report.commits).toEqual([]);
    expect(report.warnings[0]).toContain("merge-base unavailable");
    expect(report.warnings[0]).toContain("last two commits");
    expect(await readFile(join(output, "report.md"), "utf8")).toContain(
      "merge-base unavailable",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each(["", "samples/app"])("checks feature %s", async (subfolder) => {
  const root = await mkdtemp(join(tmpdir(), "spfx-report-feature-"));
  const gitRoot = join(root, "repo");
  const repo = join(gitRoot, subfolder);
  const output = join(root, "artifacts");
  try {
    await mkdir(repo, { recursive: true });
    await mkdir(output);
    const git = (...args: string[]) => execFile("git", ["-C", repo, ...args]);
    await execFile("git", [
      "init",
      "--quiet",
      "--initial-branch=main",
      gitRoot,
    ]);
    await git("config", "user.name", "Report test");
    await git("config", "user.email", "report-test@example.invalid");
    await mkdir(join(repo, "config"));
    await writeFile(
      join(repo, "config/package-solution.json"),
      JSON.stringify({
        solution: {
          webApiPermissionRequests: [
            { resource: "Graph", scope: "Sites.Read.All" },
          ],
        },
      }),
    );
    await git("add", ".");
    await git("commit", "--quiet", "-m", "baseline");
    const baseCommit = (await git("rev-parse", "HEAD")).stdout.trim();
    await git("switch", "-c", "copilot/sample");
    await mkdir(join(repo, "src/shared/components"), { recursive: true });
    await writeFile(
      join(repo, "src/shared/components/Poll.tsx"),
      `
export { Poll } from "./Vote";
`,
    );
    await writeFile(
      join(repo, "src/shared/components/Vote.tsx"),
      `
import { IconButton } from "@fluentui/react";
import { getSite } from "../../webparts/myApprovals/services/HttpClientService";
export function Poll() {
  try { throw new Error(); } catch { window.alert("Vote failed"); }
  return <IconButton iconName="Add" title={getSite()} />;
}
`,
    );
    await mkdir(join(repo, "src/webparts/myApprovals/services"), {
      recursive: true,
    });

    await writeFile(
      join(repo, "src/webparts/myApprovals/services/HttpClientService.ts"),
      "export const getSite = () => context.pageContext.web.absoluteUrl;\n",
    );
    await writeFile(
      join(repo, "src/shared/components/Unrelated.tsx"),
      "window.prompt('unrelated');\n",
    );
    await git("add", ".");
    await git("commit", "--quiet", "-m", "refactor: extract shared UX");
    await mkdir(join(repo, "src/copilotComponents/poll"), {
      recursive: true,
    });
    await writeFile(
      join(repo, "src/copilotComponents/poll/Poll.tsx"),
      `
import { spfi, SPFx } from "@pnp/sp";
import { Poll } from "../../shared/components/Poll";
class Adapter { context: any; render() { const sp = spfi().using(SPFx(this.context)); return <Poll />; } }
`,
    );
    await writeFile(
      join(repo, "src/copilotComponents/poll/Poll.manifest.json"),
      "{}",
    );
    await writeFile(
      join(repo, "src/copilotComponents/poll/Unrelated.ts"),
      "window.confirm('unrelated');",
    );
    await git("add", ".");
    await git("commit", "--quiet", "-m", "feat: add Copilot UX component");
    await writeFile(
      join(repo, "src/shared/components/Vote.tsx"),
      "export const Poll = () => null;\n",
    );
    await writeFile(
      join(repo, "src/webparts/myApprovals/services/HttpClientService.ts"),
      "export const getSite = () => 'changed';\n",
    );
    await writeFile(
      join(repo, "config/package-solution.json"),
      JSON.stringify({ solution: {} }),
    );
    await git("add", ".");
    await git("commit", "--quiet", "-m", "later changes");
    await writeFile(
      join(repo, "src/copilotComponents/poll/Poll.tsx"),
      "uncommitted\n",
    );
    await writeFile(
      join(output, "baseline.json"),
      JSON.stringify({
        schemaVersion: "1.0.0",
        webpart: "sample",
        branch: "copilot/sample",
        baseCommit,
        build: { status: "passed", exitCode: 0, output: "" },
        tests: { status: "not-run", exitCode: null, count: 0, output: "" },
      }),
    );
    await writeFile(join(output, "todos.json"), "[]");
    await generateReport(repo, output);
    const report = JSON.parse(
      await readFile(join(output, "report.json"), "utf8"),
    );
    expect(report.status).toBe("Failed at Detect");
    expect(
      report.todos.map((todo: { check: string }) => todo.check).sort(),
    ).toEqual([
      "blocking-dialog",
      "dark-theme",
      "site-context",
      "site-context",
      "unregistered-icons",
    ]);
    expect(report.todos).toContainEqual(
      expect.objectContaining({
        file: "src/webparts/myApprovals/services/HttpClientService.ts",
        check: "site-context",
        source: "check",
      }),
    );
    expect(
      report.todos.every((todo: { source: string }) => todo.source === "check"),
    ).toBe(true);
    expect(
      report.todos.every(
        (todo: { file: string }) => !todo.file.includes("Unrelated"),
      ),
    ).toBe(true);
    expect(report.deploymentAndTestSteps.join(" ")).toContain(
      "Graph / Sites.Read.All",
    );
    const original = JSON.stringify(report.todos);
    await generateReport(repo, output);
    const repeated = JSON.parse(
      await readFile(join(output, "report.json"), "utf8"),
    );
    expect(JSON.stringify(repeated.todos)).toBe(original);
    const suppressed = report.todos[0];
    await writeFile(
      join(output, "todo-overrides.json"),
      JSON.stringify([
        {
          check: suppressed.check,
          file: suppressed.file,
          reason: "Accepted risk",
        },
      ]),
    );
    await generateReport(repo, output);
    const overridden = JSON.parse(
      await readFile(join(output, "report.json"), "utf8"),
    );
    expect(overridden.todos).toHaveLength(4);
    expect(overridden.overrides).toContainEqual({
      kind: "TODO check override",
      check: suppressed.check,
      file: suppressed.file,
      reason: "Accepted risk",
    });
    expect(await readFile(join(output, "report.md"), "utf8")).toContain(
      "Accepted risk",
    );
    await writeFile(
      join(output, "todo-overrides.json"),
      JSON.stringify([
        { check: suppressed.check, file: suppressed.file, reason: "  " },
      ]),
    );
    await expect(generateReport(repo, output)).rejects.toThrow(
      "todo-overrides.json",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fails when a feature changes Copilot files but scans no sources", async () => {
  const root = await mkdtemp(join(tmpdir(), "spfx-report-empty-"));
  const repo = join(root, "samples/app");
  const output = join(root, "artifacts");
  try {
    await mkdir(join(repo, "src/copilotComponents/poll"), { recursive: true });
    await execFile("git", ["init", "--quiet", "--initial-branch=main", root]);
    const git = (...args: string[]) => execFile("git", ["-C", repo, ...args]);
    await git("config", "user.name", "Report test");
    await git("config", "user.email", "report-test@example.invalid");
    await writeFile(join(repo, "base.txt"), "base\n");
    await git("add", ".");
    await git("commit", "--quiet", "-m", "baseline");
    await git("switch", "-c", "copilot/sample");
    await writeFile(
      join(repo, "src/copilotComponents/poll/Poll.manifest.json"),
      "{}",
    );
    await git("add", ".");
    await git("commit", "--quiet", "-m", "feat: add Copilot UX component");

    await expect(generateReport(repo, output)).rejects.toThrow(
      "Feature commit changed src/copilotComponents but no source files were scanned.",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
