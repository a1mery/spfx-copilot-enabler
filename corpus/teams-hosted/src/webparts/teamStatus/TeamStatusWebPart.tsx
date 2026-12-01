import * as React from "react";
import { BaseClientSideWebPart } from "@microsoft/sp-webpart-base";
import { TeamStatus } from "./TeamStatus";

export default class TeamStatusWebPart extends BaseClientSideWebPart<Record<string, unknown>> {
  public render(): void {
    React.createElement(TeamStatus);
  }
}
