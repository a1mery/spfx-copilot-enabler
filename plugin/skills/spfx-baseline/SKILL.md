---
name: spfx-baseline
description: Create the approved webpart branch and run the project's baseline build and tests.
---

# Baseline build

Resolve this skill directory from the active installation: the plugin host
provides its installed `skills/spfx-baseline` folder, or the fallback is
`.github/skills/spfx-baseline` in the user's repository. Set the command
working directory to that folder; script paths below are relative to it, never
to the target project.

Run only after plan approval:

```sh
node scripts/baseline.mjs --repo <project-path> --out <artifact-dir> --webpart <webpart-alias>
```

The baseline validates the approved plan, checks project-local dependencies and
a clean working tree, creates `copilot/<kebab-alias>`, and runs the existing
build and tests before source changes. Do not edit or create the branch
yourself. If the baseline fails, stop before extraction and report the failure.
Later stages must use the same branch and must reject a plan changed since its
approval.
