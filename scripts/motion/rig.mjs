import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { NodeIO } from "@gltf-transform/core";
import { copyToDocument, prune, unpartition } from "@gltf-transform/functions";

const runs = "/mnt/d/Supplydrop/Motion/runs";
export const gestures = [
  ["N1", "M27/grounded", "e73fd4ddba55175a178eab0737932b320d58cf29abf31a11e93e81b77220c86c"],
  ["N2", "M27/grounded", "242a2ae76df6146b4c66d50d0f7f4189bc71c69c0618a77e0fa9d6fd67a76cef"],
  ["Q1", "M28/profile", "6be22e5b258ff040868acc2dc88b14691120c8a9434fc43e3b6f0a71c49dacc1"],
  ["Q2", "M28/profile", "7d85f9a35a5b120935e7a002dfd39fd79dfaa08c9c26ca92564794030756fc2f"],
];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hierarchy = (skin) =>
  skin.listJoints().map((j) => [j.getName(), j.getParentNode().getName()]);
const signature = (animation) =>
  animation
    .listChannels()
    .map((c) => [
      c.getTargetNode().getName(),
      c.getTargetPath(),
      c.getSampler().getInterpolation(),
      c.getSampler().getInput().getArray(),
      c.getSampler().getOutput().getArray(),
    ]);

export async function rig(dir) {
  const io = new NodeIO();
  const bytes = await readFile(`${dir}/asset.glb`);
  const surface = await io.readBinary(bytes);
  const [material] = surface.getRoot().listMaterials();
  assert(
    material?.getBaseColorTexture() &&
      material.getNormalTexture() &&
      material.getMetallicRoughnessTexture(),
    "Expected a baked PBR surface",
  );
  const donor = `${runs}/M27/grounded/manny.blend`;
  const donorHash = hash(await readFile(donor));
  assert.equal(donorHash, "f3c49d899e2f6d0854e8e82faf66daa04b58ff910e01f6ceef355faa207bf2b0");
  const { stdout } = await promisify(execFile)(
    `${homedir()}/.local/share/asset-browser/blender`,
    [
      "-b",
      "--factory-startup",
      "--disable-autoexec",
      donor,
      "-t",
      "4",
      "--python-exit-code",
      "1",
      "-P",
      `${import.meta.dirname}/bind.py`,
    ],
    {
      cwd: dir,
      timeout: 180000,
      env: {
        ...process.env,
        TMPDIR: dir,
        XDG_CACHE_HOME: `${dir}/cache`,
        BLENDER_USER_CONFIG: `${dir}/config`,
        PYTHONDONTWRITEBYTECODE: "1",
      },
    },
  );
  await writeFile(`${dir}/bind.log`, stdout, { flag: "wx" });
  const doc = await io.read(`${dir}/bind.glb`),
    root = doc.getRoot();
  const [skin] = root.listSkins(),
    joints = skin.listJoints();
  assert.equal(joints.length, 161);
  const byName = new Map(joints.map((node) => [node.getName(), node]));
  const primitives = root.listMeshes().flatMap((mesh) => mesh.listPrimitives());
  assert.equal(primitives.length, 1);
  primitives[0].setMaterial(copyToDocument(doc, surface, [material]).get(material));
  const expected = new Map();
  for (const [id, folder, digest] of gestures) {
    const clip = await readFile(`${runs}/${folder}/clips/Motion0${id[1]}.glb`);
    assert.equal(hash(clip), digest);
    const source = await io.readBinary(clip),
      [reference] = source.getRoot().listSkins();
    assert.deepEqual(hierarchy(skin), hierarchy(reference));
    assert.deepEqual(
      skin.getInverseBindMatrices().getArray(),
      reference.getInverseBindMatrices().getArray(),
    );
    const [action] = source.getRoot().listAnimations();
    expected.set(id, signature(action));
    const copies = copyToDocument(doc, source, [action]);
    for (const channel of copies.get(action).setName(id).listChannels()) {
      const bone = byName.get(channel.getTargetNode().getName());
      assert(bone);
      channel.setTargetNode(bone);
    }
    for (const node of source.getRoot().listNodes()) copies.get(node)?.dispose();
  }
  await doc.transform(prune(), unpartition());
  const result = await io.writeBinary(doc);
  const saved = (await io.readBinary(result)).getRoot();
  assert.equal(saved.listSkins()[0].listJoints().length, 161);
  assert.equal(saved.listTextures().length, 3);
  assert.deepEqual(
    new Map(saved.listAnimations().map((a) => [a.getName(), signature(a)])),
    expected,
  );
  assert.equal(hash(await readFile(`${dir}/asset.glb`)), hash(bytes));
  await writeFile(`${dir}/rig.glb`, result, { flag: "wx" });
  return {
    surface: hash(bytes),
    donor: donorHash,
    clips: gestures.map(([id, , sha256]) => ({ id, sha256 })),
    sha256: hash(result),
  };
}
