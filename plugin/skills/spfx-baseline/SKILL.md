---
name: spfx-baseline
description: Create the approved webpart branch and run the project's baseline build and tests.
---

# Baseline build

Run only after plan approval:

```sh
node plugin/skills/spfx-baseline/scripts/baseline.mjs \
  --repo <project-path> --out <artifact-dir> --webpart <webpart-alias>
```

The baseline validates the approved plan, checks project-local dependencies and
a clean working tree, creates `copilot/<kebab-alias>`, and runs the existing
build and tests before source changes. Do not edit or create the branch
yourself. If the baseline fails, stop before extraction and report the failure.
Later stages must use the same branch and must reject a plan changed since its
approval.
