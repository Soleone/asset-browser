import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { mannequin } from './catalog.js';
import { indexFolderGlb } from './folders.js';
import { publishTake } from './generate.js';
import { approvedDirection, motionSentence } from './direction.js';

const mannequinBones = ['root', 'pelvis', 'spine_05', 'head', 'hand_l', 'hand_r', 'ball_l', 'ball_r'];
const maxSeed = 2 ** 32 - 1;
const uuid = /^[a-f0-9-]{36}$/;

// Only the skeleton and its clip are kept, not the licensed body the generator previews them on.
export async function clipOnly(bytes) {
  const [{ Logger, NodeIO, PropertyType }, { prune }] = await Promise.all([
    import('@gltf-transform/core'),
    import('@gltf-transform/functions'),
  ]);
  const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR));
  const doc = await io.readBinary(bytes).catch(() => { throw new Error('Expected a GLB file'); });
  const root = doc.getRoot();
  const bones = new Set(root.listSkins()[0]?.listJoints().map(joint => joint.getName()));
  if (!mannequinBones.every(bone => bones.has(bone))) throw new Error('Expected a motion on the UE5 mannequin skeleton');
  if (root.listAnimations().length !== 1) throw new Error('Expected a file with one motion');
  for (const mesh of root.listMeshes()) mesh.dispose();
  // Without this the body's vertices would stay in the file, unused.
  const { PRIMITIVE, PRIMITIVE_TARGET, MATERIAL, TEXTURE, ACCESSOR } = PropertyType;
  await doc.transform(prune({ propertyTypes: [PRIMITIVE, PRIMITIVE_TARGET, MATERIAL, TEXTURE, ACCESSOR] }));
  return io.writeBinary(doc);
}

const multiply = (a, b) => a.map((_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[i % 4 + 4 * k] * b[i - i % 4 + k], 0));

// Writes the library's Manny as Blender can read it: takes are fitted on his body.
export async function writeManny(db, previews, file) {
  const model = mannequin(db, previews);
  const [{ NodeIO }, { ALL_EXTENSIONS }, { dequantize }, { MeshoptDecoder }] = await Promise.all([
    import('@gltf-transform/core'),
    import('@gltf-transform/extensions'),
    import('@gltf-transform/functions'),
    import('meshoptimizer'),
  ]);
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const doc = model && await io.read(model);
  const root = doc?.getRoot();
  const [skin] = root?.listSkins() ?? [];
  const joints = skin?.listJoints() ?? [];
  if (joints.length !== 161) throw new Error("Motion is made on UE5 Manny. Add a pack with Unreal's full SKM_Manny to the library first.");
  // Compression puts the scale of the vertices in every bind matrix, which Blender would take for the bones' own pose.
  const binds = skin.getInverseBindMatrices();
  const scaled = multiply(joints[0].getWorldMatrix(), binds.getElement(0, []));
  const [scale, move] = [[0, 5, 10].map(i => scaled[i]), scaled.slice(12, 15)];
  const unscale = [1 / scale[0], 0, 0, 0, 0, 1 / scale[1], 0, 0, 0, 0, 1 / scale[2], 0, ...move.map((n, i) => -n / scale[i]), 1];
  for (const material of root.listMaterials()) material.dispose();
  for (const extension of root.listExtensionsUsed()) if (extension.extensionName === 'EXT_meshopt_compression') extension.dispose();
  await doc.transform(dequantize());
  joints.forEach((_, i) => binds.setElement(i, multiply(binds.getElement(i, []), unscale)));
  for (const position of new Set(root.listMeshes().flatMap(mesh => mesh.listPrimitives().map(part => part.getAttribute('POSITION'))))) {
    for (let i = 0; i < position.getCount(); i++) position.setElement(i, position.getElement(i, []).map((n, k) => n * scale[k] + move[k]));
  }
  await io.write(file, doc);
}

