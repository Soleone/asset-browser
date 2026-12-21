import { expect, test } from "vite-plus/test";
import { mannyModel, motionLink } from "@/motion";

test("browse.motion: only the opt-in build links the verified Manny model to local generation", () => {
  const asset = {
    kind: "skeletal-mesh",
    media: [{ role: "model" as const, file: `${mannyModel}.glb`, bytes: 935740 }],
  };
  expect(motionLink("motion", asset)).toBe(`http://127.0.0.1:4375/?target=${mannyModel}`);
  for (const mode of ["production", "showcase", "development"])
    expect(motionLink(mode, asset)).toBeNull();
  expect(motionLink("motion", { ...asset, kind: "animation" })).toBeNull();
  expect(
    motionLink("motion", { ...asset, media: [{ ...asset.media[0]!, file: "SKM_Manny.glb" }] }),
  ).toBeNull();
});
