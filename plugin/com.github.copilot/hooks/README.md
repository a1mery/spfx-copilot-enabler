# Branch guard hook

The `preToolUse` hook blocks file-edit tools unless the repository is on a
`copilot/` branch. Writes whose targets are all inside `.spfx-copilot/` are
allowed on any branch so analysis artifacts can be saved.

## Manual test

1. Install or enable the plugin in VS Code and open a test Git repository.
2. On `main` (or another branch not starting with `copilot/`), ask the agent to
   create or edit a file outside `.spfx-copilot/`. Confirm the edit is refused
   and the message explains the branch requirement.
3. On the same branch, ask the agent to write a file under `.spfx-copilot/`.
   Confirm it succeeds.
4. Switch to a `copilot/test` branch and ask the agent to edit a file outside
   `.spfx-copilot/`. Confirm it succeeds.
5. Run `npm test -- scripts/branch-guard.test.mjs` to exercise the
   decision logic without changing a repository.
