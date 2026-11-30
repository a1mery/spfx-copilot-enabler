import $ from "jquery";

export function setLegacyMessage(element: HTMLElement): void {
  $(element).find(".message").text("Updated with jQuery");
}
