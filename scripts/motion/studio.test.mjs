import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { brief } from "../../src/openai-images.js";
import { reviewedDirection, studio, workerRequest } from "./studio.mjs";
import { requests, resolveDirection, samples } from "./direction.ts";

test("desk.generate: only the reviewed words, medium and seed reach the local worker", () => {
  for (const medium of Object.keys(requests)) {
    const snapshot = resolveDirection(samples, medium, requests[medium], []);
    const effective = "  Révise le geste.  ";
    const wrap = brief[medium.toLowerCase()];
    assert.deepEqual(
      workerRequest({ ...snapshot, effective, seed: 0, library: samples, path: "/irrelevant" }),
      { medium, seed: 0, prompt: wrap ? wrap(effective, "Grounded game art") : effective },
    );
  }
});

test("desk.generate: the record keeps the reviewed wording and its sources, and refuses any other", () => {
  const direction = resolveDirection(samples, "Character", "A sentry", ["Persona"]);
  const { effective } = direction;
  const job = workerRequest({ medium: "Character", effective, seed: 83 });
  assert.deepEqual(reviewedDirection(job, { direction, effective }), {
    medium: "Character",
    raw: "A sentry",
    effective,
    resolver: "medium-note-1",
    overridden: false,
    layers: [{ layer: "Project", id: "fort", revision: 1 }],
  });
  const override = "A sentry in grey";
  const edited = reviewedDirection(job, {
    direction: { ...direction, override },
    effective: override,
  });
  assert.deepEqual([edited.effective, edited.overridden], [override, true]);

  assert.throws(() => reviewedDirection(job, { effective }), /Reload the page/);
  assert.throws(() => reviewedDirection(job, { direction, effective: "Other" }), /Review it again/);
  assert.throws(
    () => reviewedDirection({ ...job, medium: "Prop" }, { direction, effective }),
    /Review it again/,
  );
  assert.equal(reviewedDirection({ medium: "Mesh" }, {}), undefined);
});

test("desk.mesh: only explicit image requests can chain a reconstruction", () => {
  for (const medium of ["Prop", "Character", "Motion", "Sound"]) {
    const request = { medium, effective: "Turn slowly", seed: 83 };
    assert.equal(workerRequest(request).buildMesh, undefined);
    assert.equal(workerRequest({ ...request, buildMesh: "true" }).buildMesh, undefined);
    assert.equal(
      workerRequest({ ...request, buildMesh: true }).buildMesh,
      ["Character", "Prop"].includes(medium) ? true : undefined,
    );
  }
});

test("desk.mesh: independent reconstruction seed is bounded and cannot replace the image identity", () => {
  const request = { medium: "Mesh", source: "6fdf75d7-70f1-47de-bb7b-06ef82c29032" };
  for (const meshSeed of [0, 84, 2 ** 32 - 1])
    assert.deepEqual(workerRequest({ ...request, meshSeed, seed: 83 }), { ...request, meshSeed });
  for (const meshSeed of [-1, 2 ** 32, 1.1, "83", null])
    assert.throws(() => workerRequest({ ...request, meshSeed }), /Invalid mesh seed/);
});

test("desk.mesh: only a local image identity is used, not the current form or a file path", () => {
  const source = "6fdf75d7-70f1-47de-bb7b-06ef82c29032";
  assert.deepEqual(
    workerRequest({
      medium: "Mesh",
      source,
      seed: 99,
      effective: "Next request",
      path: "/other.png",
    }),
    { medium: "Mesh", source },
  );
  for (const invalid of [undefined, "../asset.png", source + "/asset", [source]])
    assert.throws(() => workerRequest({ medium: "Mesh", source: invalid }), /generated image/);
});

test("desk.generate: invalid directions, foreign origins and arbitrary paths cannot launch a worker or fetch files", async () => {
  const valid = { medium: "Motion", effective: "Step back", seed: 83 };
  const host = "127.0.0.1:4382";
  async function status(body, origin = `http://${host}`, url = "/generate") {
    const req = Object.assign(Readable.from([JSON.stringify(body)]), {
      method: body ? "POST" : "GET",
      url,
      headers: { origin, host, "content-type": "application/json" },
    });
    let code;
    await studio(req, {
      writeHead(status) {
        code = status;
        return this;
      },
      end() {},
    });
    return code;
  }
  assert.equal(await status(valid, "http://localhost:4382"), 403);
  for (const patch of [
    { medium: "Provider" },
    { effective: "Step. Turn." },
    { effective: "\t" },
    { seed: -1 },
    { seed: 2 ** 32 },
    { seed: "83" },
  ])
    assert.equal(await status({ ...valid, ...patch }), 400);
  for (const path of [
    "/results/../../file",
    "/results/abc/asset",
    "/results/00000000-0000-0000-0000-000000000000/worker.log",
  ])
    assert.equal(await status(null, undefined, path), 404);
});
