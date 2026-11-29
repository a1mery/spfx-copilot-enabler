import { execFileSync } from "node:child_process";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const EDIT_TOOLS = new Set([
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
const PATH_KEYS = new Set([
  "file",
  "filePath",
  "file_path",
  "filename",
  "path",
  "targetPath",
]);

function isEditTool(toolName) {
  return EDIT_TOOLS.has(toolName);
}

function collectPaths(toolArgs) {
  if (!toolArgs || typeof toolArgs !== "object") return [];

  const paths = [];
  for (const [key, value] of Object.entries(toolArgs)) {
    if (PATH_KEYS.has(key) && typeof value === "string") {
      paths.push(value);
    } else if (key === "files" && Array.isArray(value)) {
      for (const file of value) {
        if (typeof file === "string") paths.push(file);
        else if (file && typeof file === "object") {
          for (const [fileKey, fileValue] of Object.entries(file)) {
            if (PATH_KEYS.has(fileKey) && typeof fileValue === "string") {
              paths.push(fileValue);
            }
          }
        }
      }
    } else if (
      (key === "input" || key === "patch") &&
      typeof value === "string"
    ) {
      for (const match of value.matchAll(
        /^\*\*\* (?:Update|Add|Delete|Move to) File:\s*(.+?)\s*$/gm,
      )) {
        paths.push(match[1]);
      }
    }
  }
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

  const paths = collectPaths(toolArgs);
  if (paths.length > 0 && paths.every((path) => isArtifactPath(path, cwd))) {
    return null;
  }

  const branchName = branch || "detached HEAD";
  const reason =
    paths.length === 0
      ? "The edit target could not be verified as being under .spfx-copilot/."
      : `The current branch "${branchName}" does not start with "copilot/".`;
  return {
    permissionDecision: "deny",
    permissionDecisionReason: `${reason} File edits are allowed only on a copilot/<name> branch, except for .spfx-copilot/ analysis artifacts.`,
  };
}

async function main() {
  let event;
  try {
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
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

  const cwd =
    typeof event.cwd === "string" && isAbsolute(event.cwd)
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
    toolName: event.toolName,
    toolArgs: event.toolArgs,
    branch,
    cwd,
  });
  console.log(JSON.stringify(decision ?? {}));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
