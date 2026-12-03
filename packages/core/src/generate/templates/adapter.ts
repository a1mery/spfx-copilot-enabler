import type { PropertyMapping } from "../../artifact-types/plan.js";

export function adapterSource(
  name: string,
  mappings: PropertyMapping[],
  themeProvider: boolean,
): string {
  const bindings = mappings.flatMap(({ property, category, mapping }) => {
    if (category === "toolInput")
      return [
        `${JSON.stringify(property)}: this.properties[${JSON.stringify(property)}],`,
      ];
    if (category !== "hostDerived") return [];
    if (property === "mode" && /\bhostContext\.displayMode\b/i.test(mapping))
      return [];
    if (
      property === "experienceMode" &&
      /\bCopilot host display mode\b/i.test(mapping)
    )
      return [];
    if (/\bhostContext\.displayMode\b/i.test(mapping))
      return [`${JSON.stringify(property)}: mode,`];
    if (/\bhostContext\.theme\b/i.test(mapping))
      return [`${JSON.stringify(property)}: this.hostContext.theme,`];
    throw new Error(
      `Unsupported host-derived mapping for "${property}": identify hostContext.displayMode or hostContext.theme.`,
    );
  });
  const excluded = [
    ...new Set([
      "mode",
      "onOpenLink",
      "onRequestFullScreen",
      "canRequestFullScreen",
      ...mappings.map(({ property }) => property),
    ]),
  ]
    .map((property) => JSON.stringify(property))
    .join(" | ");
  return `import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { BaseCopilotComponent } from "@microsoft/sp-copilot-component";
import type { I${name}CopilotComponentProperties } from "./${name}CopilotComponentProperties";
import { ${name}App } from "../../shared/components/${name}App";
${themeProvider ? `import { ${name}ThemeProvider } from "../../shared/components/${name}ThemeProvider";` : ""}

type AppProps = React.ComponentProps<typeof ${name}App>;
type ServiceProps = Omit<AppProps, ${excluded}>;

export default class ${name}CopilotComponent extends BaseCopilotComponent<I${name}CopilotComponentProperties> {
  private _root: Root | undefined;
  private _services: ServiceProps | undefined;

  // TODO: Construct the shared app's services and callbacks from the Copilot context.
  private async createServices(): Promise<ServiceProps> {
    throw new Error("Complete createServices() before using this component.");
  }

  protected async onInit(): Promise<void> {
    this._services = await this.createServices();
  }

  protected render(): void {
    if (!this._services) return;
    const mode = this.hostContext.displayMode === "fullscreen" ? "full" : "compact";
    const theme = this.hostContext.theme === "dark" ? "dark" : "light";
    const canRequestFullScreen = mode === "compact" && (this.hostContext.availableDisplayModes || []).indexOf("fullscreen") >= 0;
    const props = {
      ...this._services,
      mode: mode as "full" | "compact",
      ${bindings.join("\n      ")}
      canRequestFullScreen,
      onRequestFullScreen: canRequestFullScreen ? async (): Promise<void> => { await this.requestDisplayModeAsync("fullscreen"); } : undefined,
      onOpenLink: async (url: string): Promise<void> => {
        const result = await this.context.copilotBridge.openLinkAsync(url);
        if (result.isError) throw new Error("Copilot could not open this link.");
      }
    };
    const app = React.createElement(${name}App, props);
    const element = ${themeProvider ? `React.createElement(${name}ThemeProvider, { targetDocument: this.context.domElement.ownerDocument, theme }, app)` : `React.createElement("div", { "data-theme": theme }, app)`};
    if (!this._root) this._root = createRoot(this.context.domElement);
    this._root.render(element);
  }

  protected async onTeardown(reason?: string): Promise<void> {
    this._root?.unmount();
    this._root = undefined;
    this._services = undefined;
    await super.onTeardown(reason);
  }
}
`;
}
