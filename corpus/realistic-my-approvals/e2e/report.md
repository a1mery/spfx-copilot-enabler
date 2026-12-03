# SPFx Copilot Enabler report

## Verdict

**Add Copilot UX** — Failed at Copilot component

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

- `5549417` refactor: extract shared UX
  - `R100 src/webparts/myApprovals/components/IMyApprovalsProps.ts → src/shared/components/IMyApprovalsProps.ts`
  - `R100 src/webparts/myApprovals/components/IMyApprovalsState.ts → src/shared/components/IMyApprovalsState.ts`
  - `R100 src/webparts/myApprovals/components/MyApprovals.module.scss → src/shared/components/MyApprovals.module.scss`
  - `R100 src/webparts/myApprovals/components/MyApprovals.tsx → src/shared/components/MyApprovals.tsx`
  - `A src/shared/components/MyApprovalsApp.tsx`
  - `R100 src/webparts/myApprovals/services/HttpClientService.ts → src/shared/services/HttpClientService.ts`
  - `M src/webparts/myApprovals/MyApprovalsWebPart.tsx`

### Branch diff stat

.../myApprovals => shared}/components/IMyApprovalsProps.ts |  0
 .../myApprovals => shared}/components/IMyApprovalsState.ts |  0
 .../components/MyApprovals.module.scss                     |  0
 .../myApprovals => shared}/components/MyApprovals.tsx      |  0
 src/shared/components/MyApprovalsApp.tsx                   | 14 ++++++++++++++
 .../myApprovals => shared}/services/HttpClientService.ts   |  0
 src/webparts/myApprovals/MyApprovalsWebPart.tsx            |  4 ++--
 7 files changed, 16 insertions(+), 2 deletions(-)

## Webpart regression check

Status: **Passed**
Scope: **extraction**
- None recorded.

## TODOs

- **config/package-solution.json** — Declarative-agent generation is blocked because solution.developer.name, websiteUrl, privacyUrl, and termsOfUseUrl are blank. The approved plan does not authorize changing this file; supply exact metadata and an updated approved plan before continuing. (config/package-solution.json:11-14)

## Build status

**Passed**
- The available Copilot component source built and packaged successfully; Heft found no tests. The full output is in builds/attempt-2.log. Declarative-agent generation was blocked, so no complete feature commit was produced.

## Deployment and test steps

- Upload the .sppkg package to the tenant App Catalog and deploy it.
- Have a tenant administrator approve the requested API access.
- Install the Copilot agent in the tenant.
- Test each Copilot tool and confirm the webpart still behaves as before.

## Overrides

- None recorded.
