import * as React from "react";
import { approve, getMyPendingApprovals, reject } from "../services/approvals";

export function PendingApprovals(): React.ReactElement {
  const [items, setItems] = React.useState<unknown[]>([]);

  React.useEffect(() => {
    void getMyPendingApprovals().then(setItems);
  }, []);

  return (
    <section aria-label="My pending approvals">
      <h2>My pending approvals</h2>
      {items.map((item: any) => (
        <div key={item.id}>
          <span>{item.displayName}</span>
          <button onClick={() => void approve(item.id)}>Approve</button>
          <button onClick={() => void reject(item.id)}>Reject</button>
        </div>
      ))}
    </section>
  );
}
