---
name: spfx-copilot-adapter
description: Generate the Copilot component and declarative agent from an approved plan.
---

# Generate the Copilot component and agent

Resolve this skill directory from the active installation: the plugin host
provides its installed `skills/spfx-copilot-adapter` folder, or the fallback is
`.github/skills/spfx-copilot-adapter` in the user's repository. Set the command
working directory to that folder; script paths below are relative to it, never
to the target project.

After a successful baseline on the current branch and shared UX extraction,
generate the component scaffold:

```sh
node scripts/generate.mjs --repo <project-path> --out <artifact-dir>
```

The generator requires an approved plan and a shared `<Name>App`. It refuses
to overwrite an existing component and rejects unsupported tool schemas and
host-derived mappings rather than guessing. The scaffold's `createServices()`
intentionally throws until completed. Read the selected webpart adapter in
`src/webparts/<name>/<Name>WebPart.ts` and reproduce its shared app service and
callback construction using the Copilot component's context. Follow
`corpus/already-dual/src/copilotComponents/personalLinks/` as a reference.
Check the generated prop mappings against the shared app, supply any
project-specific size and model-context callbacks, and ensure the host theme
is applied using the app's theme provider. Bind any new tool inputs not covered
by the webpart property mappings to the appropriate shared app props. If the
generator reports added dependencies, install them and update the lockfile.

After completing the component, generate the declarative agent:

```sh
node scripts/declarative-agent.mjs --repo <project-path> --out <artifact-dir>
```

The declarative-agent step verifies that the plan is approved, its tool names
match the component manifest, and the approved plan contains complete
`agent.publisher` metadata. `plan init` pre-fills publisher values from
`config/package-solution.json` when available; review and complete them in
`plan.json` before validation. The generator reads publisher metadata only
from the approved plan and does not modify `config/package-solution.json`. It
generates `copilot/declarativeAgent.json`,
`copilot/ai-plugin.json`, `copilot/instruction.txt`, `copilot/manifest.json`,
and `config/copilot-agent.json`. It removes only the Teams hosts listed in
`plan.json` from the selected webpart manifest.

The approved plan's `agent` object supplies the display name, descriptions,
conversation starters, and contact email. Replace the `contactEmail` placeholder
created by `plan init` before validating the plan. Tool descriptions are used
only in the plugin's `description_for_model`.

After completing `createServices()` and generating the agent, build and test
the project. Once the build passes, commit `feat: add Copilot UX component`
without staging `.spfx-copilot/`:

```sh
git add -A -- . ':(exclude).spfx-copilot/**' && git commit -m "feat: add Copilot UX component"
```
