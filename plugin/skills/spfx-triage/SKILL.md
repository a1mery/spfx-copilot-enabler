---
name: spfx-triage
description: Score an SPFx webpart and review proposed Copilot tools and property mappings.
---

# Triage an SPFx webpart

Resolve this skill directory from the active installation: the plugin host
provides its installed `skills/spfx-triage` folder, or the fallback is
`.github/skills/spfx-triage` in the user's repository. Set the command working
directory to that folder; script paths below are relative to it, never to the
target project.

1. Run the deterministic rubric against the repository and artifact directory:

   ```sh
   node scripts/triage.mjs --repo <repo-path> --out <artifact-dir>
   ```

   This reads `analysis.json` from the artifact directory and writes the initial
   `triage.json`.

2. Ask the read-only `triage-reviewer` agent to review `analysis.json`,
   `triage.json`, and the main component identified by `analysis.json`'s
   `uxFiles` entry with role `component`.
3. Apply the reviewer's returned triage JSON to `triage.json`. Preserve all
   rubric reasons and signals exactly. The reviewer may adjust the score by at
   most 15 points in either direction and must provide a written reason with
   file-and-line evidence.
4. Validate the reviewed artifact before proceeding:

   ```sh
   node scripts/validate-triage.mjs --repo <repo-path> --out <artifact-dir>
   ```

   The validator checks the artifact schema, score adjustment, immutable rubric
   signals, verdict consistency, the verdict-specific tool proposal rules, and
   complete property mapping. Do not proceed if validation fails.

## Copilot UX tools

A Copilot UX component tool renders the shared UI; it is not an action or API
call. Prefer one tool per webpart. Never propose create, save, update, delete,
or remove tools: mutations happen in the UI when the user clicks. The tool
description must say when to render the component and when not to use it.

Example: the upstream personal-links proposal is one `showPersonalLinks` tool
with an empty input schema. The user searches, adds, edits, reorders, and
deletes links in the rendered UI; there are no separate action tools.

## Property mapping

Map every property from `analysis.json` exactly once and cite evidence from the
component or webpart source. A property may be `toolInput` only when the shared
app already has a matching prop and a user could plausibly say its value in
conversation. Do not expose internal IDs, GUIDs, or environment names as tool
inputs. Otherwise use `hostDerived`, `sharedDefault`, or `webpartOnly`.

## Reference plans

Use these approved end-to-end plan excerpts as reference examples. Evidence
arrays and user-specific publisher/contact fields are omitted.

### Personal Links

```json
{
  "tools": [
    {
      "name": "showPersonalLinks",
      "description": "Use when the signed-in user asks to see, open, or maintain their own reusable personal links or shortcuts. Renders the interactive Personal Links experience; the user makes changes in the interface.",
      "inputSchema": {
        "type": "object",
        "properties": {},
        "additionalProperties": false
      }
    }
  ],
  "propertyMapping": [
    {
      "property": "experienceMode",
      "category": "hostDerived",
      "mapping": "Derive presentation from the Copilot host display mode."
    },
    {
      "property": "demoMode",
      "category": "webpartOnly",
      "mapping": "Do not pass the SharePoint demo-mode setting; Copilot uses the authenticated Graph-backed service."
    },
    {
      "property": "linksPerPage",
      "category": "sharedDefault",
      "mapping": "Do not pass the SharePoint page-size override; the shared app defaults to 6 links per compact page."
    }
  ],
  "agent": {
    "displayName": "Personal Links",
    "shortDescription": "Open and manage your personal links across Microsoft 365 and devices.",
    "fullDescription": "Personal Links keeps one collection of your own shortcuts and lets you open, add, edit, reorder, or delete them in the same experience you use in SharePoint.",
    "conversationStarters": [
      { "title": "Show my personal links", "text": "Show my personal links." },
      {
        "title": "Add a personal link",
        "text": "Help me add a personal link."
      },
      { "title": "Find a saved link", "text": "Help me find a link I saved." }
    ]
  }
}
```

The instructions keep mutations in the rendered interface and prohibit
claiming a link changed unless the component shows the change.

### My Approvals

```json
{
  "tools": [
    {
      "name": "showMyApprovals",
      "description": "Use when the signed-in user asks to see, review, or check the Power Automate approval requests waiting for them. Renders the interactive My Approvals list. Do not use to approve, reject, reassign, or create approvals.",
      "inputSchema": {
        "type": "object",
        "properties": {},
        "additionalProperties": false
      }
    }
  ],
  "propertyMapping": [
    {
      "property": "title",
      "category": "webpartOnly",
      "mapping": "SharePoint-only heading; Copilot shows no webpart title."
    },
    {
      "property": "environments",
      "category": "sharedDefault",
      "mapping": "Users don't know Power Platform environment IDs; show approvals from all environments they can access."
    }
  ],
  "agent": {
    "displayName": "My Approvals",
    "shortDescription": "See the Power Automate approval requests waiting for you.",
    "fullDescription": "My Approvals shows the Power Automate approval requests assigned to you, across your environments. Open a request to act on it in Power Automate.",
    "conversationStarters": [
      {
        "title": "Pending approvals",
        "text": "What approvals are waiting for me?"
      },
      {
        "title": "Review requests",
        "text": "Show my pending approval requests."
      },
      {
        "title": "Anything to sign off?",
        "text": "Do I have anything to approve today?"
      }
    ]
  }
}
```

The instructions clarify that the agent cannot approve, reject, or reassign
requests; users open a request in Power Automate to act on it.

## Agent text

Write user-facing, component-specific metadata: a `displayName` with spaces, a
`shortDescription` that states the user benefit (at most 100 characters), and
2–4 conversation starters phrased as real user requests. Instructions must
state what the agent cannot do. Never invent contact email or publisher
details, or use a third party's details; leave those fields for the user.
