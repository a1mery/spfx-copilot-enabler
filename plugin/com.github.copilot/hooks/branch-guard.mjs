import { appendFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const EDIT_TOOL_NAMES = new Set([
  "apply_patch",
  "create",
  "createFile",
  "edit",
  "editFiles",
  "str_replace_editor",
  "write_file",
  "write",
  "Create",
  "Edit",
  "Write",
]);
const EDIT_TOOL_PATTERN =
  /edit|write|create|replace|patch|insert|delete|rename|move/i;
const PATH_KEYS = new Set([
  "file",
  "filePath",
  "file_path",
  "filename",
  "path",
  "targetPath",
]);

function isEditTool(toolName) {
  return (
    typeof toolName === "string" &&
    (EDIT_TOOL_NAMES.has(toolName) || EDIT_TOOL_PATTERN.test(toolName))
  );
}

function collectPaths(toolArgs) {
  if (!toolArgs || typeof toolArgs !== "object") return [];

  const paths = [];
  function visit(value) {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string") paths.push(item);
        else visit(item);
      }
      return;
    }

    for (const [key, child] of Object.entries(value)) {
      if (PATH_KEYS.has(key) && typeof child === "string") {
        paths.push(child);
      } else if (
        (key === "input" || key === "patch") &&
        typeof child === "string"
      ) {
        for (const match of child.matchAll(
          /^\*\*\* (?:Update|Add|Delete|Move to) File:\s*(.+?)\s*$/gm,
        )) {
          paths.push(match[1]);
        }
      } else {
        visit(child);
      }
    }
  }

  visit(toolArgs);
  return paths;
}

function isArtifactPath(path, cwd) {
  let target = path;
  if (target.startsWith("file://")) {
    try {
      target = fileURLToPath(target);
    } catch {
      return false;
    }
  }

  const absolutePath = resolve(cwd, target);
  const pathFromRoot = relative(resolve(cwd), absolutePath);
  return (
    pathFromRoot === ".spfx-copilot" ||
    pathFromRoot.startsWith(`.spfx-copilot${sep}`)
  );
}

export function decideBranchGuard({
  toolName,
  toolArgs,
  branch,
  cwd = process.cwd(),
}) {
  if (!isEditTool(toolName) || branch?.startsWith("copilot/")) return null;

  let parsedArgs = toolArgs;
  if (typeof toolArgs === "string") {
    try {
      parsedArgs = JSON.parse(toolArgs);
    } catch {
      parsedArgs = null;
    }
  }

  const paths = collectPaths(parsedArgs);
  if (paths.length > 0 && paths.every((path) => isArtifactPath(path, cwd))) {
    return null;
  }

  const branchName = branch || "detached HEAD";
  const reason = `The current branch "${branchName}" does not start with "copilot/".`;
  const targetReason =
    paths.length === 0
      ? " The edit target could not be verified as being under .spfx-copilot/."
      : "";
  return {
    permissionDecision: "deny",
    permissionDecisionReason: `${reason}${targetReason} File edits are allowed only on a copilot/<name> branch, except for .spfx-copilot/ analysis artifacts.`,
  };
}

async function main() {
  let input = "";
  try {
    for await (const chunk of process.stdin) input += chunk;
  } catch {
    console.log(
      JSON.stringify({
        permissionDecision: "deny",
        permissionDecisionReason:
          "The branch guard could not read the tool event, so the file edit was blocked.",
      }),
    );
    return;
  }

  if (process.env.SPFX_GUARD_LOG) {
    try {
      await appendFile(
        process.env.SPFX_GUARD_LOG,
        input.endsWith("\n") ? input : `${input}\n`,
      );
    } catch (error) {
      console.error(`Branch guard could not append its debug log: ${error}`);
    }
  }

  let event;
  try {
    event = JSON.parse(input);
  } catch {
    console.log(
      JSON.stringify({
        permissionDecision: "deny",
        permissionDecisionReason:
          "The branch guard could not read the tool event, so the file edit was blocked.",
      }),
    );
    return;
  }

  const toolName = event?.toolName ?? event?.tool_name;
  const toolArgs = event?.toolArgs ?? event?.tool_input;
  if (typeof toolName !== "string" || toolName.trim() === "") {
    console.log(
      JSON.stringify({
        permissionDecision: "deny",
        permissionDecisionReason:
          "The branch guard could not identify the tool name, so the file edit was blocked.",
      }),
    );
    return;
  }

  const cwd =
    typeof event?.cwd === "string" && isAbsolute(event.cwd)
      ? event.cwd
      : process.cwd();
  let branch = "";
  try {
    branch = execFileSync("git", ["branch", "--show-current"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    branch = "";
  }

  const decision = decideBranchGuard({
    toolName,
    toolArgs,
    branch,
    cwd,
  });
  console.log(JSON.stringify(decision ?? {}));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
