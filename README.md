# spfx-copilot-enabler

Adds a Copilot UX component to an existing SPFx webpart. See
[the specification](docs/SPEC.md) and [project conventions](AGENTS.md).

## Development

Use Node 22:

```sh
npm ci
npm test
npm run lint
npm run build
npm run bundle
npm run bundle:check
```

- `packages/core/`: strict TypeScript ESM library, one source folder per step.
- `plugin/`: installable Agent Plugins 1.0 skeleton, portable skills and Copilot agents.
- `schemas/`: versioned JSON Schemas for step artifacts.
- `corpus/`: test fixtures and expected outputs.

`npm run bundle` discovers `packages/core/src/<step>/cli.ts` and produces
self-contained Node 22 scripts in `plugin/skills/<skill>/scripts/<step>.mjs`.
The step-to-skill mapping lives in `scripts/bundle.mjs`; unmapped steps fail
the build. No steps or skills are implemented yet, so an empty bundle build succeeds.
Generated scripts need no package installation or network access at runtime.

PR CI checks lint, tests, library compilation, and bundles. It fails for changed,
missing, or obsolete committed bundles. To refresh bundles after source changes,
run the **Update bundles** workflow on the PR branch; CI commits the generated
files and explicitly dispatches CI for the updated branch (bot pushes do not
trigger PR workflows). Do not edit bundles by hand. This workflow requires
repository permissions to write contents and dispatch Actions, and is intended
for branches in this repository. Dispatch workflows become available once they
are merged into the default branch.
