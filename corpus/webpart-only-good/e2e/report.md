# SPFx Copilot Enabler report

## Verdict

**Add Copilot UX** — Ready

## Score and effort

- Score: 70/100
- Effort: Low
- The analysis found calls that read or write M365 or business data. (src/shared/services/GraphPersonalLinksService.ts:69-72, src/shared/services/GraphPersonalLinksService.ts:86-89, src/shared/services/GraphPersonalLinksService.ts:90-90, src/shared/services/GraphPersonalLinksService.ts:130-130)
- The webpart exposes configurable properties that can become tool inputs. (src/webparts/personalLinks/PersonalLinksWebPart.ts:25-25, src/webparts/personalLinks/PersonalLinksWebPart.ts:127-134, src/webparts/personalLinks/PersonalLinksWebPart.manifest.json:25-25, src/webparts/personalLinks/PersonalLinksWebPart.ts:26-26, src/webparts/personalLinks/PersonalLinksWebPart.ts:144-148, src/webparts/personalLinks/PersonalLinksWebPart.manifest.json:27-27, src/webparts/personalLinks/PersonalLinksWebPart.ts:27-27, src/webparts/personalLinks/PersonalLinksWebPart.ts:135-143, src/webparts/personalLinks/PersonalLinksWebPart.manifest.json:26-26)
- The analysis found interactive actions or non-read data calls. (src/shared/components/PersonalLinksApp.tsx:958-958, src/shared/components/PersonalLinksApp.tsx:965-967, src/shared/components/PersonalLinksApp.tsx:992-992, src/shared/components/PersonalLinksApp.tsx:1067-1067, src/shared/components/PersonalLinksApp.tsx:1127-1127, src/shared/components/PersonalLinksApp.tsx:1158-1158, src/shared/components/PersonalLinksApp.tsx:1235-1235, src/shared/services/GraphPersonalLinksService.ts:130-130)
- The analysis found data access scoped to the signed-in user. (src/shared/services/GraphPersonalLinksService.ts:69-72, src/shared/services/GraphPersonalLinksService.ts:86-89, src/shared/services/GraphPersonalLinksService.ts:90-90, src/shared/services/GraphPersonalLinksService.ts:130-130)
- The analysis found dependencies on page display mode, dynamic data, page context, or sections. (src/webparts/personalLinks/PersonalLinksWebPart.ts:64-64)
- The analysis found direct DOM manipulation, jQuery, or an iframe embed. (src/webparts/personalLinks/PersonalLinksWebPart.ts:52-52)
- LLM review (0): No score adjustment: the component provides a focused personal-links workflow, and its explicit write actions support the existing positive data and action signals. The rubric already accounts for page and DOM integration concerns. (src/shared/components/PersonalLinksApp.tsx:958-967, src/shared/services/GraphPersonalLinksService.ts:130-130)

## Tools, property mapping, and agent instructions

### Tools

- **showPersonalLinks** — Use when the signed-in user asks to see, open, or maintain their own reusable personal links or shortcuts, including requests to add, edit, delete, find, or reorder a saved link. Renders the interactive Personal Links experience; the user makes changes in the interface. Do not use for general web search, a one-time URL open, browser favorites, organization-managed bookmarks, SharePoint navigation, or another person's links.; modes: inline, fullscreen

### Property mapping

| Property | Category | Mapping | Evidence |
| --- | --- | --- | --- |
| experienceMode | hostDerived | Derive presentation from the Copilot host display mode; do not expose the SharePoint experience-mode setting as a tool input. | src/webparts/personalLinks/PersonalLinksWebPart.ts:45-45, src/webparts/personalLinks/PersonalLinksWebPart.ts:58-62 |
| demoMode | webpartOnly | Do not pass the SharePoint demo-mode setting; Copilot should use the authenticated Graph-backed service, not the webpart's in-memory demo service. | src/webparts/personalLinks/PersonalLinksWebPart.ts:47-48, src/webparts/personalLinks/PersonalLinksWebPart.ts:61-61 |
| linksPerPage | sharedDefault | Do not pass the SharePoint page-size override; the shared app defaults to 6 links per compact page. | src/shared/components/PersonalLinksApp.tsx:81-85, src/webparts/personalLinks/PersonalLinksWebPart.ts:62-62 |

### Agent instructions

- Use showPersonalLinks whenever the user wants to see, open, find, add, edit, reorder, or delete their own saved links.
- Changes happen in the component's interface: show it and let the user act there. Never claim a link was added, changed, or deleted unless the component shows it.
- Do not use this agent for web search, browser favorites, organization bookmarks, or another person's links.

## Commits

- `3696b43` feat: add Copilot UX component
  - `M config/config.json`
  - `A config/copilot-agent.json`
  - `A copilot/ai-plugin.json`
  - `A copilot/color.png`
  - `A copilot/declarativeAgent.json`
  - `A copilot/instruction.txt`
  - `A copilot/manifest.json`
  - `A copilot/outline.png`
  - `A src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.manifest.json`
  - `A src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.tsx`
  - `A src/copilotComponents/personalLinks/PersonalLinksCopilotComponentProperties.ts`
  - `A src/copilotComponents/personalLinks/loc/en-us.js`
  - `A src/copilotComponents/personalLinks/loc/mystrings.d.ts`
  - `M teams/.copilot-agent-hotfix.json`
- `ee95f3a` refactor: extract shared UX
  - No file changes reported.

### Branch diff stat

config/config.json                                 |  11 +++-
 config/copilot-agent.json                          |  16 ++++++
 copilot/ai-plugin.json                             |   9 ++++
 copilot/color.png                                  | Bin 0 -> 592 bytes
 copilot/declarativeAgent.json                      |  27 ++++++++++
 copilot/instruction.txt                            |   7 +++
 copilot/manifest.json                              |  37 +++++++++++++
 copilot/outline.png                                | Bin 0 -> 105 bytes
 .../PersonalLinksCopilotComponent.manifest.json    |  26 ++++++++++
 .../PersonalLinksCopilotComponent.tsx              |  57 +++++++++++++++++++++
 .../PersonalLinksCopilotComponentProperties.ts     |   8 +++
 src/copilotComponents/personalLinks/loc/en-us.js   |   1 +
 .../personalLinks/loc/mystrings.d.ts               |   2 +
 teams/.copilot-agent-hotfix.json                   |   4 +-
 14 files changed, 202 insertions(+), 3 deletions(-)

## Webpart regression check

Status: **Passed**
Scope: **extraction**
- None recorded.

## TODOs

- None recorded.

## Build status

**Passed**
- Final npm run build after declarative-agent generation passed. Production package generated; Jest passed 11 tests with 0 failures. Full output is in builds/attempt-2.log.

## Deployment and test steps

- Upload the .sppkg package to the tenant App Catalog and deploy it.
- Have a tenant administrator approve the requested API access: Microsoft Graph / Files.ReadWrite.AppFolder.
- Install the Copilot agent in the tenant.
- Test each Copilot tool and confirm the webpart still behaves as before.

## Overrides

- None recorded.
