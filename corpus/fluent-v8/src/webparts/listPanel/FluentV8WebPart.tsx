import * as React from "react";
import { BaseClientSideWebPart } from "@microsoft/sp-webpart-base";
import { ListPanel } from "./ListPanel";

export default class FluentV8WebPart extends BaseClientSideWebPart<
  Record<string, never>
> {
  public render(): void {
    React.createElement(ListPanel);
  }
}
