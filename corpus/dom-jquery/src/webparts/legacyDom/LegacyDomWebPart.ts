import { BaseClientSideWebPart } from "@microsoft/sp-webpart-base";
import { setLegacyMessage } from "./LegacyDom";

export default class LegacyDomWebPart extends BaseClientSideWebPart<Record<string, unknown>> {
  public render(): void {
    setLegacyMessage(this.domElement);
  }
}
