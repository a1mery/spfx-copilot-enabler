import { describe, expect, it } from "vitest";
import { findCopilotTodos } from "./index.js";

type Input = Parameters<typeof findCopilotTodos>[0][number];
const shared = (content: string, file = "src/shared/Poll.tsx"): Input => ({
  file,
  content,
  role: "shared",
});
const adapter = (content: string): Input => ({
  file: "src/copilot/Adapter.tsx",
  content,
  role: "adapter",
});
const checks = (files: Input[]) =>
  findCopilotTodos(files).map((todo) => todo.check);

describe("findCopilotTodos", () => {
  it("reports Fluent v8 without a host-derived dark palette", () => {
    const todos = findCopilotTodos([
      shared(`import { PrimaryButton } from "@fluentui/react";
      export const App = () => <PrimaryButton />;`),
    ]);
    expect(todos).toEqual([
      {
        file: "src/shared/Poll.tsx",
        reason: expect.stringContaining("dark"),
        evidence: [{ file: "src/shared/Poll.tsx", startLine: 1, endLine: 1 }],
        source: "check",
        check: "dark-theme",
      },
    ]);
  });

  it.each([
    `const palette = this.hostContext.theme === "dark" ? darkPalette : lightPalette;
     const theme = createTheme({ palette });`,
    `const darkTheme = createTheme({ palette: { bodyBackground: "#000" } });
     const lightTheme = createTheme({ palette: { bodyBackground: "#fff" } });
     const theme = this.hostContext.theme === "dark" ? darkTheme : lightTheme;
     const view = <ThemeProvider theme={theme} />;`,
    `loadTheme({ palette: this.hostContext.theme === "dark" ? darkPalette : lightPalette });`,
  ])(
    "accepts a host-derived palette passed to a Fluent theme API: %s",
    (code) => {
      expect(
        checks([
          adapter(
            `import { createTheme, loadTheme, ThemeProvider } from "@fluentui/react"; ${code}`,
          ),
        ]),
      ).not.toContain("dark-theme");
    },
  );

  it("does not mistake inversion, an unused palette, comments, or v9 for a dark palette mapping", () => {
    expect(
      checks([
        adapter(`import { createTheme } from "office-ui-fabric-react";
      // createTheme({ palette: this.hostContext.theme });
      const palette = this.hostContext.theme === "dark" ? dark : light;
      createTheme({ palette: light, isInverted: this.hostContext.theme === "dark" });`),
      ]),
    ).toContain("dark-theme");
    expect(
      checks([
        adapter(`import { createTheme } from "@fluentui/react";
      createTheme({ palette: this.hostContext.theme === "dark" ? light : light });`),
      ]),
    ).toContain("dark-theme");
    expect(
      checks([
        adapter(`import { createTheme } from "@fluentui/react";
      createTheme({ palette: this.hostContext.theme === "dark" ? lightOne : lightTwo });`),
      ]),
    ).toContain("dark-theme");
    expect(
      checks([
        shared(`import { createTheme } from "@fluentui/react";
      createTheme({ palette: this.hostContext.theme === "dark" ? darkPalette : lightPalette });`),
        adapter(""),
      ]),
    ).toContain("dark-theme");
    expect(
      checks([
        shared(
          `import { Button } from "@fluentui/react-components"; const v = <Button />;`,
        ),
      ]),
    ).not.toContain("dark-theme");
  });

  it("reports blocking global dialogs with exact lines and ignores strings and methods", () => {
    const todos = findCopilotTodos([
      shared(`// alert("not code")
const text = "window.prompt()";
window.alert("oops");
confirm("sure?");
window.prompt("name");
dialog.alert("custom");`),
    ]);
    expect(todos).toEqual([
      expect.objectContaining({
        check: "blocking-dialog",
        evidence: [3, 4, 5].map((line) => ({
          file: "src/shared/Poll.tsx",
          startLine: line,
          endLine: line,
        })),
      }),
    ]);
  });

  it("does not report shadowed dialog functions or window", () => {
    expect(
      checks([
        shared(`function f(alert: () => void, window: { confirm(): void }) {
      alert(); window.confirm();
    }
    const prompt = () => 1; prompt();`),
      ]),
    ).not.toContain("blocking-dialog");
    expect(
      checks([
        shared(`import alert from "./alert";
          alert(); const { confirm } = customDialogs; confirm();`),
      ]),
    ).not.toContain("blocking-dialog");
  });

  it("finds pageContext web/site and PnP context calls with imports and aliases", () => {
    const todos = findCopilotTodos([
      shared(`import { SPFx as useContext, spfi } from "@pnp/sp";
const a = this.context.pageContext.web.absoluteUrl;
const b = context.pageContext.site.id;
const sp = spfi().using(useContext(context));`),
    ]);
    expect(todos).toEqual([
      expect.objectContaining({
        check: "site-context",
        evidence: [2, 3, 4].map((line) => ({
          file: "src/shared/Poll.tsx",
          startLine: line,
          endLine: line,
        })),
      }),
    ]);
    expect(
      checks([
        shared(
          `import { spfi } from "@pnp/sp"; const sp = spfi(this.context);`,
        ),
      ]),
    ).toContain("site-context");
  });

  it("does not report explicit PnP site URLs or unrelated functions", () => {
    expect(
      checks([
        shared(`import { SPFx, spfi } from "@pnp/sp";
      const url = "https://contoso.sharepoint.com/sites/demo";
      spfi(url).using(SPFx(context)); spfi("https://contoso.example");
      thing.pageContext.user; other.spfi(context);`),
      ]),
    ).not.toContain("site-context");
    expect(
      checks([
        shared(`import { SPFx, spfi } from "@pnp/sp";
      function client(context: unknown, siteUrl: string) {
        return spfi(siteUrl).using(SPFx(context));
      }`),
      ]),
    ).not.toContain("site-context");
    expect(
      checks([shared(`function SPFx(context: unknown) {} SPFx(context);`)]),
    ).not.toContain("site-context");
  });

  it("detects v8 icon usage and requires registration in the adapter", () => {
    const ui = shared(`import { Icon, IconButton } from "@fluentui/react";
      const view = <><Icon iconName="Add" /><IconButton iconProps={{ iconName: "Vote" }} /></>;`);
    expect(
      checks([
        ui,
        adapter(`import { initializeIcons } from "@fluentui/react";`),
      ]),
    ).toContain("unregistered-icons");
    expect(
      checks([
        shared(`import { initializeIcons, Icon } from "@fluentui/react";
      initializeIcons(); const view = <Icon iconName="Add" />;`),
        adapter(""),
      ]),
    ).toContain("unregistered-icons");
    expect(
      checks([
        ui,
        adapter(
          `import { initializeIcons as init } from "@fluentui/react"; init();`,
        ),
      ]),
    ).not.toContain("unregistered-icons");
    expect(
      checks([
        ui,
        adapter(`import { registerIcons } from "@fluentui/react";
      registerIcons({ icons: { Add: <svg />, Vote: <svg /> } });`),
      ]),
    ).not.toContain("unregistered-icons");
    expect(
      checks([
        ui,
        adapter(`import { registerIcons } from "@fluentui/react";
      registerIcons({ icons: { Add: <svg /> } });`),
      ]),
    ).toContain("unregistered-icons");
    expect(
      checks([shared(`const x = <Icon iconName="Add" />;`)]),
    ).not.toContain("unregistered-icons");
    expect(
      checks([
        shared(`import { PrimaryButton } from "@fluentui/react";
      const x = <Custom iconName="Other" />;`),
      ]),
    ).not.toContain("unregistered-icons");
    expect(
      checks([
        shared(`import { IconButton } from "@fluentui/react";
      const props = { iconName: "Add" }; const x = <IconButton iconProps={props} />;`),
      ]),
    ).toContain("unregistered-icons");
    expect(
      checks([
        shared(`import { IconButton } from "@fluentui/react";
      const x = React.createElement(IconButton, { iconProps: { iconName: "Add" } });`),
      ]),
    ).toContain("unregistered-icons");
  });

  it("reproduces the dynamic poll TODOs deterministically", () => {
    const files = [
      shared(`import { IconButton } from "@fluentui/react";
import { spfi, SPFx } from "@pnp/sp";
const sp = spfi().using(SPFx(this.context));
function vote() {
  try { saveVote(); } catch (e) { window.alert("Could not save your vote"); }
}
const button = <IconButton iconProps={{ iconName: "Accept" }} />;`),
      adapter(`export class PollCopilotComponent {}`),
    ];
    const result = findCopilotTodos(files);
    expect(result.map((todo) => todo.check)).toEqual([
      "blocking-dialog",
      "dark-theme",
      "site-context",
      "unregistered-icons",
    ]);
    expect(result.map((todo) => todo.evidence[0]?.startLine)).toEqual([
      5, 1, 3, 7,
    ]);
    expect(findCopilotTodos([...files].reverse())).toEqual(result);
  });
});
