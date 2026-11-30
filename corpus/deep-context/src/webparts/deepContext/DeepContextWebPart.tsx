import * as React from "react";
import * as ReactDom from "react-dom";
import { DisplayMode } from "@microsoft/sp-core-library";
import { BaseClientSideWebPart } from "@microsoft/sp-webpart-base";

type Props = { context: unknown; displayMode: DisplayMode };

function LevelFour({ context, displayMode }: Props): React.ReactElement {
  return (
    <span>
      {String(context)} ({displayMode})
    </span>
  );
}

function LevelThree({ context, displayMode }: Props): React.ReactElement {
  return <LevelFour context={context} displayMode={displayMode} />;
}

function LevelTwo({ context, displayMode }: Props): React.ReactElement {
  return <LevelThree context={context} displayMode={displayMode} />;
}

function LevelOne({ context, displayMode }: Props): React.ReactElement {
  return <LevelTwo context={context} displayMode={displayMode} />;
}

export default class DeepContextWebPart extends BaseClientSideWebPart<
  Record<string, never>
> {
  public render(): void {
    const component =
      this.displayMode === DisplayMode.Read ? (
        <LevelOne context={this.context} displayMode={this.displayMode} />
      ) : (
        <LevelOne context={this.context} displayMode={this.displayMode} />
      );
    ReactDom.render(component, this.domElement);
  }
}
