import { type GLTF, GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { type Asset } from "@/api";
import { type Motion, canAudition, readMotion, remarks } from "@/audition";
import { type Chosen, type Clip, byCoverage, candidates, clipUrl, isAction } from "@/clips";
import { fitClip } from "@/viewers/fit-clip";
import { sceneOf } from "@/viewers/ModelView";

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
/** The character of the last suggestions, as it is asked for again with each group and action. */
let last: { url: string; model: Promise<GLTF> } | undefined;
function modelAt(url: string) {
  if (last?.url === url) return last.model;
  const model = loader.loadAsync(url);
  last = { url, model };
  model.catch(() => (last = undefined));
  return model;
}

/**
 * A clip for each role that moves the way the role says on this character, since names can't be trusted: packs do name
 * clips after the wrong side. A role nothing fits is left out, but an action gets the closest name: the page says what is off.
 */
export async function suggest(
  character: Asset,
  roles: string[],
  clips: Clip[],
  idleUrl: string | undefined,
): Promise<Chosen> {
  const model = await modelAt((await sceneOf(character)).model!);
  if (!canAudition(model.scene)) return {};
  const read = async (url: string) => {
    const clip = await loader.loadAsync(url);
    return readMotion(model.scene, fitClip(clip.animations[0], clip, model));
  };
  const likely = candidates(roles, clips);
  const urls = new Set(likely.flatMap(({ found }) => found.map(clipUrl)));
  if (idleUrl) urls.add(idleUrl);
  const motions = new Map<string, Motion>(
    await Promise.all([...urls].map(async (url) => [url, await read(url)] as const)),
  );
  const fitting = (role: string, found: Clip[], idle?: Motion) => {
    const fit = found.filter((clip) => {
      const motion = motions.get(clipUrl(clip))!;
      return !remarks(new Map([...(idle ? [["Idle", idle] as const] : []), [role, motion]])).length;
    });
    return fit.length || !isAction(role) ? fit : found.slice(0, 1);
  };
  const [ownIdle] = fitting("Idle", likely.find(({ role }) => role === "Idle")?.found ?? []);
  const idle = motions.get(idleUrl ?? (ownIdle ? clipUrl(ownIdle) : ""));
  return Object.fromEntries(
    byCoverage(
      likely.map(({ role, found }) => ({ role, found: fitting(role, found, idle) })),
    ).flatMap(({ role, found }) => (found[0] ? [[role, clipUrl(found[0])]] : [])),
  );
}
