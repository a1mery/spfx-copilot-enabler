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
Keep the generated `onInit()` error handling and render the Fluent error
`MessageBar` inside the same theme provider as the app. A service failure
must show the error text instead of rejecting initialization or leaving an
empty card.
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
match the component manifest, and publisher details do not block generation.
For each publisher field, the generator prefers the approved plan, then
`solution.developer` in `config/package-solution.json`, then a fallback.
Placeholders and an omitted contact email appear as report warnings, not
TODOs. Replace placeholders before publishing to your org app catalog.
The generator does not modify `config/package-solution.json`. It
generates `copilot/declarativeAgent.json`,
`copilot/ai-plugin.json`, `copilot/instruction.txt`, `copilot/manifest.json`,
and `config/copilot-agent.json`. It removes only the Teams hosts listed in
`plan.json` from the selected webpart manifest.

The approved plan's `agent` object supplies the display name, descriptions,
and conversation starters. Tool descriptions are used only in the plugin's
`description_for_model`.

After completing `createServices()` and generating the agent, build and test
the project. Once the build passes, commit `feat: add Copilot UX component`
without staging `.spfx-copilot/`:

```sh
git add -A -- . && git diff --cached --quiet -- .spfx-copilot/ && git commit -m "feat: add Copilot UX component"
```

If this command fails, run `git diff --cached --name-only -- .spfx-copilot/`; if it lists files, unstage them and stop.
