import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Project } from "ts-morph";
import { afterEach, expect, test } from "vitest";
import { analyzeDataAccess } from "./dataAccess.js";

const corpusRoot = new URL("../../../../corpus/", import.meta.url);
const temporaryRoots: string[] = [];
const ignoredDirectories = new Set([
  ".git",
  "dist",
  "lib",
  "lib-commonjs",
  "node_modules",
  "release",
  "sharepoint",
  "temp",
]);

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "spfx-data-access-"));
  temporaryRoots.push(path);
  return path;
}

async function sourcePaths(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .filter(
        (entry) => !entry.isDirectory() || !ignoredDirectories.has(entry.name),
      )
      .map(async (entry) => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return sourcePaths(path);
        return /\.(?:tsx?|jsx?)$/i.test(entry.name) ? [path] : [];
      }),
  );
  return nested.flat();
}

async function analyze(repo: string) {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: true },
  });
  project.addSourceFilesAtPaths(await sourcePaths(repo));
  return analyzeDataAccess(project, repo);
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("reports approvals Graph reads, writes, user scope, and write buttons", async () => {
  const repo = new URL("approvals-list/", corpusRoot).pathname;
  const result = await analyze(repo);
  const expected = JSON.parse(
    await readFile(
      new URL("approvals-list/expected/analysis.json", corpusRoot),
      "utf8",
    ),
  ) as {
    dataAccess: unknown;
    apiPermissions: unknown;
    interactivity: unknown;
  };

  expect(result).toEqual({
    dataAccess: expected.dataAccess,
    apiPermissions: expected.apiPermissions,
    interactivity: expected.interactivity,
  });
  expect(result.dataAccess).toEqual([
    expect.objectContaining({
      client: "fetch",
      endpoint: "https://graph.microsoft.com/v1.0/me/approval/pendingApprovals",
      method: "GET",
      userScoped: true,
    }),
    expect.objectContaining({
      client: "fetch",
      endpoint:
        "https://graph.microsoft.com/v1.0/me/approval/pendingApprovals/{…}/approve",
      method: "POST",
      userScoped: true,
    }),
    expect.objectContaining({
      client: "fetch",
      endpoint:
        "https://graph.microsoft.com/v1.0/me/approval/pendingApprovals/{…}/reject",
      method: "POST",
      userScoped: true,
    }),
  ]);
  expect(result.interactivity).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "button-write",
        description: expect.stringContaining("POST"),
      }),
    ]),
  );
});

test("CTA has no data access or write interactivity", async () => {
  const repo = new URL("cta-button/", corpusRoot).pathname;
  const result = await analyze(repo);
  const expected = JSON.parse(
    await readFile(
      new URL("cta-button/expected/analysis.json", corpusRoot),
      "utf8",
    ),
  ) as {
    dataAccess: unknown;
    apiPermissions: unknown;
    interactivity: unknown;
  };

  expect(result).toEqual({
    dataAccess: expected.dataAccess,
    apiPermissions: expected.apiPermissions,
    interactivity: expected.interactivity,
  });
  expect(result).toEqual({
    dataAccess: [],
    apiPermissions: [],
    interactivity: [],
  });
});

test("reports Graph calls and declared permissions in webpart-only-good", async () => {
  const repo = new URL("webpart-only-good/", corpusRoot).pathname;
  const result = await analyze(repo);
  const expected = JSON.parse(
    await readFile(
      new URL("webpart-only-good/expected/analysis.json", corpusRoot),
      "utf8",
    ),
  ) as {
    dataAccess: unknown;
    apiPermissions: unknown;
    interactivity: unknown;
  };

  expect(result).toEqual({
    dataAccess: expected.dataAccess,
    apiPermissions: expected.apiPermissions,
    interactivity: expected.interactivity,
  });
  expect(result.dataAccess.length).toBeGreaterThan(0);
  expect(result.dataAccess).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        client: "MSGraphClientV3",
        endpoint: "/me/drive/special/approot",
        method: "GET",
        userScoped: true,
      }),
      expect.objectContaining({
        client: "MSGraphClientV3",
        endpoint: "/me/drive/special/approot:/personal-links-v1.json:/content",
        method: "PUT",
        userScoped: true,
      }),
    ]),
  );
  expect(result.apiPermissions).toEqual([
    expect.objectContaining({
      permission: "Microsoft Graph / Files.ReadWrite.AppFolder",
    }),
  ]);
});

