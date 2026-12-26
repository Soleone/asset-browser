import { ChevronLeft, ChevronRight, Info, X } from "lucide-react";
import { lazy, type RefObject, Suspense, useEffect, useMemo, useRef } from "react";
import type { Asset } from "@/api";
import { AssetAbout, AssetActions, type AssetHandlers } from "@/AssetAbout";
import { KindIcon } from "@/KindIcon";
import { Thumb } from "@/Thumb";
import { Clipped, IconButton, Tip } from "@/Tip";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { GrowingDialogContent } from "@/components/variants/dialog";
import { SoundView } from "@/viewers/SoundView";
import { TextureView } from "@/viewers/TextureView";

const ModelView = lazy(() => import("@/viewers/ModelView"));

export function AssetDetail({
  asset,
  from,
  packTitle,
  prev,
  next,
  onStep,
  onClose,
  ...handlers
}: AssetHandlers & {
  asset: Asset;
  /** Where the card that opened the asset sits on screen, so the popup grows out of it. */
  from: DOMRect | null;
  packTitle: (pack: string) => string;
  /** The assets before and after this one in the results: null at either end, or for an asset opened from a link. */
  prev: Asset | null;
  next: Asset | null;
  onStep: (asset: Asset) => void;
  onClose: () => void;
}) {
  const neighbours = useMemo(
    () => [prev, next].filter((a) => a !== null).filter(shows3d),
    [prev, next],
  );
  const fact = (label: string) => asset.facts.find(([l]) => l === label)?.[1];
  const measure = fact("Length") ?? fact("Size");
  const popup = useRef<HTMLDivElement>(null);
  const labelInput = useRef<HTMLInputElement>(null);
  const viewDirection = useRef<readonly [number, number, number] | null>(null);
  useEffect(() => {
    popup.current?.scrollTo(0, 0);
  }, [asset]);
  return (
    <Dialog open onOpenChange={(open) => open || onClose()}>
      <GrowingDialogContent
        from={from}
        showCloseButton={false}
        ref={popup}
        // Focusing the first button by mouse would pop its tooltip on every open; the keyboard still gets it.
        initialFocus={(type) => type === "keyboard" || popup.current}
        className="sm:max-w-4xl"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" && prev) onStep(prev);
          if (event.key === "ArrowRight" && next) onStep(next);
          if (
            event.key.toLowerCase() === "l" &&
            !(event.ctrlKey || event.metaKey || event.altKey) &&
            !(event.target as HTMLElement).closest("input, textarea") &&
            labelInput.current
          ) {
            event.preventDefault();
            labelInput.current.select();
          }
        }}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-3 sm:flex-nowrap">
          <KindIcon asset={asset} tip className="size-10 shrink-0 rounded-lg bg-muted p-2.5" />
          <div className="flex min-w-0 flex-1 basis-2/3 flex-col gap-0.5 sm:basis-auto">
            <DialogTitle>
              <Clipped text={asset.name} className="inline-block max-w-full align-top" />
            </DialogTitle>
            <DialogDescription>
              <span className="block truncate">
                {packTitle(asset.pack)}
                {measure && ` · ${measure}`}
              </span>
            </DialogDescription>
          </div>
          {fact("Fab NoAI") === "yes" && (
            <Tip label="The seller opted out of AI training on Fab">
              <Badge variant="outline">NoAI</Badge>
            </Tip>
          )}
          <div className="flex shrink-0 items-center justify-end gap-0.5 max-sm:w-full">
            <AssetActions asset={asset} {...handlers} />
            <span className="mx-1 h-5 w-px bg-border" />
            <IconButton label="Previous (←)" disabled={!prev} onClick={() => prev && onStep(prev)}>
              <ChevronLeft />
            </IconButton>
            <IconButton label="Next (→)" disabled={!next} onClick={() => next && onStep(next)}>
              <ChevronRight />
            </IconButton>
            <IconButton label="Close" onClick={onClose}>
              <X />
            </IconButton>
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="relative min-w-0 self-start md:sticky md:top-0">
            <Preview asset={asset} neighbours={neighbours} viewDirection={viewDirection} />
            {asset.media.length === 0 && asset.kind !== "material" && (
              <Tip label="Only a thumbnail so far: this pack was cataloged before 3D models, full textures and sounds were saved. Staging the pack again adds them.">
                <span className="absolute bottom-2 left-2 rounded-md bg-background/80 p-1">
                  <Info aria-label="Only a thumbnail" className="size-4" />
                </span>
              </Tip>
            )}
          </div>
          <aside className="flex min-w-0 flex-col gap-4 text-sm">
            <AssetAbout
              asset={asset}
              {...handlers}
              labelInput={labelInput}
              // Back to the panel, so the arrow keys go on to the next asset.
              onLabeled={() => popup.current?.focus()}
            />
          </aside>
        </div>
      </GrowingDialogContent>
    </Dialog>
  );
}

const media = (asset: Asset, role: Asset["media"][number]["role"]) =>
  asset.media.find((entry) => entry.role === role)?.file;
const shows3d = (asset: Asset) =>
  Boolean(media(asset, "model") ?? media(asset, "animation")) || asset.kind === "material";

function Preview({
  asset,
  neighbours,
  viewDirection,
}: {
  asset: Asset;
  neighbours: Asset[];
  viewDirection: RefObject<readonly [number, number, number] | null>;
}) {
  const audio = media(asset, "audio");
  const texture = media(asset, "texture");
  if (audio) return <SoundView key={audio} src={audio} />;
  if (texture) return <TextureView key={texture} src={texture} />;
  const thumb = (
    <div className="overflow-hidden rounded-lg">
      <Thumb asset={asset} />
    </div>
  );
  if (!shows3d(asset)) return thumb;
  return (
    <Suspense fallback={thumb}>
      <ModelView asset={asset} neighbours={neighbours} viewDirection={viewDirection} />
    </Suspense>
  );
}
