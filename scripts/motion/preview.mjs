// The private comparison pages. Builds Browse with a private entry in memory, never touches dist or the catalog.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const reviews = [
  ["--compare", "M24", 4376, ["ABCDEF", "GHI"]],
  ["--direction", "M25", 4377, ["BKJ"]],
  ["--posture", "M26", 4378, ["KLM"]],
  ["--stance", "M27", 4379, ["LN"]],
  ["--beckon", "M28", 4380, ["PQ"]],
  ["--context", "M31", 4381, []],
];
const [comparison, review, reviewPort, series = []] =
  reviews.find(([flag]) => process.argv.includes(flag)) ?? [];
if (!comparison) throw Error(`Choose a page: ${reviews.map(([flag]) => flag).join(", ")}`);
const web = resolve(import.meta.dirname, "../../web");
const runs = "/mnt/d/Supplydrop/Motion/runs";
const target = "777b2aa0a679b5d326814440204787ff0ba56b4ad9477a407b24d689155b050c";
const files = new Map();
async function verified(path, hash) {
  const bytes = await readFile(`${runs}/${path}`);
  if (createHash("sha256").update(bytes).digest("hex") !== hash)
    throw Error(`Unexpected fixture: ${path}`);
  return bytes;
}
const context = review === "M31";
if (!context)
  await verified(
    "M12/clips/Proof/Content/Characters/Mannequins/Meshes/SK_Mannequin.uasset",
    target,
  );
if (series.length) {
  const key = JSON.parse(await readFile(`${runs}/${review}/key.json`, "utf8"));
  for (const letter of series.join("")) {
    for (const take of [1, 2]) {
      const id = letter + take;
      const { path, hash } = key[id];
      if (!/^M(18|20|21|22|24|25|26|27|28)(\/[a-z0-9-]+)?\/clips\/Motion0[12]\.glb$/.test(path))
        throw Error(`Unexpected review clip: ${id}`);
      files.set(`/${id}.glb`, await verified(path, hash));
    }
  }
}
process.chdir(web);
const { build } = await import(createRequire(`${web}/package.json`).resolve("vite"));
const entry = await readFile(new URL(context ? "Context.tsx" : "Compare.tsx", import.meta.url), "utf8");
const bundle = await build({
  root: web,
  publicDir: false,
  logLevel: "error",
  define: {
    __SERIES__: JSON.stringify(series),
    __TARGET__: JSON.stringify(target),
  },
  build: { write: false },
  plugins: [
    {
      name: "motion-fixture",
      enforce: "pre",
      async load(id) {
        if (id === `${web}/src/main.tsx`) return entry;
        if (id === `${web}/src/index.css`)
          return `${await readFile(id, "utf8")}\n@source "../../scripts/motion/*.tsx";`;
      },
    },
  ],
});
for (const item of bundle.output)
  files.set("/" + item.fileName, item.type === "chunk" ? item.code : item.source);
files.set("/", files.get("/index.html"));
files.set("/favicon.svg", await readFile("public/favicon.svg"));
const types = {
  png: "image/png",
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  woff2: "font/woff2",
  glb: "model/gltf-binary",
};
const host = `127.0.0.1:${reviewPort}`;
createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  if (req.headers.host !== host) return res.writeHead(403).end();
  if (req.method === "GET" && files.has(req.url)) {
    res.setHeader("Content-Type", types[req.url.split(".").pop()] ?? "text/html");
    return res.end(files.get(req.url));
  }
  res.writeHead(404).end();
}).listen(reviewPort, "127.0.0.1", () => console.log(`http://${host}/`));
