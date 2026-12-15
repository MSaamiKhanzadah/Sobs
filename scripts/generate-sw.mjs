import { readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";

const root = new URL("../dist/", import.meta.url);
async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const groups = await Promise.all(
    entries.map((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
    ),
  );
  return groups.flat();
}
const { fileURLToPath } = await import("node:url");
const dir = fileURLToPath(root);
const assets = (await files(dir)).filter((f) => !f.endsWith("sw.js"));
const hash = createHash("sha256");
for (const asset of assets) hash.update(await readFile(asset));
const paths = assets.map((f) => "/" + relative(dir, f).replaceAll("\\", "/"));
const source = await readFile(
  new URL("../public/sw.js", import.meta.url),
  "utf8",
);
hash.update(source);
const version = hash.digest("hex").slice(0, 12);
if (!source.includes("const CACHE =") || !source.includes("const PRECACHE =")) {
  throw new Error("Service worker template is missing its cache declarations.");
}
await writeFile(
  join(dir, "sw.js"),
  source
    .replace(
      /const CACHE = [\s\S]*?;/,
      `const CACHE = ${JSON.stringify("sobs-shell-" + version)};`,
    )
    .replace(
      /const PRECACHE = [\s\S]*?;/,
      `const PRECACHE = ${JSON.stringify(["/", ...paths])};`,
    ),
);
console.log(`Offline app shell prepared: ${paths.length} files.`);
