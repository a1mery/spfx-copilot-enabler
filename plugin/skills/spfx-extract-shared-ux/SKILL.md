---
name: spfx-extract-shared-ux
description: Move analyzed SPFx UX into a shared app and separate host behavior behind props or services.
---

# Extract shared UX

Resolve this skill directory from the active installation: the plugin host
provides its installed `skills/spfx-extract-shared-ux` folder, or the fallback
is `.github/skills/spfx-extract-shared-ux` in the user's repository. Set the
command working directory to that folder; script paths below are relative to
it, never to the target project.

1. Confirm the approved `plan.json` and matching `analysis.json` are in the
   artifact directory. Run the deterministic move script:

   ```sh
   node scripts/extract-shared-ux.mjs --repo <repo-path> --out <artifact-dir>
   ```

   The script moves only the UX files approved by the plan, updates imports,
   and creates `src/shared/components/<Name>App.tsx` with a
   `mode: "compact" | "full"` prop. Do not edit the generated bundle or move
   host-only files.

2. Adapt the shared app and moved UX to implement the Copilot host contract,
   not merely to accept extra props. Do this before the refactor commit:
   - Declare `mode: "compact" | "full"`, `canRequestFullScreen?`,
     `onRequestFullScreen?`, and `onOpenLink?` on the shared app props and
     pass them to the components that use them. Do not use type assertions to
     make a component accept props it does not implement.
   - Render an accessible button named "Open full screen" when both
     `canRequestFullScreen` and `onRequestFullScreen` are provided; invoke
     the callback on activation.
   - In compact mode bound the displayed content (for example, the first
     few items); in full mode show the complete existing UX. Pass `mode="full"`
     from the webpart so its behavior remains unchanged.
   - The adapter observes its mount element and requests a debounced inline
     height clamped to 200–720 px. Keep compact content naturally sized.
     In full screen the mount uses `height: 100%`, `overflow: auto`, and
     `box-sizing: border-box`, plus the `spfx-copilot-full` class. Use that
     ancestor class (or an optional `fill` prop) to give the shared root a
     full-height layout, including any theme-provider wrappers, and make
     the list area scrollable. Avoid negative margins that clip headers in
     fixed-height containers. Scope these rules to the Copilot class/prop;
     the webpart must retain its existing layout without it.
   - For each user-facing link, call `onOpenLink(url)` and prevent the default
     navigation when the callback is provided. Otherwise retain the original
     href and navigation behavior, including target attributes.

   Add focused tests for both modes, the button, and both link paths. Verify
   the webpart still behaves as before.

3. Refactor the moved UX so files under `src/shared/` do not import SPFx
   webpart classes, context, property-pane APIs, or host SDKs. Keep the existing
   behavior and Fluent UI version. Do not make unrelated UX or styling changes.

4. Replace host dependencies with the narrowest suitable shared contract:
   - Pass values such as display name, page size, and mode as props.
   - Pass host actions as callbacks, including opening a link, requesting a
     size change, and supplying the host theme.
   - Put data access behind a service interface when the UX owns data
     operations. Keep Graph/SPFx client construction in the webpart adapter.

5. Use the `personal-links` implementation as the reference:
   `corpus/already-dual/src/shared/components/PersonalLinksApp.tsx` defines
   the shared root; `src/shared/services/IPersonalLinksService.ts` defines the
   service contract; `GraphPersonalLinksService.ts` and
   `MemoryPersonalLinksService.ts` are host-independent implementations; and
   `src/webparts/personalLinks/PersonalLinksWebPart.ts` adapts SharePoint
   services, theme, mode, user data, and the open-link callback.
   For the Copilot host, `src/copilotComponents/personalLinks/PersonalLinksCopilotComponent.tsx`
   demonstrates mode/theme mapping and routing host actions through the
   Copilot bridge.

6. Keep `src/webparts/<name>/` as the SharePoint adapter: preserve its
   property pane and lifecycle, initialize host services there, and render the
   shared app with props/callbacks. The shared UX must not depend on the
   webpart. The extraction script does not stage or commit files.

7. After the refactor, run the existing build and tests and verify behavior is
   unchanged. Then commit the completed extraction:

   ```sh
   git add -A -- . || exit 1
   if git diff --cached --quiet -- .spfx-copilot/; then
     git commit -m "refactor: extract shared UX"
   else
     echo "Error: .spfx-copilot/ files are staged; stop and unstage them." >&2
     exit 1
   fi
   ```
