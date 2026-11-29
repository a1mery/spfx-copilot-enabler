export async function getMyPendingApprovals(): Promise<unknown[]> {
  const response = await fetch(
    "https://graph.microsoft.com/v1.0/me/approval/pendingApprovals",
  );
  if (!response.ok) throw new Error("Unable to load pending approvals");
  return (await response.json()).value;
}

export async function approve(id: string): Promise<void> {
  const response = await fetch(
    `https://graph.microsoft.com/v1.0/me/approval/pendingApprovals/${id}/approve`,
    { method: "POST" },
  );
  if (!response.ok) throw new Error("Unable to approve request");
}

export async function reject(id: string): Promise<void> {
  const response = await fetch(
    `https://graph.microsoft.com/v1.0/me/approval/pendingApprovals/${id}/reject`,
    { method: "POST" },
  );
  if (!response.ok) throw new Error("Unable to reject request");
}