test("ignores data-access and write interactivity found only in scripts", async () => {
  const repo = await temporaryDirectory();
  await mkdir(join(repo, "src"), { recursive: true });
  await mkdir(join(repo, "scripts"), { recursive: true });
  await writeFile(
    join(repo, "src/sample.ts"),
    `fetch("/src-write", { method: "POST" });`,
  );
  await writeFile(
    join(repo, "scripts/deploy.tsx"),
    `fetch("/script-write", { method: "POST" });
export function Deploy() {
  return <button onClick={() => fetch("/script-button", { method: "POST" })}>Deploy</button>;
}`,
  );

  const result = await analyze(repo);

  expect(result.dataAccess.map(({ endpoint }) => endpoint)).toEqual([
    "/src-write",
  ]);
  expect(result.interactivity).toEqual([
    expect.objectContaining({
      kind: "write-call",
      description: "POST /src-write",
    }),
  ]);
});

test("detects clients, permission requests, forms, and submit writes", async () => {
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
    `declare class AadHttpClient { post(url: string): void; }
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

  const result = await analyze(repo);
  const clients = result.dataAccess.map((finding) => finding.client);
  expect(clients).toEqual(
    expect.arrayContaining([
      "SPHttpClient",
      "MSGraphClientV3",
      "AadHttpClient",
      "PnPjs",
      "fetch",
    ]),
  );
  expect(result.dataAccess).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        endpoint: "/me/messages",
        method: "GET",
        userScoped: true,
      }),
      expect.objectContaining({
        endpoint: "https://example.test/items/{…}",
        method: "PUT",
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
  expect(result.apiPermissions).toEqual([
    expect.objectContaining({
      permission: "Microsoft Graph / Sites.Read.All",
      evidence: [
        expect.objectContaining({ file: "config/package-solution.json" }),
      ],
    }),
  ]);
  expect(result.interactivity).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "form" }),
      expect.objectContaining({ kind: "submit-handler" }),
      expect.objectContaining({ kind: "button-write" }),
    ]),
  );
});

test("retains static endpoint portions around dynamic template and concatenation expressions", async () => {
  const repo = await temporaryDirectory();
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(
    join(repo, "src/sample.ts"),
    `declare const base: string, id: string, other: string;
const path = "/items/";
const dynamicPath = \`\${base}/items/\${id}/details\`;
fetch(\`\${base}/_api/\${id}/tail\`);
fetch(\`/start/\${id}/middle/\${other}/end\`);
fetch(base + "/items/" + id + "/details");
fetch("/items/" + (id + "/details"));
fetch(path + id + "/end");
fetch(dynamicPath);
fetch(\`/literal/\${"value"}/end\`);
fetch(\`/\${"literal"}/\${path}/\${id}/end\`);
fetch("/plain");
`,
  );

  const result = await analyze(repo);
  expect(result.dataAccess.map((finding) => finding.endpoint)).toEqual([
    "{…}/_api/{…}/tail",
    "/start/{…}/middle/{…}/end",
    "{…}/items/{…}/details",
    "/items/{…}/details",
    "/items/{…}/end",
    "{…}/items/{…}/details",
    "/literal/value/end",
    "/{…}/{…}/{…}/end",
    "/plain",
  ]);
});

