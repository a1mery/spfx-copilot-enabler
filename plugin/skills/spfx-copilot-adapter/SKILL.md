---
name: spfx-copilot-adapter
description: Generate the declarative agent and update selected webpart hosts from an approved plan.
---

# Generate the Copilot agent

After the Copilot component manifest has been added, run the adapter against
the approved plan:

```sh
node plugin/skills/spfx-copilot-adapter/scripts/copilot-adapter.mjs \
  --repo <project-path> --out <artifact-dir>
```

The adapter verifies that the plan is approved and its tool names match the
component manifest. It generates `copilot/declarativeAgent.json`,
`copilot/ai-plugin.json`, `copilot/instruction.txt`, `copilot/manifest.json`,
and `config/copilot-agent.json`. It removes only the Teams hosts listed in
`plan.json` from the selected webpart manifest.
