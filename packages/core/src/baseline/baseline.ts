import { execFile as execFileCallback, spawn } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { BaselineArtifact } from "../artifact-types/baseline.js";
import { assertPlanApprovalHash } from "../plan/plan.js";
import { validateBaseline, validatePlan } from "../schemas.js";

const execFile = promisify(execFileCallback);

interface BaselineOptions {
  repo: string;
  out: string;
  webpart: string;
}

interface CommandResult {
  exitCode: number;
  output: string;
  fullOutput: string;
}

interface TestSummary {
  count: number;
  status?: "passed" | "failed";
}

function branchForWebpart(webpart: string): string {
  const name = webpart
    .replace(/WebPart$/, "")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  if (!name) {
    throw new Error(
      "Provide a webpart alias that produces a valid branch name.",
    );
  }
  return `copilot/${name}`;
}

async function git(repo: string, args: string[]): Promise<string> {
  const { stdout } = await execFile("git", ["-C", repo, ...args], {
    encoding: "utf8",
  });
  return stdout;
}

function last200Lines(output: string): string {
  const lines = output.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-200).join("\n");
}

function runCommand(
  command: string,
  args: string[],
  cwd: string,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let spawnError: Error | undefined;
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on("error", (error) => {
      spawnError = error;
    });
    child.on("close", (code) => {
      if (spawnError) output += `${spawnError.message}\n`;
      resolve({
        exitCode: code ?? (spawnError ? 127 : 1),
        output: last200Lines(output),
        fullOutput: output,
      });
    });
  });
}

function summarizeTests(output: string): TestSummary {
  const lines = output.split(/\r?\n/).reverse();
  for (const line of lines) {
    const jest = line.match(/\bTests:\s*(.*?)\s*([\d,]+)\s+total\b/i);
    if (jest) {
      return {
        count: Number(jest[2]?.replaceAll(",", "")),
        status: /\b[\d,]+\s+failed\b/i.test(jest[1] ?? "")
          ? "failed"
          : "passed",
      };
    }

    const vitest = line.match(/\bTests?\s+(.+?)\s+\(([\d,]+)\)/i);
    if (vitest) {
      return {
        count: Number(vitest[2]?.replaceAll(",", "")),
        status: /\b[\d,]+\s+failed\b/i.test(vitest[1] ?? "")
          ? "failed"
          : "passed",
      };
    }
  }

  const heft = output.match(
    /^\s*(?:\[[^\]]+\]\s*)?Tests finished:\s*([\s\S]*?)^\s*(?:\[[^\]]+\]\s*)?Total:\s*([\d,]+)/im,
  );
  if (heft) {
    const failures =
      heft[1]?.match(/^\s*(?:\[[^\]]+\]\s*)?Failures:\s*([\d,]+)/im)?.[1] ??
      "0";
    return {
      count: Number(heft[2]?.replaceAll(",", "")),
      status: Number(failures.replaceAll(",", "")) > 0 ? "failed" : "passed",
    };
  }

  const mochaPassing = output.match(/^\s*(\d+)\s+passing\b/gim);
  const mochaFailing = output.match(/^\s*(\d+)\s+failing\b/gim);
  const mochaPending = output.match(/^\s*(\d+)\s+pending\b/gim);
  if (mochaPassing || mochaFailing || mochaPending) {
    const total = [
      ...(mochaPassing ?? []),
      ...(mochaFailing ?? []),
      ...(mochaPending ?? []),
    ].reduce(
      (count, result) => count + Number(result.match(/\d+/)?.[0] ?? 0),
      0,
    );
    return {
      count: total,
      status: mochaFailing ? "failed" : "passed",
    };
  }

  return { count: 0 };
}

function hasTestsInBuild(buildScript: string): boolean {
  return /\bheft\s+test\b|\bnpm\s+test\b|\b(?:pnpm|yarn)\s+test\b/i.test(
    buildScript,
  );
}

