---
name: spfx-analyze
description: Detect an SPFx project and analyze one selected webpart.
---

# Detect and analyze

Resolve this skill directory from the active installation: the plugin host
provides its installed `skills/spfx-analyze` folder, or the fallback is
`.github/skills/spfx-analyze` in the user's repository. Set the command working
directory to that folder; script paths below are relative to it, never to the
target project.

Run detect first. If the project has multiple webparts, ask the user which
single webpart to target and rerun detect with its alias:

```sh
node scripts/detect.mjs --repo <project-path> --out <artifact-dir> [--webpart <alias>]
```

Then analyze the selected webpart:

```sh
node scripts/analyze.mjs --repo <project-path> --out <artifact-dir> --webpart <alias>
```

The scripts write schema-validated `detect.json` and `analysis.json`. Stop when
detection reports an unsupported project or an existing Copilot component for
the selected webpart. Use the artifacts as the source of truth; do not
re-derive facts already recorded there.
