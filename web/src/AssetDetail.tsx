import { ChevronLeft, ChevronRight } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { type Asset, type Linked, loadLinks } from "@/api";
import { Thumb } from "@/Thumb";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { SoundView } from "@/viewers/SoundView";
import { TextureView } from "@/viewers/TextureView";

const ModelView = lazy(() => import("@/viewers/ModelView"));

type Props = {
  asset: Asset | null;
  packTitle: (pack: string) => string;
  list: string;
  picked: boolean;
  onTogglePick: (asset: Asset) => void;
  onTag: (tag: string) => void;
  onOpen: (asset: Asset) => void;
  /** The assets before and after this one in the results: null at either end, or for an asset opened from a link. */
  prev: Asset | null;
  next: Asset | null;
  onClose: () => void;
};

export function AssetDetail({
  asset,
  packTitle,
  list,
  picked,
  onTogglePick,
  onTag,
  onOpen,
  prev,
  next,
  onClose,
}: Props) {
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [links, setLinks] = useState<{ path: string; uses: Linked[]; usedBy: Linked[] } | null>(
    null,
  );
  useEffect(() => {
    if (!asset) return;
    let current = true;
    void loadLinks(asset).then((found) => current && setLinks({ path: asset.path, ...found }));
    return () => {
      current = false;
    };
  }, [asset]);
  const neighbours = useMemo(
    () => [prev, next].filter((a) => a !== null).filter(shows3d),
    [prev, next],
  );
  const shown = links && asset && links.path === asset.path ? links : null;
  return (
    <Sheet open={asset !== null} onOpenChange={(open) => open || onClose()}>
      <SheetContent
        className="overflow-y-auto"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" && prev) onOpen(prev);
          if (event.key === "ArrowRight" && next) onOpen(next);
        }}
      >
        {asset && (
          <>
            <SheetHeader>
              <SheetTitle className="break-all">{asset.name}</SheetTitle>
              <SheetDescription>{asset.caption || "No caption yet."}</SheetDescription>
              <div className="flex gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Previous asset"
                  title="Previous asset (←)"
                  disabled={!prev}
                  onClick={() => prev && onOpen(prev)}
                >
                  <ChevronLeft />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Next asset"
                  title="Next asset (→)"
                  disabled={!next}
                  onClick={() => next && onOpen(next)}
                >
                  <ChevronRight />
                </Button>
              </div>
            </SheetHeader>
            <div className="flex flex-col gap-4 px-4 pb-6">
              <Preview asset={asset} neighbours={neighbours} />
              <div className="flex gap-2">
                <Button
                  variant={picked ? "secondary" : "default"}
                  onClick={() => onTogglePick(asset)}
                >
                  {picked ? `Remove from "${list}"` : `Add to "${list}"`}
                </Button>
                <Button
                  variant="outline"
                  onClick={async () => {
                    await navigator.clipboard.writeText(asset.path);
                    setCopiedPath(asset.path);
                  }}
                >
                  {copiedPath === asset.path ? "Copied" : "Copy path"}
                </Button>
              </div>
              {asset.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {asset.tags.map((tag) => (
                    <Badge
                      key={tag}
                      variant="outline"
                      render={<button type="button" onClick={() => onTag(tag)} />}
                    >
                      {tag}
                    </Badge>
                  ))}
                </div>
              )}
              <code className="rounded-md bg-muted p-2 text-xs break-all">{asset.path}</code>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                {facts(asset, packTitle).map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="break-all">{value}</dd>
                  </div>
                ))}
              </dl>
              {shown && <LinkList title="Uses" items={shown.uses} onOpen={onOpen} />}
              {shown && <LinkList title="Used by" items={shown.usedBy} onOpen={onOpen} />}
              {typeof asset.metadata.fabUrl === "string" && (
                <Button
                  variant="link"
                  className="self-start"
                  render={<a href={asset.metadata.fabUrl} target="_blank" rel="noreferrer" />}
                >
                  Open on Fab
                </Button>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

const media = (asset: Asset, role: Asset["media"][number]["role"]) =>
  asset.media.find((entry) => entry.role === role)?.file;
const shows3d = (asset: Asset) =>
  Boolean(media(asset, "model") ?? media(asset, "animation")) || asset.kind === "material";

function Preview({ asset, neighbours }: { asset: Asset; neighbours: Asset[] }) {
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
      <ModelView asset={asset} neighbours={neighbours} />
    </Suspense>
  );
}

function LinkList({
  title,
  items,
  onOpen,
}: {
  title: string;
  items: Linked[];
  onOpen: (asset: Asset) => void;
}) {
  if (!items.length) return null;
  return (
    <section className="flex flex-col gap-1 text-sm">
      <h3 className="font-medium">
        {title} ({items.length})
      </h3>
      <ul className="flex flex-col">
        {items.map((item) => (
          <li key={item.path} className="truncate" title={item.path}>
            {item.kind ? (
              <button
                type="button"
                className="text-primary underline-offset-4 hover:underline"
                onClick={() => onOpen(item)}
              >
                {item.name}
              </button>
            ) : (
              <span className="text-muted-foreground">{item.name}</span>
            )}
            {item.kind && <span className="text-muted-foreground"> · {item.kind}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

// Unreal reports a sound that loops forever as 10000 seconds long.
const LOOPS_FOREVER = 10000;

function facts(asset: Asset, packTitle: (pack: string) => string) {
  const m = asset.metadata;
  const size = Array.isArray(m.sizeCm)
    ? `${m.sizeCm.map((n: number) => Math.round(n)).join(" × ")} cm`
    : null;
  const seconds = typeof m.durationSeconds === "number" ? m.durationSeconds : null;
  const rows: [string, unknown][] = [
    ["Kind", asset.kind],
    ["Pack", packTitle(asset.pack)],
    ["Size", size],
    ["Triangles", m.Triangles],
    ["Vertices", m.Vertices],
    ["LODs", m.lods],
    ["Collision shapes", m.collisionShapes],
    ["Resolution", m.width && m.height ? `${String(m.width)} × ${String(m.height)}` : null],
    ["Compression", m.compression],
    [
      "Length",
      seconds === null ? null : seconds >= LOOPS_FOREVER ? "Loops" : `${seconds.toFixed(1)} s`,
    ],
    ["Channels", m.channels],
    ["Sample rate", m.sampleRate && `${String(m.sampleRate)} Hz`],
    ["Engine", m.fabEngineVersion],
    ["Labeled by", asset.analyzer],
  ];
  return rows
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([label, value]) => [label, String(value)]);
}
