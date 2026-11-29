# Test corpus

Each case is a small, static SPFx solution. `expected/` is reserved for
`detect.json`, `analysis.json`, and `triage.json`; those artifacts will be
populated when the corresponding steps and schemas are implemented.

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

`already-dual` is a reduced fixture based on the PnP
[personal-links sample](https://github.com/pnp/spfx-copilot-components/tree/main/samples/personal-links)
(SPFx 1.24.0, snapshot `2f3dd75a511dba4ca1050b2bf11473c6d341c8a3`). It is
adapted to SPFx 1.24.2, the minimum version supported by this project, and is
provided under the upstream MIT license in that case. The paired
`webpart-only-good` fixture retains the personal-links UX pattern while
omitting both Copilot-specific parts.

All cases intentionally omit `node_modules` and generated build output.
