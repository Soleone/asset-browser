// Local M14 experiment. Build Browse with a private entry in memory, never touch dist or the catalog.
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const workspace = process.argv.includes("--workspace");
const reviews = [
  ["--compare", "M24", 4376, ["ABCDEF", "GHI"]],
  ["--direction", "M25", 4377, ["BKJ"]],
  ["--posture", "M26", 4378, ["KLM"]],
  ["--stance", "M27", 4379, ["LN"]],
  ["--beckon", "M28", 4380, ["PQ"]],
  ["--context", "M31", 4381, []],
  ["--briefs", "M32", 4382, []],
];
const [comparison, review, reviewPort, series = []] =
  reviews.find(([flag]) => process.argv.includes(flag)) ?? [];
if (workspace && comparison) throw Error("Choose one preview mode");
const motion = workspace && (await import("./workspace.mjs")).motion;
const web = resolve(import.meta.dirname, "../../web");
const runs = "/mnt/d/Supplydrop/Motion/runs";
const output = `${runs}/M14/exports`;
const target = "777b2aa0a679b5d326814440204787ff0ba56b4ad9477a407b24d689155b050c";
const files = new Map();
async function verified(path, hash) {
  const bytes = await readFile(`${runs}/${path}`);
  if (createHash("sha256").update(bytes).digest("hex") !== hash)
    throw Error(`Unexpected fixture: ${path}`);
  return bytes;
}
const context = review === "M31" || review === "M32";
const studio = review === "M32" && (await import("./studio.mjs")).studio;
const drafts = [];
if (studio) {
  try {
    const examples = await verified(
      "M81/examples.json",
      "3a6a3ec3f42698cf42c516655bcba97436950b83a61c8d375dc20d3c7b15dad0",
    );
    const surfaces = {
      Prop: ["draft_5000", "c7806da1062691c951a325adb6ea1b8bb6670a40b0113e8b576669c8f283190c"],
      Character: [
        "draft_30000",
        "8df658fcebae7c0f9c2f6b290a0ab8bf6eb3616068d0924b34ac2569bca2e314",
      ],
    };
    for (const item of JSON.parse(examples)) {
      const [name, hash] = surfaces[item.medium];
      const surface = await verified(`M82/${item.medium}/surface/${name}.glb`, hash);
      const url = `/${item.medium}.glb`;
      files.set(url, surface);
      drafts.push({
        ...item,
        mesh: url,
        ...(item.medium === "Character" ? { actor: "Recruit", rig: "/recruit.glb" } : {}),
      });
    }
    const { gestures } = await import("./rig.mjs");
    for (const [id, folder, hash] of gestures)
      files.set(`/manny-${id}.glb`, await verified(`${folder}/clips/Motion0${id[1]}.glb`, hash));
    files.set(
      "/recruit.glb",
      await verified(
        "M88/recruit/rig.glb",
        "5e2db5f5249193106e37306726fd0321d3c599651331ed48cf991087e74534fa",
      ),
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const actors = await verified(
    "M89/actors-2.json",
    "e300f1aa5ef2d9d889c842d325ff0fd5fecd7ea57b1adc43e4ebb4e4af8e7304",
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  for (const { actor, id, meshId, image, surface, animation } of actors ? JSON.parse(actors) : []) {
    try {
      await verified(`M80/assets/${id}/asset.png`, image);
      await verified(`M80/assets/${meshId}/asset.glb`, surface);
      await verified(`M80/assets/${meshId}/rig.glb`, animation);
      drafts.push({
        id,
        actor,
        title: `The ${actor}`,
        medium: "Character",
        mesh: `/results/${meshId}/asset`,
        rig: `/results/${meshId}/rig`,
      });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const sample = await verified(
    "M80/sentries.png",
    "fda065c93b335ea51efa471d2979bbe887077f51b5eaa2cf44c09db074024c9d",
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (sample) files.set("/sentries.png", sample);
}
if (!context)
  await verified(
    "M12/clips/Proof/Content/Characters/Mannequins/Meshes/SK_Mannequin.uasset",
    target,
  );
const takes = new Map();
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
} else if (!workspace && !context)
  for (const [id, preview, animation] of [
    [
      "17",
      "867df47701f9d0e816c09174dbe4fdd599891be079026c7c17c5c2889bd56d56",
      "4bca88f98f6bd96821c8a4ee78bcde7897848769f38bceb9a6adfa40c79ba799",
    ],
    [
      "41",
      "27d2c3db038aed59dcfd45b052ed1ec5903387023758dab2075b88835282283e",
      "2ea5b6be8588a0a09cdeb27bc1010725e472420782332fb8aa61529a100375a0",
    ],
  ]) {
    files.set(`/Take${id}.glb`, await verified(`M07/cm/Take${id}.glb`, preview));
    takes.set(id, await verified(`M12/clips/Take${id}.fbx`, animation));
  }
process.chdir(web);
const { build } = await import(createRequire(`${web}/package.json`).resolve("vite"));
const entry = await readFile(
  new URL(
    context
      ? review === "M32"
        ? "Briefs.tsx"
        : "Context.tsx"
      : comparison
        ? "Compare.tsx"
        : workspace
          ? "Workspace.tsx"
          : "Preview.tsx",
    import.meta.url,
  ),
  "utf8",
);
const bundle = await build({
  root: web,
  publicDir: false,
  logLevel: "error",
  define: {
    __SENTRIES__: JSON.stringify(files.has("/sentries.png")),
    __DRAFTS__: JSON.stringify(drafts),
    __SERIES__: JSON.stringify(series),
    __TARGET__: JSON.stringify(target),
    __WORKSPACE__: JSON.stringify(workspace),
  },
  build: { write: false },
  plugins: [
    {
      name: "motion-fixture",
      enforce: "pre",
      resolveId(id) {
        if (review === "M32" && id === "./ImagePreview.tsx")
          return `${web}/src/MotionImagePreview.tsx`;
        if (
          review === "M32" &&
          ["./direction.ts", "./adapters.ts", "./coverage.ts", "./director/prompt.ts"].includes(id)
        )
          return resolve(import.meta.dirname, id);
        if (id === "./MotionReview") return `${web}/src/MotionReview.tsx`;
      },
      async load(id) {
        if (id === `${web}/src/main.tsx`) return entry;
        if (id === `${web}/src/MotionImagePreview.tsx`)
          return readFile(new URL("ImagePreview.tsx", import.meta.url), "utf8");
        if (workspace && id === `${web}/src/MotionReview.tsx`)
          return readFile(new URL("Preview.tsx", import.meta.url), "utf8");
        if (id === `${web}/src/index.css`)
          return `${await readFile(id, "utf8")}\n@source "../../scripts/motion/*.tsx";`;
      },
    },
  ],
});
for (const item of bundle.output)
  files.set("/" + item.fileName, item.type === "chunk" ? item.code : item.source);
files.set("/", files.get("/index.html"));
if (studio) {
  for (const page of ["character", "prop", "motion", "sound"])
    files.set(`/generate/${page}`, files.get("/index.html"));
  if (drafts.length) files.set("/generate/examples", files.get("/index.html"));
  for (const { actor, rig } of drafts)
    if (actor && rig)
      files.set(`/generate/examples/${actor.toLowerCase()}`, files.get("/index.html"));
}
files.set("/favicon.svg", await readFile("public/favicon.svg"));
const types = {
  png: "image/png",
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  woff2: "font/woff2",
  glb: "model/gltf-binary",
};
const port = reviewPort ?? (workspace ? 4375 : 4374);
const host = `127.0.0.1:${port}`;
createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  if (req.headers.host !== host) return res.writeHead(403).end();
  if (workspace && req.url.startsWith("/?")) req.url = "/";
  if (studio && req.method === "GET") {
    const destination = new Map([
      ["/drafts", "/generate/examples"],
      ["/recruit", "/generate/examples/recruit"],
      ["/generate", "/generate/character"],
    ]).get(req.url);
    if (destination) return res.writeHead(302, { Location: destination }).end();
  }
  if (req.method === "GET" && files.has(req.url)) {
    res.setHeader("Content-Type", types[req.url.split(".").pop()] ?? "text/html");
    return res.end(files.get(req.url));
  }
  if (studio) return studio(req, res).catch(fail);
  if (comparison) return res.writeHead(404).end();
  if (motion && req.method === "GET") return motion(req, res).catch(fail);
  function fail(error) {
    console.error(error);
    res.writeHead(500).end();
  }
  const id = /^\/export\/(17|41)$/.exec(req.url)?.[1];
  if ((!motion && !id) || req.method !== "POST") return res.writeHead(404).end();
  if (
    req.headers.origin !== `http://${host}` ||
    req.headers["x-target"] !== target ||
    req.headers["x-rights"] !== "local-evaluation"
  )
    return res.writeHead(403).end();
  if (motion) return motion(req, res).catch(fail);
  const name = `Take${id}-${Date.now()}.fbx`;
  try {
    await mkdir(output, { recursive: true });
    await writeFile(`${output}/${name}`, takes.get(id), { flag: "wx" });
    res.end(name);
  } catch (error) {
    console.error(error);
    res.writeHead(500).end();
  }
}).listen(port, "127.0.0.1", () => console.log(`http://${host}/`));
