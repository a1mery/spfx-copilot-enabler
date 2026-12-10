# SPFx Copilot Enabler

Turn an existing SharePoint Framework (SPFx) webpart into a shared UX that also
runs as a Microsoft 365 Copilot component. The agent analyzes and scores the
webpart, proposes a plan for your approval, creates a branch, extracts the shared
UX, generates the adapter and declarative agent, and reports builds, reviews,
and remaining work. It does not deploy to your tenant.

## Prerequisites

- An existing, clean Git repository already upgraded to **SPFx 1.24.2 or
  later and React 18**, with its dependencies installed and its build working.
  This tool does not perform the upgrade. Use the Node version required by your
  SPFx project (Node 22.14+ in the 22.x line for SPFx 1.24.2).
- VS Code with GitHub Copilot, an active Copilot subscription, and access to
  agent plugins and subagents. Enable `chat.plugins.enabled`. Your organization
  may disable plugins; see the [fallback](#fallback-without-plugins).
- A Microsoft 365 tenant where you can deploy SPFx packages and test Copilot,
  plus an administrator to approve any requested API permissions.

## Install

In VS Code settings JSON, enable plugins and add this marketplace (merge the
entry with any marketplaces you already have):

```json
{
  "chat.plugins.enabled": true,
  "chat.plugins.marketplaces": ["a1mery/spfx-copilot-enabler"]
}
```

The Copilot harness reads marketplaces from `~/.copilot/settings.json`; VS Code
offers to migrate the entry under **Customizations > Migrations**.

Open **Chat: Open Customizations**, browse Plugins, and install
`spfx-copilot-enabler` from the marketplace into the **Copilot** harness (the
default, Agent Host). Alternatively, open
[the install link](vscode://chat-plugin/install?source=a1mery/spfx-copilot-enabler)
and confirm the prompts to install into the Copilot harness. You can also install
from a local checkout: in Agent Customizations, choose **Install a plugin from
source** and select its `plugin/` folder.

Installation was tested with a **clean profile, Copilot harness**. The tested
VS Code version was not recorded.

### Share with a team

To share the plugin configuration for Copilot in the cloud, add and commit
`.github/copilot/settings.json` in your project repository, merging with any
existing settings:

```json
{
  "extraKnownMarketplaces": {
    "spfx-copilot-enabler": {
      "source": {
        "source": "github",
        "repo": "a1mery/spfx-copilot-enabler"
      }
    }
  },
  "enabledPlugins": {
    "spfx-copilot-enabler@spfx-copilot-enabler": true
  }
}
```

### Update

For a marketplace install, run **Chat: Update Plugins**. For a local-folder
install, uninstall the plugin, update the checkout, and reinstall the `plugin/`
folder. Start a new chat after updating.

### WSL

From the WSL shell, `cd` to the project and run `code .` to open a **WSL
window**. Do not open it via `\\wsl.localhost`; Node, Git, dependencies, and
the workspace must be available in the WSL environment. Use the **Copilot**
harness (default). The Local harness is untested.

### Fallback without plugins

From a checkout of this repository, with Node 22 installed, run:

```sh
npm run export-skills -- /absolute/path/to/target-repo
```

This copies the bundled skills into `.github/skills/`, the three custom agents
into `.github/agents/`, and the branch guard and its configuration into
`.github/hooks/`. It does not require `npm install`. Existing files are never
overwritten: remove or move previously exported files before updating, and
preserve any local customizations. Commit the exported files in the target
repository before running the agent, so its clean-tree preflight can pass.
Open that repository in VS Code, enable the relevant agent/skill/hook features
per your organization's policy, and select the `spfx-copilot-enabler` agent.
The branch guard blocks supported file-edit tools outside `copilot/` branches
except for `.spfx-copilot/` artifacts; terminal commands are not guarded.

## Example run

For a recorded run, see the [My Approvals transcript](corpus/realistic-my-approvals/e2e/transcript.md),
[plan](corpus/realistic-my-approvals/e2e/plan.json),
[report](corpus/realistic-my-approvals/e2e/report.md), and
[patches](corpus/realistic-my-approvals/e2e/patches/). The example scored
75/100, generated `showMyApprovals`, passed the final build and full-branch
regression review, and still recorded tenant-site and Fluent v8 TODOs. It was
deployed and tested in a Microsoft 365 tenant; that test found the full-screen
and sizing issues fixed in #45 and #47 and the Fluent v8 dark theme limitation.

To run on your own project:

1. Open the clean project in VS Code, use the **Copilot** harness (default) and the
   `spfx-copilot-enabler` agent, and ask: “Analyze this SPFx project and add a
   Copilot UX component for my webpart.” Select a webpart if asked.
2. Review detection, analysis, the score, reviewer suggestions, and the proposed
   plan in `.spfx-copilot/plan.json`. Check tool inputs, property mappings,
   host removals, service behavior, publisher metadata, and agent instructions.
   The agent must stop for your explicit `yes` to the exact validated plan.
3. After approval, the agent creates a `copilot/<webpart>` branch, runs the
   baseline, extracts the shared UX, invokes independent reviewers, generates
   the adapter and declarative agent, and builds/tests the result. If a
   required stage fails, resolve the reported problem before continuing.
4. Review the commits, `.spfx-copilot/report.md`, and all TODOs. A successful
   local build is not a tenant validation.

## Deploy and test in your tenant

1. Review the generated files, service connections, publisher details, and
   report. Resolve TODOs and run the project's production build/package command
   (for the example, `npm run build`); locate the resulting `.sppkg` under
   `sharepoint/solution/`.
2. Upload the package to the tenant SharePoint App Catalog and deploy it.
   Have a tenant administrator review and approve any requested API access.
3. Install or make the generated declarative agent available to the test users
   in Microsoft 365 Copilot. Follow your tenant's app deployment policies.
4. In Copilot, invoke each tool with representative prompts and verify the
   data, permissions, inline and full-screen behavior, and links. Also test the
   original webpart on SharePoint to check for regressions.

## Known limitations

- Copilot resolves site-based data on the tenant home site, not necessarily
  the site hosting the original webpart. Required lists/data and permissions
  must exist there; validate them in the tenant.
- If the SPFx project is in a subfolder of its Git repository (for example,
  `pnp/sp-dev-fx-webparts` samples), the report's deterministic Copilot checks
  currently scan no files and report no TODOs (#55). Review the Copilot adapter
  and shared UX manually until this is fixed.
- Fluent UI v8 dark theme is not mapped to the Copilot host theme.
- Teams hosts are removed from the webpart manifest because the Copilot
  component cannot currently be packaged with those hosts.
- Generated publisher details can be placeholders. Supply and review valid
  publisher metadata; changes to `config/package-solution.json` need explicit
  plan approval.
- Agent-written plans and generated code require human review. Reviewers,
  builds, and scores are aids, not guarantees of correctness or security.

For development, corpus cases, and releases, see [CONTRIBUTING.md](CONTRIBUTING.md).
