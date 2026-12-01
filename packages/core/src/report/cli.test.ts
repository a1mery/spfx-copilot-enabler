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
    await execFile("git", ["init", "--quiet", repo]);
    await execFile("git", ["-C", repo, "config", "user.name", "Report test"]);
    await execFile("git", [
      "-C",
      repo,
      "config",
      "user.email",
      "report-test@example.invalid",
    ]);
    await writeFile(join(repo, "first.txt"), "first\n");
    await execFile("git", ["-C", repo, "add", "first.txt"]);
    await execFile("git", [
      "-C",
      repo,
      "commit",
      "--quiet",
      "-m",
      "refactor: extract UX",
    ]);
    await writeFile(join(repo, "second.txt"), "second\n");
    await execFile("git", ["-C", repo, "add", "second.txt"]);
    await execFile("git", [
      "-C",
      repo,
      "commit",
      "--quiet",
      "-m",
      "feat: add Copilot component",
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

    await generateReport(repo, output);

    const report: unknown = JSON.parse(
      await readFile(join(output, "report.json"), "utf8"),
    );
    const markdown = await readFile(join(output, "report.md"), "utf8");
    expect(validateReport(report)).toBe(true);
    expect(report).toMatchObject({
      status: "Failed at Analyze",
      branchDiffStat: expect.stringContaining("second.txt | 1 +"),
      commits: [
        { message: "feat: add Copilot component", files: ["second.txt"] },
        { message: "refactor: extract UX", files: ["first.txt"] },
      ],
    });
    expect(markdown).toContain("second.txt | 1 +");
    expect(markdown).toContain("App Catalog");
    expect(markdown).toContain("API access");
    expect(markdown).toContain("Install the Copilot agent");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
