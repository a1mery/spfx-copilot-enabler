# Project conventions

- Use Node 22, strict TypeScript, and ESM. Tests use Vitest. No network access at runtime.
- Keep deterministic logic in `packages/core/src/<step>/` with unit tests. Each step has a `cli.ts` entry point exposed as `node <step>.mjs --repo <path> --out <dir>`.
- Every JSON artifact must validate against its versioned schema in `schemas/` before being written.
- Bundle scripts with esbuild into `plugin/skills/<skill>/scripts/<step>.mjs`, with all dependencies inlined. Run `npm run bundle` and commit the generated output; never edit bundles by hand. Update the step-to-skill mapping in `scripts/bundle.mjs` when adding a step.
- Each PR addresses one issue, includes tests for every acceptance criterion, and updates corpus results when outputs change.
- The minimum source version has one authoritative constant: `MIN_SPFX_VERSION = "1.24.2"` in `packages/core/src/config.ts`.
- Run `npm ci`, `npm test`, `npm run lint`, `npm run build`, and `npm run bundle:check` before submitting changes. Use `npm run format` for formatting; leave the owner-maintained `docs/SPEC.md` unchanged.
