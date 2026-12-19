import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mannyModel as model } from "../../web/src/motion.ts";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const runs = "/mnt/d/Supplydrop/Motion/runs";
const root = `${runs}/M18`;
const tools = `${homedir()}/.local/share/asset-gen`;
const catalog = "/mnt/d/workspace/asset-browser-live/catalog.sqlite";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const photos = new Map();
const db = new DatabaseSync(`file:${catalog}?mode=ro&immutable=1`, { readOnly: true });
const characters = db
  .prepare("SELECT id,name,pack,path,media FROM assets WHERE id IN (17782,17783)")
  .all()
  .map((row) => {
    const media = JSON.parse(row.media);
    const photo = media.find((m) => m.role === "render").file;
    if (!/^[a-f0-9]{64}\.webp$/.test(photo)) throw Error("Unexpected preview");
    const url = `/motion/photo/${row.id}`;
    photos.set(url, readFileSync(`${catalog}.previews/${photo}`));
    const supported = media.some((m) => m.role === "model" && m.file === `${model}.glb`);
    return {
      id: row.id,
      name: row.name,
      pack: row.pack,
      path: row.path,
      previews: [url],
      supported,
    };
  })
  .sort((a, b) => Number(b.supported) - Number(a.supported));
db.close();
const target = characters.find((c) => c.supported);
if (!target || hash(readFileSync(`${catalog}.previews/${model}.glb`)) !== model)
  throw Error("Full Manny unavailable");
await mkdir(`${root}/exports`, { recursive: true });
const jobs = new Map();
for (const id of await readdir(root)) {
  if (!/^[a-f0-9-]{36}$/.test(id)) continue;
  // Cancelled and failed jobs retain their log but never publish a review.
  if (!existsSync(`${root}/${id}/review.json`)) continue;
  const job = JSON.parse(await readFile(`${root}/${id}/review.json`, "utf8"));
  if (job.id !== id) throw Error("Invalid review folder");
  jobs.set(id, job);
}
let active;
// Commit the small manifest before another tab can act on the previous draft state.
function review(job) {
  const path = `${root}/${job.id}/review.json`;
  writeFileSync(`${path}.tmp`, JSON.stringify(job, null, 2));
  renameSync(`${path}.tmp`, path);
  jobs.set(job.id, job);
}

async function run(task) {
  const { id, prompt, seed, duration, takes } = task;
  const dir = `${root}/${id}`;
  const log = createWriteStream(`${dir}/worker.log`);
  log.on("error", (error) => {
    console.error(error);
    task.controller.abort();
  });
  let source;
  function step(stage, exe, args) {
    task.stage = stage;
    return new Promise((resolve, reject) => {
      const child = spawn(exe, args, {
        cwd: dir,
        env: { ...process.env, TMPDIR: dir, PYTHONDONTWRITEBYTECODE: "1" },
        signal: task.controller.signal,
      });
      let error;
      child.stderr.pipe(log, { end: false });
      const lines = createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        log.write(line + "\n");
        if (!line.startsWith('{"target":')) return;
        const result = JSON.parse(line);
        if (result.status === "generating") task.stage = "Generating motion";
        if (result.status === "failed") error = result.error;
        if (result.status === "completed" && /^[a-f0-9]{32}$/.test(result.id)) source = result.id;
      });
      child.on("error", (e) => {
        error = e.message;
      });
      child.on("close", (code) =>
        code === 0 && !task.controller.signal.aborted
          ? resolve()
          : reject(Error(error || `${stage} failed. See ${id}/worker.log`)),
      );
    });
  }
  try {
    await step("Checking GPU and local files", `${tools}/kimodo/.venv/bin/python`, [
      "-B",
      "-u",
      `${import.meta.dirname}/generate.py`,
      "--target",
      target.name,
      "--local-evaluation",
      "--duration",
      String(duration),
      "--seed",
      String(seed),
      "--takes",
      String(takes),
      "--",
      prompt,
    ]);
    if (!source) throw Error("Missing source receipt");
    const blender = `${tools}/blender`;
    const base = ["-b", "-t", "4", "--factory-startup", "--disable-autoexec"];
    const script = (name) => [
      "--python-exit-code",
      "1",
      "-P",
      `${import.meta.dirname}/${name}.py`,
      "--",
    ];
    await step("Fitting Manny and checking contacts", blender, [
      ...base,
      ...script("manny"),
      "--job",
      `${runs}/M16/${source}`,
      `${dir}/fit`,
    ]);
    await step("Preparing previews and FBX", blender, [
      ...base,
      `${dir}/fit/manny.blend`,
      ...script("delivery"),
      "--stock",
      "--job",
      `${dir}/clips`,
    ]);
    const metrics = JSON.parse(await readFile(`${dir}/fit/metrics.json`, "utf8"));
    const clips = [];
    for (const [name, stats] of Object.entries(metrics)) {
      if (!/^Motion0[1-4]$/.test(name) || stats.job !== source) throw Error("Mismatched take");
      const stem = `${dir}/clips/${name}`;
      clips.push({
        name,
        stats,
        glb: hash(await readFile(`${stem}.glb`)),
        fbx: hash(await readFile(`${stem}.fbx`)),
        state: "draft",
      });
    }
    if (clips.length !== takes) throw Error("Incomplete batch");
    task.controller.signal.throwIfAborted();
    review({
      id,
      source,
      prompt,
      duration,
      seed,
      clips,
      created: Date.now(),
      character: target,
    });
    task.stage = "Ready";
  } catch (error) {
    task.stage = task.controller.signal.aborted ? "Cancelled" : error.message;
  } finally {
    task.done = true;
    log.end();
  }
}

