import * as React from "react";
import { Button } from "@fluentui/react-components";

export function PersonalLinksApp(): React.ReactElement {
  return (
    <section>
      <h2>Personal links</h2>
      <Button
        onClick={() =>
          window.open(
            "https://www.microsoft.com",
            "_blank",
            "noopener,noreferrer",
          )
        }
      >
        Open Microsoft
      </Button>
    </section>
  );
}
