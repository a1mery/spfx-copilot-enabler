import type { PropertyMapping } from "../../artifact-types/plan.js";

function mappedBindings(
  mappings: PropertyMapping[],
): { property: string; source: string }[] {
  return mappings.flatMap(({ property, category, mapping }) => {
    if (category === "toolInput")
      return [
        {
          property,
          source: `${JSON.stringify(property)}: this.properties[${JSON.stringify(property)}],`,
        },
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
      return [{ property, source: `${JSON.stringify(property)}: mode,` }];
    if (/\bhostContext\.theme\b/i.test(mapping))
      return [
        {
          property,
          source: `${JSON.stringify(property)}: this.hostContext.theme,`,
        },
      ];
    throw new Error(
      `Unsupported host-derived mapping for "${property}": identify hostContext.displayMode or hostContext.theme.`,
    );
  });
}

export function adapterPropNames(mappings: PropertyMapping[]): string[] {
  return [
    ...new Set([
      "mode",
      "onOpenLink",
      "canRequestFullScreen",
      "onRequestFullScreen",
      ...mappedBindings(mappings).map(({ property }) => property),
    ]),
  ];
}

export function adapterSource(
  name: string,
  mappings: PropertyMapping[],
  themeProvider: boolean,
  fluentV9: boolean,
): string {
  const bindings = mappedBindings(mappings).map(({ source }) => source);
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
  const errorMessage = `"Unable to load this Copilot component. " + this._serviceError`;
  const errorBar = fluentV9
    ? `React.createElement(MessageBar, { intent: "error" }, React.createElement(MessageBarBody, null, ${errorMessage}))`
    : `React.createElement(MessageBar, { messageBarType: MessageBarType.error }, ${errorMessage})`;
  return `import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
${fluentV9 ? `import { MessageBar, MessageBarBody } from "@fluentui/react-components";` : `import { MessageBar, MessageBarType } from "@fluentui/react";`}
import { BaseCopilotComponent } from "@microsoft/sp-copilot-component";
import type { I${name}CopilotComponentProperties } from "./${name}CopilotComponentProperties";
import { ${name}App } from "../../shared/components/${name}App";
${themeProvider ? `import { ${name}ThemeProvider } from "../../shared/components/${name}ThemeProvider";` : ""}

type AppProps = React.ComponentProps<typeof ${name}App>;
type ServiceProps = Omit<AppProps, ${excluded}>;

export default class ${name}CopilotComponent extends BaseCopilotComponent<I${name}CopilotComponentProperties> {
  private _root: Root | undefined;
  private _services: ServiceProps | undefined;
  private _serviceError: string | undefined;

  // TODO: Construct the shared app's services and callbacks from the Copilot context.
  private async createServices(): Promise<ServiceProps> {
    throw new Error("Complete createServices() before using this component.");
  }

  protected async onInit(): Promise<void> {
    try {
      this._services = await this.createServices();
    } catch (error) {
      this._serviceError = error instanceof Error ? error.message : String(error);
    }
  }

  protected render(): void {
    const content = this._serviceError !== undefined
      ? ${errorBar}
      : this._services ? this.renderApp(this._services) : undefined;
    if (!content) return;
    const theme = this.hostContext.theme === "dark" ? "dark" : "light";
    const element = ${themeProvider ? `React.createElement(${name}ThemeProvider, { targetDocument: this.context.domElement.ownerDocument, theme }, content)` : `React.createElement("div", { "data-theme": theme }, content)`};
    if (!this._root) this._root = createRoot(this.context.domElement);
    this._root.render(element);
  }

  private renderApp(services: ServiceProps): React.ReactElement {
    const mode = this.hostContext.displayMode === "fullscreen" ? "full" : "compact";
    const canRequestFullScreen = mode === "compact" && (this.hostContext.availableDisplayModes || []).indexOf("fullscreen") >= 0;
    const props = {
      ...services,
      mode: mode as "full" | "compact",
      ${bindings.join("\n      ")}
      canRequestFullScreen,
      onRequestFullScreen: canRequestFullScreen ? async (): Promise<void> => {
        const result = await this.requestDisplayModeAsync("fullscreen");
        if (result.mode !== "fullscreen") throw new Error("Copilot did not enter fullscreen mode.");
      } : undefined,
      onOpenLink: async (url: string): Promise<void> => {
        const result = await this.context.copilotBridge.openLinkAsync(url);
        if (result.isError) throw new Error("Copilot could not open this link.");
      }
    };
    return React.createElement(${name}App, props);
  }

  protected async onTeardown(reason?: string): Promise<void> {
    this._root?.unmount();
    this._root = undefined;
    this._services = undefined;
    this._serviceError = undefined;
    await super.onTeardown(reason);
  }
}
`;
}
