import type { Asset } from "@/api";

export function Thumb({ asset }: { asset: Pick<Asset, "name" | "kind" | "previews"> }) {
  return asset.previews[0] ? (
    <img
      className="aspect-square w-full bg-muted object-contain"
      src={asset.previews[0]}
      loading="lazy"
      decoding="async"
      alt={asset.name}
    />
  ) : (
    <div className="grid aspect-square w-full place-items-center bg-muted text-xs text-muted-foreground">
      {asset.kind}
    </div>
  );
}