export async function runBaseline({
  repo,
  out,
  webpart,
}: BaselineOptions): Promise<BaselineArtifact> {
  if (!webpart || webpart.includes("/") || webpart.includes("\\")) {
    throw new Error("Provide a valid webpart alias without path separators.");
  }

  const project = resolve(repo);
  const output = resolve(out);
  const plan: unknown = JSON.parse(
    await readFile(join(output, "plan.json"), "utf8"),
  );
  if (!validatePlan(plan)) {
    throw new Error("Input plan artifact does not match its schema.");
  }
  if (!plan.approved || plan.webpart !== webpart) {
    throw new Error(
      "Baseline requires an approved plan for the requested webpart.",
    );
  }
  assertPlanApprovalHash(plan);

  try {
    await access(join(project, "node_modules"));
  } catch {
    throw new Error("Install dependencies first (npm ci)");
  }

  const packageJson = JSON.parse(
    await readFile(join(project, "package.json"), "utf8"),
  ) as { scripts?: Record<string, string> };
  const scripts = packageJson.scripts ?? {};
  const branch = branchForWebpart(webpart);
  const root = (await git(project, ["rev-parse", "--show-toplevel"])).trim();
  await git(root, ["check-ref-format", "--branch", branch]);

  const trackedStatus = await git(root, [
    "status",
    "--porcelain",
    "--untracked-files=no",
  ]);
  const status = await git(root, [
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--",
    ".",
    ":(exclude).spfx-copilot/**",
  ]);
  if (trackedStatus.length > 0 || status.length > 0) {
    throw new Error(
      "The git working tree is dirty. Commit or discard changes first.",
    );
  }

  const branches = await git(root, [
    "for-each-ref",
    "--format=%(refname:short)",
    "refs/heads",
    "refs/remotes",
  ]);
  if (
    branches
      .split(/\r?\n/)
      .some(
        (existing) => existing === branch || existing.endsWith(`/${branch}`),
      )
  ) {
    throw new Error(`Branch already exists: ${branch}`);
  }

  const originalBranch = (
    await git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
  ).trim();
  if (originalBranch === "HEAD") {
    throw new Error("Baseline requires a named current branch.");
  }

  const baseCommit = (
    await git(root, ["rev-parse", "--verify", "HEAD"])
  ).trim();
  await git(root, ["switch", "-c", branch]);

  const buildCommand = scripts.build ? "npm" : "npx";
  const buildArgs = scripts.build ? ["run", "build"] : ["heft", "build"];
  const buildRun = await runCommand(buildCommand, buildArgs, project);
  const build = {
    status: buildRun.exitCode === 0 ? ("passed" as const) : ("failed" as const),
    exitCode: buildRun.exitCode,
    output: buildRun.output,
  };
  const buildRunsTests = hasTestsInBuild(scripts.build ?? "");

  let tests: BaselineArtifact["tests"] = {
    status: "not-run",
    exitCode: null,
    count: 0,
    output: "",
  };
  if (buildRun.exitCode === 0 && scripts.test && !buildRunsTests) {
    const testRun = await runCommand("npm", ["test"], project);
    tests = {
      status: testRun.exitCode === 0 ? "passed" : "failed",
      exitCode: testRun.exitCode,
      count: summarizeTests(testRun.fullOutput).count,
      output: testRun.output,
    };
  } else if (buildRunsTests) {
    const summary = summarizeTests(buildRun.fullOutput);
    tests = {
      status:
        summary.status ?? (buildRun.exitCode === 0 ? "passed" : "not-run"),
      exitCode: summary.status
        ? summary.status === "passed"
          ? 0
          : buildRun.exitCode
        : null,
      count: summary.count,
      output: buildRun.output,
    };
  }

  await git(root, ["reset", "--hard", "HEAD"]);
  await git(root, ["clean", "-fd", "-e", "/.spfx-copilot/"]);

  const artifact: BaselineArtifact = {
    schemaVersion: "1.0.0",
    webpart,
    branch,
    baseCommit,
    build,
    tests,
  };
  if (!validateBaseline(artifact)) {
    throw new Error("Baseline artifact does not match its schema.");
  }
  await mkdir(output, { recursive: true });
  await writeFile(
    join(output, "baseline.json"),
    `${JSON.stringify(artifact, null, 2)}\n`,
    "utf8",
  );

  if (build.status === "failed" || tests.status === "failed") {
    await git(root, ["switch", originalBranch]);
    await git(root, ["branch", "-D", branch]);
  }

  return artifact;
}
