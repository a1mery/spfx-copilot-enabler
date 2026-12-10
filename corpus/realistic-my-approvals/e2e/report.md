# SPFx Copilot Enabler report

## Verdict

**Add Copilot UX** — Ready with TODOs

## Score and effort

- Score: 75/100
- Effort: Medium
- The analysis found calls that read or write M365 or business data. (src/webparts/myApprovals/services/HttpClientService.ts:42-45, src/webparts/myApprovals/services/HttpClientService.ts:56-60, src/webparts/myApprovals/services/HttpClientService.ts:76-79)
- The webpart exposes configurable properties that can become tool inputs. (src/webparts/myApprovals/MyApprovalsWebPart.tsx:14-14, src/webparts/myApprovals/MyApprovalsWebPart.tsx:15-15, src/webparts/myApprovals/MyApprovalsWebPart.tsx:74-85, src/webparts/myApprovals/MyApprovalsWebPart.manifest.json:31-31)
- The final PascalCase or kebab-case name token indicates a data view that may answer a user question. (src/webparts/myApprovals/MyApprovalsWebPart.tsx:18-93, src/webparts/myApprovals/components/MyApprovals.tsx:1-1)
- The analysis found dependencies on page display mode, dynamic data, page context, or sections. (src/webparts/myApprovals/MyApprovalsWebPart.tsx:28-28, src/webparts/myApprovals/components/MyApprovals.tsx:75-75, src/webparts/myApprovals/services/HttpClientService.ts:28-28)
- LLM review (0): The component confirms that the webpart retrieves approval records for configured environments and presents their titles, dates, and requesters, supporting the existing score without a further adjustment. (src/webparts/myApprovals/components/MyApprovals.tsx:47-60, src/webparts/myApprovals/components/MyApprovals.tsx:94-144)

## Tools, property mapping, and agent instructions

### Tools

- **showMyApprovals** — Use when the signed-in user asks to see, review, or check the Power Automate approval requests waiting for them, such as pending approvals or what needs their sign-off. Renders the interactive My Approvals list. Do not use to approve, reject, reassign, or create approvals, for approvals sent by the user, or for another person's approvals.; modes: inline, fullscreen

### Property mapping

| Property | Category | Mapping | Evidence |
| --- | --- | --- | --- |
| title | webpartOnly | SharePoint-only heading edited inline with WebPartTitle; Copilot shows no webpart title. | src/webparts/myApprovals/components/MyApprovals.tsx:75-79 |
| environments | sharedDefault | Not passed from Copilot. Users don't know Power Platform environment IDs, so the component lists approvals from all environments the user can access (the webpart's default when no subset is configured). | src/webparts/myApprovals/components/MyApprovals.tsx:24-24, src/webparts/myApprovals/components/MyApprovals.tsx:45-50 |

### Agent instructions

- Use showMyApprovals whenever the user asks what approvals, sign-offs, or approval requests are waiting for them.
- This agent only shows approvals assigned to the signed-in user. It cannot approve, reject, or reassign a request: tell the user to open the request from the list to act on it in Power Automate.
- Do not invent approval details. Describe only what the component shows.

## Commits

- `2215730` feat: add Copilot UX component
  - `M config/config.json`
  - `A config/copilot-agent.json`
  - `A copilot/ai-plugin.json`
  - `A copilot/color.png`
  - `A copilot/declarativeAgent.json`
  - `A copilot/instruction.txt`
  - `A copilot/manifest.json`
  - `A copilot/outline.png`
  - `M package-lock.json`
  - `M package.json`
  - `A src/copilotComponents/myApprovals/MyApprovalsCopilotComponent.manifest.json`
  - `A src/copilotComponents/myApprovals/MyApprovalsCopilotComponent.tsx`
  - `A src/copilotComponents/myApprovals/MyApprovalsCopilotComponentProperties.ts`
  - `A src/copilotComponents/myApprovals/loc/en-us.js`
  - `A src/copilotComponents/myApprovals/loc/mystrings.d.ts`
  - `A src/copilotComponents/myApprovals/requestFullScreen.test.ts`
  - `A src/copilotComponents/myApprovals/requestFullScreen.ts`
  - `M src/shared/services/HttpClientService.ts`
