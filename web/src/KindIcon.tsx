import {
  AudioLines,
  Blend,
  Bone,
  Box,
  ImageIcon,
  Layers,
  type LucideIcon,
  Palette,
  PersonStanding,
  Sparkles,
  Sticker,
  Workflow,
} from "lucide-react";
import type { Asset } from "@/api";
import { Tip } from "@/Tip";

const kinds: Record<string, [LucideIcon, string]> = {
  "static-mesh": [Box, "Static mesh"],
  "skeletal-mesh": [Bone, "Skeletal mesh"],
  animation: [PersonStanding, "Animation"],
  texture: [ImageIcon, "Texture"],
  material: [Palette, "Material"],
  decal: [Sticker, "Decal"],
  vfx: [Sparkles, "Visual effect"],
  sound: [AudioLines, "Sound"],
};

// Composites, which only arrange other assets, get their own icon so they stand apart from the clips they use.
// The search filter hides the same classes (composites in src/catalog.js).
const composites: Record<string, [LucideIcon, string]> = {
  SoundCue: [Workflow, "Sound cue: plays other sounds"],
  MetaSoundSource: [Workflow, "MetaSound: a sound graph"],
  BlendSpace: [Blend, "Blend space: blends other animations"],
  BlendSpace1D: [Blend, "Blend space: blends other animations"],
  AnimMontage: [Layers, "Montage: built from other animations"],
  AnimComposite: [Layers, "Composite: built from other animations"],
};

export const kindOf = (asset: Asset): [LucideIcon, string] =>
  composites[asset.metadata.unrealClass as string] ?? kinds[asset.kind] ?? [Box, asset.kind];

/** tip: name the kind in a tooltip, left off where icons repeat down a list. */
export function KindIcon({
  asset,
  className,
  tip = false,
}: {
  asset: Asset;
  className: string;
  tip?: boolean;
}) {
  const [Icon, label] = kindOf(asset);
  const icon = (
    <span className={className}>
      <Icon aria-label={label} className="size-full" />
    </span>
  );
  return tip ? <Tip label={label}>{icon}</Tip> : icon;
}
