# Add a Copilot UX component to an SPFx webpart — Spec v0.2

Nov 19, 2026 · @Aimery

Implementation issues: [GitHub issues #2–#19](https://github.com/a1mery/spfx-copilot-enabler/issues)

## Overview

The tool keeps an existing SPFx webpart as it is and adds a Copilot UX component that renders the same UX, following the pattern of the PnP [personal-links](https://pnp.github.io/spfx-copilot-components/samples/personal-links/) sample.

**What changed from v0.1.** v0.1 generated a separate Copilot project. v0.2 works in the existing solution: one UX, two hosts, one package.

**Target pattern (from personal-links)**

- `src/shared/` holds the whole UX: components, models, services. Both hosts render the same root component.
- `src/webparts/<name>/` becomes a thin SharePoint adapter: property pane, display mode, theme.
- `src/copilotComponents/<name>/` is a thin Copilot adapter: tool inputs, inline vs full screen, theme, model-context updates.
- `copilot/` holds the declarative agent source; one `.sppkg` ships both hosts.
- The UX has a Compact mode (Copilot inline, default webpart) and a Full mode (Copilot full screen, full-width webpart), driven by container width rather than the viewport.

**Problem.** Teams want their existing webparts available in Copilot without maintaining a second codebase. Doing it by hand means untangling the UX from the webpart class, and writing the Copilot adapter and agent.

**Goal.** In one run, the user gets a branch where the webpart still works unchanged and the same UX is available in Copilot, plus a report.

**Prerequisite.** The solution must already be on SPFx 1.24.2 or later with React 18. The tool doesn't upgrade anything; it stops and says so. Fluent UI stays at the version the solution already uses (v8 or v9).

**Target users**

- SPFx developers at consulting firms and in-house M365 teams
- Tech leads auditing a webpart portfolio for Copilot readiness

**Non-goals (v1)**

- Teams app packaging (personal app or tab)
- Extensions, Adaptive Card Extensions and library components
- Deploying to a tenant (the report gives the steps)
- MCP Apps (externally hosted widgets)
- Several webparts per run

## User flow

The user targets a repository, the tool triages one webpart, and nothing is written until the user approves the plan; then two commits land on a new branch.

1. **Target a solution**: a git repository with a clean working tree.
2. **Detect**: components, stack, Teams hosts. Stops if there is no webpart, SPFx is below 1.24.2, or React is not 18.
3. **Several webparts?** If yes, the user picks one (or passes `--webpart <alias>`).
4. **Analyze**: properties, data calls, host coupling.
5. **Triage**: score, effort, proposed tools.
6. **Verdict?** Score below 40 → Don't add → report explains why (the user may override and go to step 7).
7. **Review and approve the plan**: tools, property mapping, Teams hosts.
8. **Baseline build** on a new `copilot/<alias>` branch: build and existing tests. If it fails → report.
9. **Extract shared UX**: thin webpart adapter, commit 1.
10. **Add Copilot component**: adapter and declarative agent, commit 2.
11. **Report**: `report.md` and `report.json`.

Every path ends in a report. A failed baseline build stops the run before any refactoring, and a Don't-add verdict can be overridden by the user, recorded in the report.

## Functional requirements

The tool works in the user's repository, on a new git branch, with one commit per stage that changes code. Analysis stages write JSON artifacts to `.spfx-copilot/`; any stage can be re-run from the previous artifact.

### FR1 Detect

- **FR1.1** Accept a local folder that is a git repository with a clean working tree; refuse otherwise (the tool must be able to diff and roll back).
- **FR1.2** Confirm it is an SPFx project and list components with their type from the manifests.
- **FR1.3** Zero webparts → stop. One → select it. Several → the user picks one (interactive) or passes `--webpart <alias>`.
- **FR1.4** Require SPFx 1.24.2 or later and React 18; otherwise stop and tell the user to upgrade first. Record the Fluent UI version (v8 or v9, kept as is) and the PnPjs version.
- **FR1.5** Detect Teams hosts in the webpart manifests (`TeamsTab`, `TeamsPersonalApp`, `TeamsMeetingApp`). SPFx can't package Copilot and Teams in one solution today, so the plan must remove them; the user confirms.
- **FR1.6** Detect an existing Copilot component in the solution and stop if one already targets this webpart.
- Output: `detect.json`

### FR2 Analyze

- **FR2.1** Extract webpart properties: props interface and property pane fields with types and defaults.
- **FR2.2** Find data access (SPHttpClient, MSGraphClientV3, AadHttpClient, PnPjs, fetch) and API permission requests.
- **FR2.3** Find interactivity: forms, submit handlers, write calls.
- **FR2.4** Measure host coupling: where `this.context`, `this.domElement`, `displayMode`, dynamic data or page context are used, and how deep into the component tree they reach.
- **FR2.5** Map the files that make up the UX (components, services, models, styles) versus the files that only belong to the webpart host.
- Output: `analysis.json`

### FR3 Triage

- **FR3.1** Relevancy score 0–100 with the rubric below, every point listed with its evidence (file and line).
- **FR3.2** Separation effort: **Low** (UX already in its own components with props), **Medium** (context passed deep, needs a service layer), **High** (logic in the webpart class or DOM manipulation).
- **FR3.3** An LLM review may move the score by at most ±15, with a written reason.
- **FR3.4** Verdict: **Add Copilot UX**, **Add with redesign** or **Don't add**.
- **FR3.5** Propose 1 to 3 tools: name, model-facing description, input schema, display modes.
- **FR3.6** Map every webpart property to one of four categories: tool input, host-derived, shared default or webpart-only (see the mapping table in FR7). There is no property pane in Copilot.
- Output: `triage.json`

### FR4 Plan and approval

- **FR4.1** Write `plan.json`: tools and schemas, property mapping, Compact/Full mode mapping, agent instructions, Teams hosts to remove, files to move to `src/shared/`.
- **FR4.2** The user edits and approves the plan; nothing is written to the repository before approval.
- **FR4.3** A Don't-add verdict can be overridden only by the user, recorded in the report.
- Output: `plan.json` (approved)

### FR5 Baseline

- **FR5.1** Create the branch `copilot/<webpart-alias>`.
- **FR5.2** Build and run existing tests before changing anything. If the baseline fails, stop: the report lists the errors and no code is changed.

### FR6 Extract shared UX

- **FR6.1** Move the UX files to `src/shared/` (components, models, services) and create a root app component with a Compact and a Full mode.
- **FR6.2** Replace direct host dependencies with props or a service contract, so the shared UX never imports from the webpart. Host actions (open a link, change size, theme) become callback props.
- **FR6.3** Reduce the webpart to a thin adapter that renders the shared root component. Fluent UI version is unchanged.
- **FR6.4** The webpart must behave exactly as before: build passes, existing tests pass, and the report lists every behavior change (target: none).
- **FR6.5** Commit: `refactor: extract shared UX`.

### FR7 Add the Copilot component

- **FR7.1** Add `src/copilotComponents/<name>/` with a manifest (`componentType: CopilotComponent`, `copilotType: Ux`, `capabilities.availableDisplayModes`, and the tools from the plan).
- **FR7.2** Generate the tool input schema as a zod object in `<Name>CopilotComponentProperties.ts`, referenced by the tool's `propertiesSchema`. No tool inputs = an empty object, as in personal-links.
- **FR7.3** Generate the adapter, extending `BaseCopilotComponent`: render the shared root component; derive the mode from `hostContext.displayMode` and the theme from `hostContext.theme`; route host actions through the Copilot bridge (open link, request full screen, request size change, update model context).
- **FR7.4** Apply the property mapping from the plan, using these four categories:

| Category | What happens in Copilot | personal-links example |
| --- | --- | --- |
| Tool input | Copilot fills it from the conversation, through the zod schema | None: its schema is empty |
| Host-derived | Read from the Copilot host context, never configured | `experienceMode` → `hostContext.displayMode`: full screen = Full, inline = Compact |
| Shared default | Not passed; the shared component's default applies | `linksPerPage` → not passed, the shared app defaults to 6 |
| Webpart-only | Exists only in SharePoint | `demoMode` → not passed, Copilot always uses Graph |

- **FR7.5** Add `copilot/` with the declarative agent, plugin and instructions.
- **FR7.6** Remove Teams hosts from manifests if the plan says so.
- **FR7.7** Build in a loop: on failure, give the errors back to the agent, up to 5 attempts. Unresolved items become TODOs with file and reason.
- **FR7.8** Commit: `feat: add Copilot UX component`.

### FR8 Report

- **FR8.1** `report.md` for people, `report.json` for CI.
- **FR8.2** Contents: verdict, score and effort with reasons; tools, property mapping and agent instructions; the two commits with a file summary each; webpart regression check; TODOs; build status; deploy and test steps (App Catalog, API access approval, Copilot agent install); overrides.
- **FR8.3** Status is **Ready**, **Ready with TODOs** or **Failed at \<stage>**; never "Ready" over a failed build.

## Relevancy scoring rubric

Score = 50 + the signals found, clamped to 0–100; then the LLM review may move it by at most ±15. Weights are a first guess to calibrate on 10 real webparts.

| Signal | Detected by | Points |
| --- | --- | --- |
| Reads M365 or business data (Graph, SharePoint lists, external API) | FR2.2 data-access calls | +15 |
| Has configurable inputs that map to tool parameters | FR2.1 property pane fields | +10 |
| Performs actions (forms, submit, write calls) | FR2.3 write verbs, submit handlers | +10 |
| Output answers a question (list, dashboard, detail view) | LLM review of the main component | +10 |
| Data scoped to the signed-in user (my tasks, my requests) | `/me` endpoints, current-user filters | +5 |
| Purely presentational, no data access | No calls found in FR2.2 | −25 |
| Navigation or layout role (links, hero, banner, carousel) | Component names + LLM review | −20 |
| Coupled to the page (display mode, dynamic data, section) | FR2.4 | −10 |
| Direct DOM manipulation, jQuery, iframe embeds | FR2.4, dependencies | −10 |
| Very large (proposed: more than 30 components) | FR2.5 | −5 |

**Verdict thresholds**

- **65 and above: Add Copilot UX.** The webpart's UX maps cleanly to one or more tools.
- **40 to 64: Add with redesign.** Worth it, but the Copilot inputs or modes differ from the webpart; the plan says how.
- **Below 40: Don't add.** The report explains why; the webpart stays as it is.

The score measures whether the UX belongs in Copilot; the separation effort (FR3.2) measures what it costs. They are reported side by side: a 90 with High effort is still worth doing, but the user should know.

Example: a single call-to-action button scores 50 − 25 − 20 = 5 → Don't add. A "My pending approvals" list with approve/reject buttons scores 50 + 15 + 10 + 10 + 5 = 90 → Add Copilot UX.

## Architecture

A deterministic TypeScript core does everything code analysis can; the LLM judges, refactors and writes the adapter. Anything the core can find, the LLM never guesses.

| Stage | Engine | Main libraries | Output |
| --- | --- | --- | --- |
| Detect | Deterministic | Node fs, JSON parsing, `simple-git` | `detect.json` |
| Analyze | Deterministic | `ts-morph` (TypeScript AST) | `analysis.json` |
| Triage | Rubric + LLM review | Rubric engine, LLM via the host agent | `triage.json` |
| Plan | User | JSON Schema validation (`ajv`) | `plan.json` |
| Baseline | Deterministic | Heft build, existing tests | go / stop |
| Extract shared UX | `ts-morph` moves + LLM refactor | `ts-morph` (move files, rewrite imports) | commit 1 |
| Add Copilot component | Templates + LLM in a build loop | Templates modeled on personal-links, Heft | commit 2 |
| Report | Deterministic | Templating from artifacts and git diff | `report.md`, `report.json` |

**Design rules**

- Never touch the user's current branch; all changes live on `copilot/<alias>`, one commit per code stage, so each step can be reviewed or reverted alone.
- File moves and import rewrites are done by `ts-morph`, not by the LLM; the LLM only edits code whose meaning changes.
- Every artifact has a versioned JSON Schema; stages talk only through artifacts and git.
- Evidence everywhere: each finding carries file path and line range.
- The core is a library first, CLI second.

**Stack**

- Node.js 22, TypeScript, ESM
- `commander` for the CLI, `ts-morph` for analysis, `ajv` for schemas, `vitest` for tests
- Test corpus: 10+ real webparts (PnP samples plus anonymized client webparts) with expected verdicts

## Packaging

Ship the tool as a VS Code agent plugin: one install gives the user an entry agent, two read-only subagents, five skills with bundled scripts and a safety hook. It runs on the user's own GitHub Copilot subscription and models; the tool never holds an API key.

```
spfx-copilot-enabler/
  plugin.json
  skills/                              # portable (Agent Skills standard)
    spfx-analyze/                      # FR1-FR2: detect + analyze → JSON
      SKILL.md
      scripts/analyze.mjs
    spfx-triage/                       # FR3: rubric script + LLM review guidance
    spfx-extract-shared-ux/            # FR6: ts-morph move/rewrite script + pattern notes
    spfx-copilot-adapter/              # FR7: templates modeled on personal-links + mapping table
    spfx-report/                       # FR8: report generator script
  com.github.copilot/                  # Copilot-specific
    agents/
      spfx-copilot-enabler.agent.md    # entry point, runs the whole flow, edits code
      triage-reviewer.agent.md         # read-only: LLM review of the score, tool proposals
      regression-reviewer.agent.md     # read-only: independent check of the webpart diff
    hooks/
      branch-guard                     # refuses file edits unless on copilot/*
```

**Agents**

- **Entry agent** (`spfx-copilot-enabler`): walks the user through the flow, owns the plan approval, does the refactor and the Copilot adapter. It has edit tools.
- **Triage reviewer**: read-only subagent, so its judgment of the score isn't shaped by the editing context.
- **Regression reviewer**: read-only subagent that checks the webpart diff after FR6, independently from the agent that wrote it.
- Rule: a new agent only when a stage needs context isolation or different tool restrictions; everything else is a skill.

**Skills and scripts**

- Each deterministic step is a script inside its skill, bundled with esbuild into one `.mjs` file (`ts-morph` and its TypeScript compiler included), so users need no `npm install` and nothing is fetched behind a corporate proxy.
- Scripts write the JSON artifacts from the Architecture section; the agent reads them, never re-derives them.
- Later option: replace the scripts with an MCP server shipped in the plugin, for typed inputs and structured outputs.

**Hook**

- `branch-guard` runs before file edits and refuses any write when the current branch isn't `copilot/*`, so "never touch the user's branch" is enforced in code, not only in instructions.

**Distribution**

- Public GitHub repository (proposed: MIT) registered as a plugin marketplace; users install through VS Code's plugin commands.
- **Fallback for locked-down tenants**: agent plugins are in preview and enabled by an organization-level setting, which enterprise admins may keep off. The same skill folders work when copied into a repository's `.github/skills/`, without the plugin.
- **Other clients**: skills are portable, but custom agents and hooks are Copilot-specific. A Claude Code wrapper would reuse the skills unchanged and add its own thin entry agent.

## Non-functional requirements

- **Speed:** detect + analyze under 30 s on a typical solution (under 50 webpart files).
- **Privacy:** no telemetry by default; source code leaves the machine only through the user's own agent.
- **Safety:** never writes outside the new branch; the user's branch and working tree stay untouched.
- **Reproducibility:** same input and same rubric version give the same score.
- **Platforms:** Windows, macOS, Linux.

## Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| The 1.24 Copilot component format changes in later SPFx releases | Added components break | Pin the target version; isolate the manifest generation in one module |
| Real client webparts are far messier than PnP samples | Low trust, failed conversions | Build the test corpus from real webparts first |
| A Fluent v8 UX looks or themes wrong inside Copilot | Inconsistent UX in Copilot | Allow keeping v8 for the first release, flagged in the report |
| Microsoft or PnP ships a similar scaffolder | Tool becomes redundant | Focus on triage and tool design, the part a scaffolder doesn't do |
| Rubric weights are wrong | Bad verdicts | Calibrate on the corpus; publish expected verdicts |
| Ownership of code built on company time | Can't publish | Clear it with the firm before the repo goes public |
| Extracting the shared UX changes webpart behavior | Production webpart regresses | Moves done by ts-morph; existing tests must pass; report lists any behavior change |
| Webpart is used as a Teams tab or personal app today | Adding Copilot removes the Teams hosts and breaks those users | Detect it (FR1.5) and require explicit confirmation in the plan |

## Open questions

- [ ] Should the tool point to an upgrade path for solutions below 1.24.2, or just stop?
- [ ] Several Copilot tools per webpart, or exactly one in v1?
- [ ] Fluent v8: confirm a v8 UX renders and follows the light and dark themes correctly in Copilot, on a real v8 webpart.
- [ ] Webparts with no existing tests: generate a smoke test before refactoring, or accept the risk?
- [ ] Personal project or a firm-branded asset? And is a Claude Code wrapper in scope for v1?

## Milestones

1. **M1 Detect + Analyze CLI.** Exit: correct `analysis.json` on the 10-webpart corpus, including Teams-host and coupling detection.
2. **M2 Triage.** Exit: verdicts and effort match expected on at least 8 of 10 corpus webparts.
3. **M3 Plan + approval** via the plugin's entry agent. Exit: property mappings judged correct on 5 webparts.
4. **M4 Baseline + extract shared UX.** Exit: 3 corpus webparts refactored with no webpart regression.
5. **M5 Copilot component + report.** Exit: those 3 render in Copilot from one `.sppkg`.
6. **M6 Public release:** agent plugin on a public marketplace, the .github/skills fallback, docs, contribution guide.
