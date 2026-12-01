# Test corpus

Each case is a small, static SPFx solution. `expected/detect.json` contains the
snapshot for cases where detection completes; cases that stop during detection
intentionally have no artifact. `expected/analysis.json` snapshots are provided
for `approvals-list`, `cta-button`, `deep-context`, `fluent-v8`, and
`webpart-only-good`; matching `expected/triage.json` snapshots capture their
deterministic rubric results. The triage tests also exercise source-level
signals in `teams-hosted`, `multi-webpart`, and `dom-jquery`; `already-dual` and
`too-old` stop before triage. The eight scored corpus cases match their
expected verdicts.

| Case                | What it covers                                                                     | Expected behavior                                   |
| ------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------- |
| `already-dual`      | PnP personal-links pattern with a webpart, Copilot component, and `copilot/` agent | Stop with FR1.6                                     |
| `webpart-only-good` | Personal-links webpart UX without the Copilot component or `copilot/` agent        | Add Copilot UX; Low effort; buildable SPFx solution |
| `approvals-list`    | User-scoped Graph reads and approve/reject writes                                  | Score at least 65                                   |
| `cta-button`        | Single navigation button with no data access                                       | Don't add                                           |
| `teams-hosted`      | Webpart manifest declares `TeamsTab` and `TeamsPersonalApp`                        | FR1.5 warning                                       |
| `multi-webpart`     | Three webpart manifests in one solution                                            | Require webpart selection                           |
| `too-old`           | SPFx 1.21 project metadata                                                         | Stop for unsupported SPFx version                   |
| `deep-context`      | `this.context` passed through four component levels and `displayMode` checks       | High effort                                         |
| `fluent-v8`         | Fluent UI v8 `DetailsList` and `Panel`                                             | Detect and preserve v8                              |
| `dom-jquery`        | jQuery-driven DOM manipulation                                                     | Apply the −10 DOM signal                            |

`already-dual` is copied from the PnP
[personal-links sample](https://github.com/pnp/spfx-copilot-components/tree/main/samples/personal-links)
(SPFx 1.24.0, snapshot `2f3dd75a511dba4ca1050b2bf11473c6d341c8a3`). It is
adapted to SPFx 1.24.2, the minimum version supported by this project. The
paired `webpart-only-good` fixture contains the same webpart and shared UX,
with only Copilot-specific files and configuration removed. Both fixtures
include the upstream MIT license.

All cases intentionally omit `node_modules` and generated build output.
