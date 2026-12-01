import * as React from "react";
import { BaseClientSideWebPart } from "@microsoft/sp-webpart-base";
import { Announcements } from "./Announcements";

export default class AnnouncementsWebPart extends BaseClientSideWebPart<Record<string, unknown>> {
  public render(): void {
    React.createElement(Announcements);
  }
}
