import { readFile } from "node:fs/promises";
import { URL } from "node:url";

const tag = process.argv[2] ?? "";
const manifest = JSON.parse(
  await readFile(new URL("../plugin/plugin.json", import.meta.url), "utf8"),
);
if (
  !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(
    tag,
  ) ||
  tag.slice(1) !== manifest.version
) {
  console.error(
    `Release tag ${JSON.stringify(tag)} must match plugin version ${JSON.stringify(manifest.version)}`,
  );
  process.exitCode = 1;
}
