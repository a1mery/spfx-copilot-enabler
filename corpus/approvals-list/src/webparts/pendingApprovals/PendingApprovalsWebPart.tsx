import * as React from "react";
import { BaseClientSideWebPart } from "@microsoft/sp-webpart-base";
import { PendingApprovals } from "./components/PendingApprovals";

export default class PendingApprovalsWebPart extends BaseClientSideWebPart<Record<string, unknown>> {
  public render(): void {
    React.createElement(PendingApprovals);
  }
}
