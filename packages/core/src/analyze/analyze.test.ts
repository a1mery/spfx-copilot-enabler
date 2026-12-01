import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { analyzeProject } from "./analyze.js";

const corpusRoot = new URL("../../../../corpus/", import.meta.url);
const temporaryRoots: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "spfx-analyze-"));
  temporaryRoots.push(path);
  return path;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("approvals-list reports Graph reads, writes, user scope, and write buttons", async () => {
  const repo = new URL("approvals-list/", corpusRoot);
  const artifact = await analyzeProject({ repo: repo.pathname });
  const expected = JSON.parse(
    await readFile(
      new URL("approvals-list/expected/analysis.json", corpusRoot),
      "utf8",
    ),
  ) as unknown;
  const reads = artifact.dataAccess.filter(
    (finding) => finding.method === "GET",
  );
  const writes = artifact.dataAccess.filter(
    (finding) => finding.method === "POST",
  );

  expect(artifact.webpart).toBe("PendingApprovalsWebPart");
  expect(artifact).toEqual(expected);
  expect(reads).toEqual([
    expect.objectContaining({
      client: "fetch",
      endpoint: "https://graph.microsoft.com/v1.0/me/approval/pendingApprovals",
      method: "GET",
      userScoped: true,
    }),
  ]);
  expect(writes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        client: "fetch",
        endpoint:
          "https://graph.microsoft.com/v1.0/me/approval/pendingApprovals/",
        method: "POST",
        userScoped: true,
      }),
      expect.objectContaining({
        endpoint:
          "https://graph.microsoft.com/v1.0/me/approval/pendingApprovals/",
        method: "POST",
        userScoped: true,
      }),
    ]),
  );
  expect(artifact.interactivity).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "button-write",
        description: expect.stringContaining("POST"),
      }),
    ]),
  );
  expect(
    artifact.dataAccess.every((finding) => finding.evidence[0]!.startLine > 0),
  ).toBe(true);
});

test("cta-button has no data access or write interactivity", async () => {
  const artifact = await analyzeProject({
    repo: new URL("cta-button/", corpusRoot).pathname,
  });
  const expected = JSON.parse(
    await readFile(
      new URL("cta-button/expected/analysis.json", corpusRoot),
      "utf8",
    ),
  ) as unknown;

  expect(artifact).toEqual(expected);
  expect(artifact.dataAccess).toEqual([]);
  expect(artifact.apiPermissions).toEqual([]);
  expect(artifact.interactivity).toEqual([]);
});

test("detects supported clients, permissions, forms, and submit writes", async () => {
  const repo = await temporaryDirectory();
  await mkdir(join(repo, "config"), { recursive: true });
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(
    join(repo, "src/sample.ts"),
    `declare class SPHttpClient { get(url: string): void; }
declare class MSGraphClientV3 { api(url: string): { get(): void }; }
declare class AadHttpClient { post(url: string): void; }
declare function spfi(): { web: { lists: { getByTitle(name: string): { items: { add(value: object): void } } } } };
declare function graphfi(): { api(url: string): { get(): void } };
declare const currentUserId: string;
const spClient: SPHttpClient = new SPHttpClient();
const graphClient: MSGraphClientV3 = new MSGraphClientV3();
const aadClient: AadHttpClient = new AadHttpClient();
const sp = spfi();
const graph = graphfi();
export function read() {
  spClient.get("/_api/web/lists");
  graphClient.api("/me/messages").get();
  aadClient.post("https://example.test/submit");
  sp.web.lists.getByTitle("Requests").items.add({ title: "New" });
  sp.web.lists.getByTitle("Requests").items.filter("AuthorId eq " + currentUserId).get();
  sp.web.lists.getByTitle("Requests").items.getById("1").update({ title: "Changed" });
  sp.web.lists.getByTitle("Requests").items.getById("1").delete();
  graph.api("/me/events").get();
  fetch(\`https://example.test/items/\${id}\`, { method: "PUT" });
  fetch("/patch", { method: "PATCH" });
  fetch("/delete", { method: "DELETE" });
}
`,
  );
  await writeFile(
    join(repo, "src/form.tsx"),
    `import * as React from "react";
declare class AadHttpClient { post(url: string): void; }
declare const aadClient: AadHttpClient;
function save() { aadClient.post("/write"); }
export function Form() {
  return <form onSubmit={save}><button onClick={save}>Save</button></form>;
}
`,
  );
  await writeFile(
    join(repo, "config/package-solution.json"),
    JSON.stringify({
      solution: {
        webApiPermissionRequests: [
          { resource: "Microsoft Graph", scope: "Sites.Read.All" },
        ],
      },
    }),
  );

  const artifact = await analyzeProject({ repo });
  const clients = artifact.dataAccess.map((finding) => finding.client);
  expect(clients).toEqual(
    expect.arrayContaining([
      "SPHttpClient",
      "MSGraphClientV3",
      "AadHttpClient",
      "PnPjs",
      "fetch",
    ]),
  );
  expect(artifact.dataAccess).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        endpoint: "/me/messages",
        method: "GET",
        userScoped: true,
      }),
      expect.objectContaining({
        endpoint: "https://example.test/items/",
        method: "PUT",
      }),
      expect.objectContaining({
        client: "PnPjs",
        method: "GET",
        userScoped: true,
      }),
      expect.objectContaining({ client: "PnPjs", method: "PATCH" }),
      expect.objectContaining({ client: "PnPjs", method: "DELETE" }),
      expect.objectContaining({
        client: "PnPjs",
        endpoint: "/me/events",
        method: "GET",
        userScoped: true,
      }),
      expect.objectContaining({ client: "fetch", method: "PATCH" }),
      expect.objectContaining({ client: "fetch", method: "DELETE" }),
    ]),
  );
  expect(artifact.apiPermissions).toEqual([
    expect.objectContaining({
      permission: "Microsoft Graph / Sites.Read.All",
      evidence: [
        expect.objectContaining({ file: "config/package-solution.json" }),
      ],
    }),
  ]);
  expect(artifact.interactivity).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "form" }),
      expect.objectContaining({ kind: "submit-handler" }),
      expect.objectContaining({ kind: "button-write" }),
    ]),
  );
});