test("detects clients from declared field, parameter and variable types without resolving imports", async () => {
  const repo = await temporaryDirectory();
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(
    join(repo, "src/sample.ts"),
    `import type { AadHttpClient, SPHttpClient, MSGraphClientV3, HttpClient } from "unavailable";
class Service {
  private flowHttpClient!: AadHttpClient;
  private site!: SPHttpClient;
  private graph!: MSGraphClientV3;
  private generic!: HttpClient;
  read(aad: AadHttpClient, site: SPHttpClient, graph: MSGraphClientV3, generic: HttpClient) {
    const aadVar: AadHttpClient = aad;
    const siteVar: SPHttpClient = site;
    const graphVar: MSGraphClientV3 = graph;
    const genericVar: HttpClient = generic;
    this.flowHttpClient.get("https://api.flow.microsoft.com/one");
    this.site.get("/site");
    this.graph.api("/me").get();
    this.generic.get("/generic");
    aad.get("/aad-param");
    site.get("/site-param");
    graph.api("/graph-param").get();
    generic.get("/generic-param");
    aadVar.get("/aad-var");
    siteVar.get("/site-var");
    graphVar.api("/graph-var").get();
    genericVar.get("/generic-var");
    this["flowHttpClient"].fetch("/flow-write", {}, { method: "POST" });
    generic.fetch("/generic-default", {});
    const unrelated: FakeHttpClient = {} as FakeHttpClient;
    unrelated.get("/not-a-client");
  }
}
class Unrelated {
  private flowHttpClient!: Different;
  read(aad: Different) {
    this.flowHttpClient.get("/wrong-field");
    aad.get("/wrong-param");
  }
}
class ParameterProperty {
  constructor(private client: AadHttpClient) {}
  read() { this.client.get("/parameter-property"); }
}
`,
  );

  const result = await analyze(repo);
  expect(
    result.dataAccess.map(({ client, endpoint, method }) => [
      client,
      endpoint,
      method,
    ]),
  ).toEqual([
    ["AadHttpClient", "https://api.flow.microsoft.com/one", "GET"],
    ["SPHttpClient", "/site", "GET"],
    ["MSGraphClientV3", "/me", "GET"],
    ["fetch", "/generic", "GET"],
    ["AadHttpClient", "/aad-param", "GET"],
    ["SPHttpClient", "/site-param", "GET"],
    ["MSGraphClientV3", "/graph-param", "GET"],
    ["fetch", "/generic-param", "GET"],
    ["AadHttpClient", "/aad-var", "GET"],
    ["SPHttpClient", "/site-var", "GET"],
    ["MSGraphClientV3", "/graph-var", "GET"],
    ["fetch", "/generic-var", "GET"],
    ["AadHttpClient", "/flow-write", "POST"],
    ["fetch", "/generic-default", "GET"],
    ["AadHttpClient", "/parameter-property", "GET"],
  ]);
});

