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
    await execFile("git", [
      "-C",
      repo,
      "mv",
      "old-shared.txt",
      "shared.txt",
    ]);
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
    expect(markdown).toContain("API access");
    expect(markdown).toContain("Install the Copilot agent");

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
