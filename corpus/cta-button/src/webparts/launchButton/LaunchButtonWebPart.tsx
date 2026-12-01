import * as React from "react";
import { BaseClientSideWebPart } from "@microsoft/sp-webpart-base";
import { LaunchButton } from "./components/LaunchButton";

export default class LaunchButtonWebPart extends BaseClientSideWebPart<Record<string, unknown>> {
  public render(): void {
    React.createElement(LaunchButton);
  }
}
