---
name: spfx-plan
description: Create, validate, and approve the SPFx Copilot implementation plan.
---

# Plan and approve

Resolve this skill directory from the active installation: the plugin host
provides its installed `skills/spfx-plan` folder, or the fallback is
`.github/skills/spfx-plan` in the user's repository. Set the command working
directory to that folder; script paths below are relative to it, never to the
target project.

1. Initialize `plan.json` from the reviewed triage and preceding artifacts:

   ```sh
   node scripts/plan.mjs init --repo <repo-path> --out <artifact-dir>
   ```

2. Review and edit `plan.json`. Complete the tool descriptions and schemas,
   property mappings, display-mode mapping, agent metadata and instructions,
   and files to move. Set `agent.displayName`, `shortDescription` (up to 100
   characters), `fullDescription`, and 2–4 `conversationStarters` phrased as
   real user requests. State in `agentInstructions` what the agent cannot do.
   Publisher metadata (`agent.publisher` and `agent.contactEmail`) is optional.
   Ask the user for publisher metadata and contact email; if they do not
   provide them, leave those fields empty. The generator uses placeholders and
   warns when they are missing. Never invent these details. Tool descriptions
   are used only for
   `description_for_model`. Keep every selected Teams host in
   `teamsHostsToRemove`; the final approval confirms those removals. For a
   `Don't add` verdict, add an explicit `override.reason` before proceeding.
3. Validate the plan before asking for approval:

   ```sh
   node scripts/plan.mjs validate --repo <repo-path> --out <artifact-dir>
   ```

   Validation checks the schema, unique tool names, complete property mapping,
   tool input schemas, selected Teams hosts, and the override requirement. Do
   not proceed when validation fails.

4. After the user explicitly approves the reviewed plan, record the approver:

   ```sh
   node scripts/plan.mjs approve --repo <repo-path> --out <artifact-dir> --by "<approver identity>"
   ```

   Approval revalidates the plan and records the approver and timestamp. Later
   code stages require this approved plan.
