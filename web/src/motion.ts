import type { Asset } from "@/api";

// The local proof uses one exact bind fixture, not any mesh with the same skeleton name.
export const mannyModel = "a92dc7e6bc9318b27303f19fb740b5af31e4be22f48a57cca3f50cb8e8c05b11";

export function motionLink(mode: string, asset: Pick<Asset, "kind" | "media">) {
  if (mode !== "motion" || asset.kind !== "skeletal-mesh") return null;
  if (!asset.media.some((m) => m.role === "model" && m.file === `${mannyModel}.glb`)) return null;
  return `http://127.0.0.1:4375/?target=${mannyModel}`;
}
