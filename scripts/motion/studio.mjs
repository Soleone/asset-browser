import { rig } from "./rig.mjs";
import { spawn } from "node:child_process";
import { codexPainter } from "../../src/labelers.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { localModels, withModels } from "./models.mjs";
import { brief } from "../../src/openai-images.js";
import { approved, directionError, subscriptionPrompt } from "./adapters.ts";

const root = "/mnt/d/Supplydrop/Motion/runs/M80/assets";
const types = new Map([
  ["png", "image/png"],
  ["wav", "audio/wav"],
  ["glb", "model/gltf-binary"],
]);
let running;
let directing = false;

export function workerRequest({ medium, effective, seed, source, meshSeed, buildMesh }) {
  if (medium === "Mesh") {
    if (
      typeof source !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(source)
    )
      throw Error("Choose a generated image");
    if (meshSeed === undefined) return { medium, source };
    if (!Number.isInteger(meshSeed) || meshSeed < 0 || meshSeed >= 2 ** 32)
      throw Error("Invalid mesh seed");
    return { medium, source, meshSeed };
  }
  if (
    !["Prop", "Character", "Sound", "Motion"].includes(medium) ||
    typeof effective !== "string" ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed >= 2 ** 32
  )
    throw Error("Invalid generation request");
  const error = directionError({ medium, raw: effective, effective });
  if (error) throw Error(error);
  const wrap = brief[medium.toLowerCase()];
  const job = { medium, prompt: wrap ? wrap(effective, "Grounded game art") : effective, seed };
  if (buildMesh === true && (medium === "Prop" || medium === "Character")) job.buildMesh = true;
  return job;
}

export function confirmImage(job, request) {
  const prompt = subscriptionPrompt(job.medium, request.effective);
  if (request.confirmedPrompt !== prompt)
    throw Error("Review the current GPT Image prompt before sending.");
  job.prompt = prompt;
}

