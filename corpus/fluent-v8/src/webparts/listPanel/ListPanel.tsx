import * as React from "react";
import { DetailsList, Panel } from "@fluentui/react";

export function ListPanel(): React.ReactElement {
  return (
    <Panel isOpen>
      <DetailsList items={[{ key: "one", name: "Example" }]} />
    </Panel>
  );
}
