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
   and files to move. Make agent text user-facing and specific: use a
   `displayName` with spaces, a `shortDescription` stating the user benefit
   (up to 100 characters), 2–4 conversation starters phrased as real user
   requests, and instructions that state what the agent cannot do. Supply a
   real `contactEmail` and publisher details yourself; never use a third
   party's details. Tool descriptions are used only for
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
