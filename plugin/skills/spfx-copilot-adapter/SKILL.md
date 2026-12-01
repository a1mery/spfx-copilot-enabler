---
name: spfx-copilot-adapter
description: Generate the declarative agent and update selected webpart hosts from an approved plan.
---

# Generate the Copilot agent

After the Copilot component manifest has been added, run the adapter against
the approved plan:

```sh
node plugin/skills/spfx-copilot-adapter/scripts/declarative-agent.mjs \
  --repo <project-path> --out <artifact-dir>
```

The declarative-agent step verifies that the plan is approved, its tool names
match the component manifest, and `config/package-solution.json` contains
complete `solution.developer` metadata. It generates `copilot/declarativeAgent.json`,
`copilot/ai-plugin.json`, `copilot/instruction.txt`, `copilot/manifest.json`,
and `config/copilot-agent.json`. It removes only the Teams hosts listed in
`plan.json` from the selected webpart manifest.

The approved plan's `agent` object supplies the display name, descriptions,
conversation starters, and contact email. Replace the `contactEmail` placeholder
created by `plan init` before validating the plan. Tool descriptions are used
only in the plugin's `description_for_model`.
