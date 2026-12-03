---
name: spfx-triage
description: Score an SPFx webpart and review proposed Copilot tools and property mappings.
---

# Triage an SPFx webpart

Resolve this skill directory from the active installation: the plugin host
provides its installed `skills/spfx-triage` folder, or the fallback is
`.github/skills/spfx-triage` in the user's repository. Set the command working
directory to that folder; script paths below are relative to it, never to the
target project.

1. Run the deterministic rubric against the repository and artifact directory:

   ```sh
   node scripts/triage.mjs --repo <repo-path> --out <artifact-dir>
   ```

   This reads `analysis.json` from the artifact directory and writes the initial
   `triage.json`.

2. Ask the read-only `triage-reviewer` agent to review `analysis.json`,
   `triage.json`, and the main component identified by `analysis.json`'s
   `uxFiles` entry with role `component`.
3. Apply the reviewer's returned triage JSON to `triage.json`. Preserve all
   rubric reasons and signals exactly. The reviewer may adjust the score by at
   most 15 points in either direction and must provide a written reason with
   file-and-line evidence.
4. Validate the reviewed artifact before proceeding:

   ```sh
   node scripts/validate-triage.mjs --repo <repo-path> --out <artifact-dir>
   ```

   The validator checks the artifact schema, score adjustment, immutable rubric
   signals, verdict consistency, the verdict-specific tool proposal rules, and
   complete property mapping. Do not proceed if validation fails.

## Copilot UX tools

A Copilot UX component tool renders the shared UI; it is not an action or API
call. Prefer one tool per webpart. Never propose create, save, update, delete,
or remove tools: mutations happen in the UI when the user clicks. The tool
description must say when to render the component and when not to use it.

Example: the upstream personal-links proposal is one `showPersonalLinks` tool
with an empty input schema. The user searches, adds, edits, reorders, and
deletes links in the rendered UI; there are no separate action tools.

## Property mapping

Map every property from `analysis.json` exactly once and cite evidence from the
component or webpart source. A property may be `toolInput` only when the shared
app already has a matching prop and a user could plausibly say its value in
conversation. Do not expose internal IDs, GUIDs, or environment names as tool
inputs. Otherwise use `hostDerived`, `sharedDefault`, or `webpartOnly`.

## Reference plans

Use these approved end-to-end plans as reference examples:

- [Personal Links](../../../corpus/webpart-only-good/e2e/plan.json): one
  no-input UX tool and UI-mediated mutations.
- [My Approvals](../../../corpus/realistic-my-approvals/e2e/plan.json):
  environment selection stays out of tool inputs.

## Agent text

Write user-facing, component-specific metadata: a `displayName` with spaces, a
`shortDescription` that states the user benefit (at most 100 characters), and
2–4 conversation starters phrased as real user requests. Instructions must
state what the agent cannot do. Never invent contact email or publisher
details, or use a third party's details; leave those fields for the user.