export async function subscriptionImage(
  dir,
  job,
  paint = codexPainter(AbortSignal.timeout(600000)),
) {
  const [bytes] = await paint(job.prompt, []).catch(() => {
    throw Error(
      "GPT Image failed. Check Codex ChatGPT sign-in and plan limits. No retry was made.",
    );
  });
  if (!bytes?.length) throw Error("GPT Image returned no image.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await writeFile(`${dir}/asset.png`, bytes, { flag: "wx" });
  await writeFile(
    `${dir}/openai-${job.seed}.json`,
    JSON.stringify({ model: "openai", sha256, prompt: job.prompt, seed: null }),
    { flag: "wx" },
  );
  await writeFile(`${dir}/ready`, "png", { flag: "wx" });
}

// Publish the static GLB first. Even an interrupted fit must leave a usable mesh.
export async function finishMesh(dir, medium, fit = rig) {
  await writeFile(`${dir}/ready`, "glb");
  if (medium !== "Character") return;
  try {
    const receipt = await fit(dir);
    await writeFile(`${dir}/rig.tmp`, JSON.stringify(receipt), { flag: "wx" });
    await rename(`${dir}/rig.tmp`, `${dir}/rig.json`);
  } catch (error) {
    await writeFile(`${dir}/rig-error.log`, [error.stack, error.stdout, error.stderr].join("\n"));
  }
}

async function run(dir, job) {
  if (job.imageModel === "openai") return subscriptionImage(dir, job);
  const log = await open(`${dir}/worker.log`, "wx");
  try {
    const child = spawn("python3", ["-B", `${import.meta.dirname}/desk.py`], {
      cwd: dir,
      stdio: ["pipe", log.fd, log.fd],
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(job));
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code !== 0)
      throw Error("Local generation failed. Check GPU availability and the worker log.");
    if (job.medium === "Mesh") {
      const parent = JSON.parse(await readFile(`${root}/${job.source}/request.json`, "utf8"));
      await finishMesh(dir, parent.medium);
      return;
    }
    const file = job.medium === "Motion" ? "glb" : job.medium === "Sound" ? "wav" : "png";
    await writeFile(`${dir}/ready`, file);
  } finally {
    await log.close();
  }
}

// The reviewed wording and its sources, checked against what the worker will receive.
export function reviewedDirection(job, { direction, effective }) {
  if (job.medium === "Mesh") return;
  if (!direction) throw Error("Reload the page, then review the direction again.");
  const reviewed = approved(direction);
  if (reviewed.medium !== job.medium || reviewed.effective !== effective)
    throw Error("The direction changed. Review it again.");
  return reviewed;
}

async function startJob(id, job, created, direction) {
  const dir = `${root}/${id}`;
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/request.json`, JSON.stringify(job), { flag: "wx" });
  if (direction)
    await writeFile(`${dir}/direction.json`, JSON.stringify(direction), { flag: "wx" });
  created?.();
  if (job.medium === "Mesh") withModels(job, job);
  await run(dir, job);
  const ext = await readFile(`${dir}/ready`, "utf8");
  const sha256 = createHash("sha256")
    .update(await readFile(`${dir}/asset.${ext}`))
    .digest("hex");
  await writeFile(`${dir}/result.json`, JSON.stringify({ sha256 }), { flag: "wx" });
}

export async function studio(req, res) {
  function json(value, status = 200) {
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  }
  if (req.method === "GET" && req.url === "/models") {
    res.setHeader("Cache-Control", "no-store");
    try {
      return json(localModels());
    } catch {
      return json({ error: "Cannot read local model settings." }, 503);
    }
  }
  if (req.method === "POST" && ["/generate", "/suggest"].includes(req.url)) {
    if (
      req.headers.origin !== `http://${req.headers.host}` ||
      req.headers["content-type"] !== "application/json"
    )
      return res.writeHead(403).end();
    let body = "";
    req.setEncoding("utf8");
    for await (const part of req) {
      body += part;
      if (body.length > 16000) return json({ error: "Request too long" }, 413);
    }
    if (req.url === "/suggest") {
      if (directing) return json({ error: "A direction request is already running." }, 409);
      directing = true;
      try {
        const { suggest } = await import("./director/ask.mjs");
        return json(await suggest(JSON.parse(body)));
      } catch {
        return json(
          {
            error:
              "No usable suggestion. Check CLI sign-in, usage limits and the wording. Nothing was applied.",
          },
          422,
        );
      } finally {
        directing = false;
      }
    }
    let job, direction;
    try {
      const request = JSON.parse(body);
      job = workerRequest(request);
      if (["Prop", "Character", "Mesh"].includes(job.medium)) withModels(job, request);
      if (job.imageModel === "openai") confirmImage(job, request);
      direction = reviewedDirection(job, request);
    } catch (error) {
      return json({ error: error.message }, 400);
    }
    if (running) return json({ error: "Another local generation is running." }, 409);
    const id = randomUUID();
    const meshId = job.buildMesh ? randomUUID() : undefined;
    running = id;
    try {
      await startJob(id, job, () => json({ id, meshId }, 202), direction);
      if (meshId) {
        running = meshId;
        await startJob(meshId, { medium: "Mesh", source: id, meshModel: job.meshModel });
      }
    } catch (error) {
      if (!res.headersSent) throw error;
      await writeFile(`${root}/${running}/failed`, error.message);
    } finally {
      running = undefined;
    }
    return;
  }
  if (req.method === "GET" && req.url === "/results") {
    const jobs = [];
    for (const id of await readdir(root)) {
      const request = await readFile(`${root}/${id}/request.json`, "utf8").catch(() => undefined);
      if (request) jobs.push({ id, ...JSON.parse(request) });
    }
    return json(jobs);
  }
  const match = /^\/results\/([a-f0-9-]{36})(\/asset|\/rig)?$/.exec(req.url);
  if (req.method !== "GET" || !match) return res.writeHead(404).end();
  const dir = `${root}/${match[1]}`;
  if (running === match[1] && !match[2]) return json({ ready: false });
  try {
    const ext = await readFile(`${dir}/ready`, "utf8");
    if (!types.has(ext)) throw Error("Unexpected file type");
    const animated = match[2] === "/rig";
    if (!match[2] || animated) {
      const rigged =
        ext === "glb" &&
        (await readFile(`${dir}/rig.json`, "utf8")
          .then(() => true)
          .catch((error) => {
            if (error.code === "ENOENT") return false;
            throw error;
          }));
      if (!match[2]) return json({ ready: true, rigged });
      if (!rigged) return res.writeHead(404).end();
    }
    const bytes = await readFile(`${dir}/${animated ? "rig" : "asset"}.${ext}`);
    return res
      .writeHead(200, { "Content-Type": types.get(ext), "Content-Length": bytes.length })
      .end(bytes);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (match[2]) return res.writeHead(404).end();
  const failure = await readFile(`${dir}/failed`, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  return json({ error: failure || "This job was interrupted or its files are unavailable." });
}
