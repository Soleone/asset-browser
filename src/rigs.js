import { closeSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

// The main bones of Epic's mannequins, each with the next one down the limb and which way along its own X axis that lies.
const mannequinBones = [['pelvis', 'spine_01', 1], ['spine_01', 'spine_02', 1],
  ['clavicle_l', 'upperarm_l', 1], ['upperarm_l', 'lowerarm_l', 1], ['lowerarm_l', 'hand_l', 1],
  ['clavicle_r', 'upperarm_r', -1], ['upperarm_r', 'lowerarm_r', -1], ['lowerarm_r', 'hand_r', -1],
  ['thigh_l', 'calf_l', -1], ['calf_l', 'foot_l', -1], ['thigh_r', 'calf_r', 1], ['calf_r', 'foot_r', 1]];

// A stored glTF file's nodes, read from its JSON chunk alone.
function gltfNodes(file) {
  const fd = openSync(file, 'r');
  try {
    const header = Buffer.alloc(20);
    readSync(fd, header, 0, 20, 0);
    const chunk = Buffer.alloc(header.readUInt32LE(12));
    readSync(fd, chunk, 0, chunk.length, 20);
    return JSON.parse(chunk.toString()).nodes ?? [];
  } finally {
    closeSync(fd);
  }
}

// Which mannequin's clips play on these bones, and how long the legs are in meters. A clip sets bone rotations outright,
// so the resting pose doesn't matter, only that each bone points along the same axis. Creatures borrow the names but not
// the axes: every humanoid measured was within 40 degrees, every animal more than 90 off.
function mannequinRig(nodes) {
  const at = new Map(nodes.map(node => [node.name, node.translation ?? [0, 0, 0]]));
  const alike = mannequinBones.every(([bone, next, side]) => at.has(bone) && at.has(next)
    && at.get(next)[0] * side > Math.hypot(...at.get(next)) * Math.SQRT1_2);
  if (!alike) return { rig: null, legs: null };
  return { rig: at.has('spine_05') ? 'ue5' : 'ue4', legs: Math.hypot(...at.get('calf_l')) + Math.hypot(...at.get('foot_l')) };
}

// Reads the rig of each pack's skeletons not read before, from one file each: a clip, which has every bone, else the
// mesh with the most triangles.
const readAt = new WeakMap();
export function readRigs(db, previewDir) {
  const { n } = db.prepare('SELECT n FROM work_revision').get();
  if (readAt.get(db) === n) return;
  const unread = db.prepare(`SELECT pack, skeleton, media FROM (SELECT pack, json_extract(source, '$.Skeleton') AS skeleton, media,
      row_number() OVER (PARTITION BY pack, json_extract(source, '$.Skeleton') ORDER BY kind, CAST(json_extract(source, '$.Triangles') AS INTEGER) DESC) AS place
    FROM assets WHERE kind IN ('animation', 'skeletal-mesh') AND (media LIKE '%"animation"%' OR media LIKE '%"model"%')) f
    WHERE place = 1 AND skeleton IS NOT NULL AND NOT EXISTS (SELECT 1 FROM rigs r WHERE r.pack = f.pack AND r.skeleton = f.skeleton)`).all();
  const save = db.prepare('INSERT OR REPLACE INTO rigs (pack, skeleton, rig, legs) VALUES (?, ?, ?, ?)');
  for (const { pack, skeleton, media } of unread) {
    const { file } = JSON.parse(media).find(({ role }) => role === 'animation' || role === 'model');
    let nodes;
    try {
      nodes = gltfNodes(join(previewDir, file));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const { rig, legs } = mannequinRig(nodes);
    save.run(pack, skeleton, rig, legs);
  }
  readAt.set(db, n);
}

// The mannequin an asset's bones match, 'ue5', 'ue4' or null, as SQL. Generated motions and rigged characters are built on Manny.
export const rigOf = alias => `CASE WHEN json_extract(${alias}.source, '$.generated.kind') = 'motion' OR json_extract(${alias}.source, '$.previewRig') = 'manny'
  THEN 'ue5' ELSE (SELECT rig FROM rigs r WHERE r.pack = ${alias}.pack AND r.skeleton = json_extract(${alias}.source, '$.Skeleton')) END`;
