import * as React from "react";

export function LaunchButton(): React.ReactElement {
  return (
    <button
      onClick={() =>
        window.open("https://www.example.com", "_blank", "noopener,noreferrer")
      }
    >
      Open project
    </button>
  );
}
