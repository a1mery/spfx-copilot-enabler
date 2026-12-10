# Contributing

## Development setup

Use Node 22 and Git. From the repository root:

```sh
npm ci
npm test
npm run lint
npm run build
npm run bundle
npm run bundle:check
```

Use `npm run format` for formatting. `packages/core/` contains deterministic
TypeScript steps and their Vitest tests, `schemas/` contains versioned artifact
schemas, and `plugin/` contains skills, agents, and hooks. Keep JSON artifacts
schema-validated and runtime scripts offline.

## Bundles

Each `packages/core/src/<step>/cli.ts` is mapped to a skill in
`scripts/bundle.mjs`. Add that mapping for a new step. Run `npm run bundle`
after changing a CLI or its dependencies and commit the generated, self-contained
`plugin/skills/<skill>/scripts/*.mjs` files; never edit them by hand.
`npm run bundle:check` checks that committed bundles match their sources.

## Corpus cases

See [corpus/README.md](corpus/README.md) for existing cases and their purpose.
Add a minimal, static SPFx solution under `corpus/<case>/`, without dependencies
or build output. Add focused tests and expected JSON artifacts for the steps
that complete; document expected stop conditions, and include upstream license
and attribution for adapted samples. For end-to-end cases, record the
transcript, report, build results, and patches under `e2e/`.

**Never change expected corpus files without stating why** in the PR. Review
each changed expectation against the source and explain the intended behavior
change; don't refresh snapshots merely to make tests pass.

## Rubric changes

Propose scoring rubric changes in an issue or PR with the motivation, affected
signals and points, representative evidence and corpus cases, and expected
score/verdict changes. Discuss compatibility and rubric versioning before
implementation; include focused tests and explain every changed expectation.
The owner maintains `docs/SPEC.md`; do not edit it in routine contributions.

## Releases

Update `plugin/plugin.json` to the intended version in a reviewed commit, run
the checks above, then tag that commit `v<version>` and push the tag. The release
workflow runs lint, tests, build, and `bundle:check`, verifies the tag matches
the plugin version, and creates a GitHub release. A mismatch fails instead of
silently changing the tagged commit. Tags with a prerelease suffix create
prereleases.