test("reports dynamic poll PnPjs reads and writes through a class field", async () => {
  const repo = await temporaryDirectory();
  await mkdir(join(repo, "src/services"), { recursive: true });
  await writeFile(
    join(repo, "src/services/SharePointService.ts"),
    `import { SPFI, spfi, SPFx } from "@pnp/sp";
const POLLS_LIST_NAME = "Polls";
const POLL_ANSWERS_LIST_NAME = "Poll Answers";
const ANSWERS_PAGE_SIZE = 1000;
class SharePointService {
  private _sp: SPFI;
  constructor(context: unknown) {
    this._sp = spfi().using(SPFx(context));
  }
  async getActivePoll() {
    return await this._sp.web.lists.getByTitle(POLLS_LIST_NAME)
      .items.filter("IsActive eq 1").top(1)();
  }
  async getUserVote() {
    const pages = this._sp.web.lists.getByTitle(POLL_ANSWERS_LIST_NAME)
      .items.select("PollId", "Title", "Answer").orderBy("Id", true).top(ANSWERS_PAGE_SIZE);
    for await (const page of pages) { console.log(page); }
  }
  async submitVote() {
    await this._sp.web.lists.getByTitle(POLL_ANSWERS_LIST_NAME).items.add({ Answer: "yes" });
  }
  async getPollResults() {
    const pages = this._sp.web.lists.getByTitle(POLL_ANSWERS_LIST_NAME)
      .items.select("PollId", "Answer").orderBy("Id", true).top(ANSWERS_PAGE_SIZE);
    for await (const page of pages) { console.log(page); }
  }
}`,
  );
  const result = await analyze(repo);
  expect(result.dataAccess).toEqual([
    expect.objectContaining({
      client: "PnPjs",
      method: "GET",
      endpoint: expect.stringContaining("getByTitle(POLLS_LIST_NAME)"),
    }),
    expect.objectContaining({
      client: "PnPjs",
      method: "GET",
      endpoint: expect.stringContaining("getByTitle(POLL_ANSWERS_LIST_NAME)"),
    }),
    expect.objectContaining({
      client: "PnPjs",
      method: "POST",
      endpoint: expect.stringContaining("getByTitle(POLL_ANSWERS_LIST_NAME)"),
    }),
    expect.objectContaining({
      client: "PnPjs",
      method: "GET",
      endpoint: expect.stringContaining("getByTitle(POLL_ANSWERS_LIST_NAME)"),
    }),
  ]);
  expect(
    result.dataAccess.every(
      ({ evidence }) =>
        evidence[0].file === "src/services/SharePointService.ts",
    ),
  ).toBe(true);
});

test("recognizes scoped PnPjs fields and invokable reads without unrelated calls", async () => {
  const repo = await temporaryDirectory();
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(
    join(repo, "src/sample.ts"),
    `class Typed {
  private sp!: SPFI;
  private graph!: GraphFI;
  read() {
    this.sp.web.lists.getByTitle("Typed").items.top(1)();
    this.graph.api("/me/events").top(1)();
  }
}
class Assigned {
  private client: unknown;
  initialize() { this.client = graphfi().using(config); }
  read() { this["client"].api("/events").get(); }
}
class Initialized {
  private client = spfi().using(config);
  read() { this.client.web.lists.getByTitle("Initialized").items.add({}); }
}
class AssignedWithoutDeclaration {
  initialize() { this.client = spfi().using(config); }
  read() { this.client.web.lists.getByTitle("All").items(); }
}
class Other {
  private client!: OtherClient;
  read() { this.client.api("/not-pnp").top(1)(); this.client.get("/not-pnp"); }
}
class UnusedQuery {
  private sp!: SPFI;
  async read() {
    const pages = this.sp.web.lists.getByTitle("Unused").items.top(1);
    for await (const page of this.sp.web.lists.getByTitle("Paged").items) { console.log(page); }
  }
}
`,
  );
  const result = await analyze(repo);
  expect(
    result.dataAccess.map(({ client, method, endpoint }) => [
      client,
      method,
      endpoint,
    ]),
  ).toEqual([
    ["PnPjs", "GET", 'this.sp.web.lists.getByTitle("Typed").items.top(1)'],
    ["PnPjs", "GET", "/me/events"],
    ["PnPjs", "GET", "/events"],
    ["PnPjs", "POST", 'this.client.web.lists.getByTitle("Initialized").items'],
    ["PnPjs", "GET", 'this.client.web.lists.getByTitle("All").items'],
    ["PnPjs", "GET", 'this.sp.web.lists.getByTitle("Paged").items'],
  ]);
});

test("finds the flow calls in realistic my approvals", async () => {
  const repo = new URL("realistic-my-approvals/", corpusRoot).pathname;
  const result = await analyze(repo);
  const flow = result.dataAccess.filter(
    (finding) =>
      finding.client === "AadHttpClient" &&
      finding.endpoint.includes("api.flow.microsoft.com"),
  );
  expect(flow).toHaveLength(2);
  expect(flow.every((finding) => finding.method === "GET")).toBe(true);
});