export async function motion(req, res) {
  const json = (data, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
  };
  if (req.method === "GET" && photos.has(req.url))
    return res.writeHead(200, { "Content-Type": "image/webp" }).end(photos.get(req.url));
  if (req.method === "GET" && req.url === "/motion/state")
    return json({
      characters,
      jobs: [...jobs.values()].sort((a, b) => b.created - a.created),
      active: active && {
        id: active.id,
        stage: active.stage,
        done: active.done,
        prompt: active.prompt,
      },
    });
  if (req.method === "POST" && req.url === "/motion/start") {
    if (active && !active.done) return json({ error: "A job is already running" }, 409);
    let text = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 4096) return json({ error: "Request too long" }, 413);
    }
    let input;
    try {
      input = JSON.parse(text);
    } catch {
      return json({ error: "Invalid request" }, 400);
    }
    const { character, prompt, seed, duration, takes } = input ?? {};
    if (
      character !== target.id ||
      typeof prompt !== "string" ||
      !prompt.trim().replace(/\.$/, "") ||
      /[\r\n\0]/.test(prompt) ||
      prompt.length > 500 ||
      prompt.trim().replace(/\.$/, "").includes(".") ||
      !Number.isInteger(seed) ||
      seed < 0 ||
      seed >= 2 ** 32 ||
      !Number.isInteger(duration) ||
      duration < 2 ||
      duration > 6 ||
      !Number.isInteger(takes) ||
      takes < 1 ||
      takes > 4
    )
      return json(
        { error: "Use full Manny, one sentence, 2–6 seconds, 1–4 takes and a valid seed." },
        400,
      );
    if (active && !active.done) return json({ error: "A job is already running" }, 409);
    const task = {
      id: randomUUID(),
      stage: "Starting",
      prompt,
      seed,
      duration,
      takes,
      controller: new AbortController(),
      done: false,
    };
    active = task;
    try {
      await mkdir(`${root}/${task.id}`);
    } catch (error) {
      active = undefined;
      throw error;
    }
    void run(task);
    return json({ id: task.id }, 202);
  }
  if (
    req.method === "POST" &&
    active &&
    !active.done &&
    req.url === `/motion/cancel/${active.id}`
  ) {
    active.controller.abort();
    return json({});
  }
  const [, id, name, action] =
    req.url.match(/^\/motion\/([a-f0-9-]{36})\/(Motion0[1-4])\/(preview|keep|discard|export)$/) ??
    [];
  const job = jobs.get(id);
  const clip = job?.clips.find((c) => c.name === name && c.state !== "discarded");
  if (!clip) return json({ error: "Take unavailable" }, 404);
  const path = `${root}/${id}/clips/${name}`;
  if (req.method === "GET" && action === "preview") {
    const data = await readFile(`${path}.glb`);
    if (hash(data) !== clip.glb) throw Error("Preview changed");
    return res.writeHead(200, { "Content-Type": "model/gltf-binary" }).end(data);
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (action === "export" && clip.state === "kept") {
    const data = await readFile(`${path}.fbx`);
    if (hash(data) !== clip.fbx) throw Error("Animation changed");
    const file = `${name}-${Date.now()}.fbx`;
    await writeFile(`${root}/exports/${file}`, data, { flag: "wx" });
    return res.end(file);
  }
  if (clip.state !== "draft" || !["keep", "discard"].includes(action))
    return json({ error: "Keep the take first" }, 409);
  review({
    ...job,
    clips: job.clips.map((c) =>
      c === clip ? { ...c, state: action === "keep" ? "kept" : "discarded" } : c,
    ),
  });
  return json({});
}
