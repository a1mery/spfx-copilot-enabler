import { Version } from "@microsoft/sp-core-library";
import { BaseClientSideWebPart } from "@microsoft/sp-webpart-base";
import * as React from "react";
import * as ReactDom from "react-dom";
import { PersonalLinksApp } from "./components/PersonalLinksApp";

export default class PersonalLinksWebPart extends BaseClientSideWebPart<
  Record<string, never>
> {
  public render(): void {
    ReactDom.render(React.createElement(PersonalLinksApp), this.domElement);
  }

  protected get dataVersion(): Version {
    return Version.parse("1.0");
  }
}
