---
name: spfx-report
description: Generate the final human-readable and machine-readable workflow report.
---

# Generate the report

Resolve this skill directory from the active installation: the plugin host
provides its installed `skills/spfx-report` folder, or the fallback is
`.github/skills/spfx-report` in the user's repository. Set the command working
directory to that folder; script paths below are relative to it, never to the
target project.

After all attempted stages, ensure the artifact directory contains the
available workflow artifacts. Record the regression review in
`regression.json`, unresolved items beyond the deterministic Copilot checks as
`todos.json`, and the final build
after generation retries in `final-build.json` with `status`, `exitCode`, and
`output`. The TODO list must be an array, even when empty. Do not repeat or
contradict deterministic checks in agent TODOs. A check can only be dismissed
with an entry in `todo-overrides.json`: an array of objects containing `check`
(`dark-theme`, `blocking-dialog`, `site-context`, or `unregistered-icons`),
the finding's `file`, and a non-empty `reason`. Overrides appear in the report.

```sh
node scripts/report.mjs --repo <project-path> --out <artifact-dir>
```

The report uses the final build result, not just the baseline result. A failed
final build must produce a failed status rather than `Ready`. Never report a
passed regression review unless the read-only reviewer completed its
comparison. This workflow stops at the local build; tenant rendering is out
of scope.

List every file changed by each workflow commit with its `git diff
--name-status -M` status, preserving both old and new paths for renames (for
example, `R100 old/path → new/path`). If a stage changed
`config/package-solution.json`, call out that exact change in the report.
When the feature commit changes `src/shared/` or `src/webparts/`, report the
read-only regression review of the full baseline-to-final branch diff, not
only the extraction-stage review.
