# Test corpus

Each case is a small, static SPFx solution. `expected/detect.json` contains the
snapshot for cases where detection completes; cases that stop during detection
intentionally have no artifact. Each of the nine cases that passes detection
has expected `analysis.json` and `triage.json` artifacts. The triage test runs
detect → analyze → triage for all eleven cases, with `already-dual` and `too-old`
expected to stop at detection; the nine remaining verdicts must match.

| Case                | What it covers                                                                     | Expected behavior                                   |
| ------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------- |
| `already-dual`      | PnP personal-links pattern with a webpart, Copilot component, and `copilot/` agent | Stop with FR1.6                                     |
| `webpart-only-good` | Personal-links webpart UX without the Copilot component or `copilot/` agent        | Add Copilot UX; Medium effort; buildable SPFx solution |
| `approvals-list`    | User-scoped Graph reads and approve/reject writes                                  | Score at least 65                                   |
| `cta-button`        | Single navigation button with no data access                                       | Don't add                                           |
| `teams-hosted`      | Webpart manifest declares `TeamsTab` and `TeamsPersonalApp`                        | FR1.5 warning                                       |
| `multi-webpart`     | Three webpart manifests in one solution                                            | Require webpart selection                           |
| `too-old`           | SPFx 1.21 project metadata                                                         | Stop for unsupported SPFx version                   |
| `deep-context`      | `this.context` passed through four component levels and `displayMode` checks       | High effort                                         |
| `fluent-v8`         | Fluent UI v8 `DetailsList` and `Panel`                                             | Detect and preserve v8                              |
| `dom-jquery`        | jQuery-driven DOM manipulation                                                     | Apply the −10 DOM signal                            |
| `realistic-my-approvals` | Upgraded PnP My Approvals webpart with Power Automate and SharePoint calls      | Analyze a realistic SPFx solution                   |

`already-dual` is copied from the PnP
[personal-links sample](https://github.com/pnp/spfx-copilot-components/tree/main/samples/personal-links)
(SPFx 1.24.0, snapshot `2f3dd75a511dba4ca1050b2bf11473c6d341c8a3`). It is
adapted to SPFx 1.24.2, the minimum version supported by this project. The
paired `webpart-only-good` fixture contains the same webpart and shared UX,
with only Copilot-specific files and configuration removed. Both fixtures
include the upstream MIT license.

`realistic-my-approvals` is adapted from the PnP
[react-my-approvals sample](https://github.com/pnp/sp-dev-fx-webparts/tree/main/samples/react-my-approvals)
by Takashi Shinohara and upgraded to SPFx 1.24.2. It includes the upstream MIT
license.

All cases intentionally omit `node_modules` and generated build output.
