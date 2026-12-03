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

## Tool descriptions

Write each model-facing tool description with clear **Use when** and **Don't
use when** guidance. Explain the user intent that should select the tool and
when another tool or a normal response is preferable. Keep descriptions
specific to the component's data and actions.

## Property mapping reference: personal-links

Use the four categories below, following the personal-links example. Map every
property found in `analysis.json` exactly once and cite evidence from the
component or webpart source.

| Category        | Copilot treatment                                                 | personal-links example                                    |
| --------------- | ----------------------------------------------------------------- | --------------------------------------------------------- |
| `toolInput`     | Copilot fills it from the conversation through the tool schema    | None: its schema is empty                                 |
| `hostDerived`   | Read from host context; never configured by the user              | `experienceMode` → `hostContext.displayMode`              |
| `sharedDefault` | Do not pass it; the shared component's default applies            | `linksPerPage` → not passed; the shared app defaults to 6 |
| `webpartOnly`   | SharePoint-only behavior; do not pass it to the Copilot component | `demoMode` → not passed; Copilot always uses Graph        |

Use `toolInput` only when the property is needed to fulfill a user request and
belongs in the tool's input schema. Use `hostDerived` for display mode, theme,
or other host-provided values; use `sharedDefault` when the shared UX already
has the appropriate default; use `webpartOnly` for property-pane behavior that
does not apply in Copilot.