- `7aec7b2` refactor: extract shared UX
  - `A src/shared/components/IMyApprovalsProps.ts`
  - `R100 src/webparts/myApprovals/components/IMyApprovalsState.ts → src/shared/components/IMyApprovalsState.ts`
  - `R056 src/webparts/myApprovals/components/MyApprovals.module.scss → src/shared/components/MyApprovals.module.scss`
  - `A src/shared/components/MyApprovals.test.tsx`
  - `R066 src/webparts/myApprovals/components/MyApprovals.tsx → src/shared/components/MyApprovals.tsx`
  - `A src/shared/components/MyApprovalsApp.tsx`
  - `R100 src/webparts/myApprovals/services/HttpClientService.ts → src/shared/services/HttpClientService.ts`
  - `M src/webparts/myApprovals/MyApprovalsWebPart.tsx`
  - `D src/webparts/myApprovals/components/IMyApprovalsProps.ts`
  - `M src/webparts/myApprovals/loc/en-us.js`
  - `M src/webparts/myApprovals/loc/ja-jp.js`
  - `M src/webparts/myApprovals/loc/mystrings.d.ts`

### Branch diff stat

config/config.json                                 |  13 +-
 config/copilot-agent.json                          |  16 +++
 copilot/ai-plugin.json                             |   9 ++
 copilot/color.png                                  | Bin 0 -> 592 bytes
 copilot/declarativeAgent.json                      |  27 ++++
 copilot/instruction.txt                            |   7 +
 copilot/manifest.json                              |  37 +++++
 copilot/outline.png                                | Bin 0 -> 105 bytes
 package-lock.json                                  |  40 +++++-
 package.json                                       |   5 +-
 .../MyApprovalsCopilotComponent.manifest.json      |  26 ++++
 .../myApprovals/MyApprovalsCopilotComponent.tsx    | 122 ++++++++++++++++
 .../MyApprovalsCopilotComponentProperties.ts       |   8 ++
 src/copilotComponents/myApprovals/loc/en-us.js     |   1 +
 .../myApprovals/loc/mystrings.d.ts                 |   2 +
 .../myApprovals/requestFullScreen.test.ts          |  19 +++
 .../myApprovals/requestFullScreen.ts               |   8 ++
 src/shared/components/IMyApprovalsProps.ts         |  16 +++
 .../components/IMyApprovalsState.ts                |   0
 .../components/MyApprovals.module.scss             |  35 +++++
 src/shared/components/MyApprovals.test.tsx         | 160 +++++++++++++++++++++
 .../components/MyApprovals.tsx                     |  72 ++++++++--
 src/shared/components/MyApprovalsApp.tsx           |  13 ++
 .../services/HttpClientService.ts                  |   4 +-
 src/webparts/myApprovals/MyApprovalsWebPart.tsx    |   8 +-
 .../myApprovals/components/IMyApprovalsProps.ts    |  10 --
 src/webparts/myApprovals/loc/en-us.js              |   5 +-
 src/webparts/myApprovals/loc/ja-jp.js              |   5 +-
 src/webparts/myApprovals/loc/mystrings.d.ts        |   3 +
 29 files changed, 635 insertions(+), 36 deletions(-)

## Webpart regression check

Status: **Passed**
Scope: **full-branch**
- None recorded.

## TODOs

- **src/copilotComponents/myApprovals/MyApprovalsCopilotComponent.tsx** — The component may remain light in a dark Copilot host. (src/copilotComponents/myApprovals/MyApprovalsCopilotComponent.tsx:3-3)
- **src/webparts/myApprovals/services/HttpClientService.ts** — In Copilot, data is read from the site provided by the host; the required lists or data must exist there. (src/webparts/myApprovals/services/HttpClientService.ts:28-28)

## Build status

**Passed**
- Production build and package passed with 12 tests; full output is builds/sizing-build.log.

## Deployment and test steps

- Upload the .sppkg package to the tenant App Catalog and deploy it.
- Have a tenant administrator approve the requested API access: Microsoft Flow Service / Approvals.Read.All, Microsoft Flow Service / Flows.Read.All.
- Install the Copilot agent in the tenant.
- Test each Copilot tool and confirm the webpart still behaves as before.

## Overrides

- None recorded.