// Publishes a clip to a custom pack as an animation, with how it was made beside it.
export async function publishMotion(db, previews, packs, { clip, pack: chosen, ...made }) {
  const { directory, pack } = packs.target(chosen);
  const temporary = join(directory, `.${randomUUID()}.part`);
  let file;
  try {
    writeFileSync(temporary, clip, { flag: 'wx' });
    file = publishTake(directory, temporary, { kind: 'motion', ...made, createdAt: new Date().toISOString() }, '.glb');
    await indexFolderGlb(db, previews, pack, file);
  } catch (error) {
    if (file) for (const path of [file, `${file}.json`]) rmSync(path, { force: true });
    throw error;
  } finally { rmSync(temporary, { force: true }); }
  return { pack, path: basename(file), file };
}

export async function saveMotion(db, previews, packs, { data, pack, prompt, seed }) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Describe the motion');
  if (!Number.isInteger(seed) || seed < 0 || seed > maxSeed) throw new Error(`Expected a seed from 0 to ${maxSeed}`);
  packs.target(pack);
  return publishMotion(db, previews, packs, { clip: await clipOnly(Buffer.from(data, 'base64')), pack, prompt: prompt.trim(), seed });
}

// A described motion is a folder: motion.json and the clip of every take, until it is deleted.
export function motionRequest({ prompt, duration, loop = false }) {
  // The model reads every sentence as a motion of its own.
  const sentence = motionSentence(prompt);
  if (!sentence || sentence.length > 500 || sentence.includes('.')) throw new Error('Describe one motion in a single sentence of up to 500 characters');
  if (!Number.isInteger(duration) || duration < 2 || duration > 6) throw new Error('Choose 2 to 6 whole seconds');
  if (typeof loop !== 'boolean') throw new Error('Choose whether it loops');
  return { prompt: sentence, duration, loop };
}

export function motionStore(root) {
  const byId = new Map();
  let sorted = null;
  if (existsSync(root)) {
    for (const id of readdirSync(root)) {
      const file = join(root, id, 'motion.json');
      if (uuid.test(id) && existsSync(file)) byId.set(id, JSON.parse(readFileSync(file, 'utf8')));
    }
  }
  const folder = id => {
    if (typeof id !== 'string' || !uuid.test(id) || !byId.has(id)) throw new Error('That motion no longer exists');
    return join(root, id);
  };
  const get = id => {
    folder(id);
    return structuredClone(byId.get(id));
  };
  function save(motion) {
    const file = join(root, motion.id, 'motion.json');
    const text = JSON.stringify(motion, null, 2);
    writeFileSync(`${file}.new`, text);
    renameSync(`${file}.new`, file);
    const saved = JSON.parse(text);
    byId.set(motion.id, saved);
    sorted = null;
    return structuredClone(saved);
  }
  const takeOf = (motion, id) => {
    const take = motion.takes.find(take => take.id === id);
    if (!take) throw new Error('That take no longer exists');
    return take;
  };
  const file = (id, take) => join(folder(id), `${takeOf(get(id), take).id}.glb`);
  return {
    get, file,
    list: () => sorted ??= [...byId.values()].sort((a, b) => b.createdAt - a.createdAt),
    create({ direction, ...input }) {
      const { prompt, duration, loop } = motionRequest(input);
      const approved = approvedDirection('Motion', input.prompt, direction);
      const id = randomUUID();
      mkdirSync(join(root, id), { recursive: true });
      return save({ id, prompt, duration, ...(loop && { loop }), ...(approved && { direction: approved }), createdAt: Date.now(), takes: [] });
    },
    add(id, { clip, seed, warnings }) {
      const motion = get(id);
      const take = randomUUID();
      writeFileSync(join(folder(id), `${take}.glb`), clip);
      motion.takes.push({ id: take, seed, warnings });
      save(motion);
    },
    note: (id, changes) => save({ ...get(id), ...changes }),
    saved(id, take, { pack, path }) {
      const motion = get(id);
      takeOf(motion, take).saved = { pack, path };
      return save(motion);
    },
    take: (id, take) => takeOf(get(id), take),
    remove(id) {
      rmSync(folder(id), { recursive: true, force: true });
      byId.delete(id);
      sorted = null;
    },
  };
}
