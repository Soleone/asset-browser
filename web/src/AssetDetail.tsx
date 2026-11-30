import { ChevronLeft, ChevronRight } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { type Asset, type Linked, loadLinks } from "@/api";
import { Thumb } from "@/Thumb";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { GrowingDialogContent } from "@/components/variants/dialog";
import { SoundView } from "@/viewers/SoundView";
import { TextureView } from "@/viewers/TextureView";

const ModelView = lazy(() => import("@/viewers/ModelView"));

type Props = {
  asset: Asset | null;
  /** Where the card that opened the asset sits on screen, so the popup grows out of it. */
  from: DOMRect | null;
  packTitle: (pack: string) => string;
  list: string;
  picked: boolean;
  onTogglePick: (asset: Asset) => void;
  /** The project chosen in the header, empty when none. */
  project: string;
  onAddToProject: (asset: Asset) => void;
  onTag: (tag: string) => void;
  onOpen: (asset: Asset) => void;
  /** The assets before and after this one in the results: null at either end, or for an asset opened from a link. */
  prev: Asset | null;
  next: Asset | null;
  onClose: () => void;
};

export function AssetDetail({
  asset,
  from,
  packTitle,
  list,
  picked,
  onTogglePick,
  project,
  onAddToProject,
  onTag,
  onOpen,
  prev,
  next,
  onClose,
}: Props) {
  // Which of the asset's path or text was copied last, so the button says so.
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (value: string) => {
    await navigator.clipboard.writeText(value);
    setCopied(value);
  };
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
    <Dialog open={asset !== null} onOpenChange={(open) => open || onClose()}>
      <GrowingDialogContent
        from={from}
        className="sm:max-w-5xl"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" && prev) onOpen(prev);
          if (event.key === "ArrowRight" && next) onOpen(next);
        }}
      >
        {asset && (
          <>
            <div className="flex items-start gap-3 pr-8">
              <DialogHeader className="min-w-0 flex-1">
                <DialogTitle className="break-all">{asset.name}</DialogTitle>
                <DialogDescription>
                  {asset.kind.replace("-", " ")} · {packTitle(asset.pack)}
                </DialogDescription>
              </DialogHeader>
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
            </div>
            <div className="grid gap-6 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <div className="flex flex-col gap-4">
                <Preview asset={asset} neighbours={neighbours} />
                {asset.media.length === 0 && asset.kind !== "material" && (
                  <p className="text-xs text-muted-foreground">
                    Only a thumbnail so far: this pack was cataloged before 3D models, full textures
                    and sounds were saved. Staging the pack again adds them.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant={picked ? "secondary" : "default"}
                    onClick={() => onTogglePick(asset)}
                  >
                    {picked ? `Remove from "${list}"` : `Add to "${list}"`}
                  </Button>
                  <Button variant="outline" onClick={() => void copy(asset.path)}>
                    {copied === asset.path ? "Copied" : "Copy path"}
                  </Button>
                  <Button variant="outline" onClick={() => onAddToProject(asset)}>
                    Add to {project || "a project"}…
                  </Button>
                </div>
              </div>
              <div className="flex flex-col gap-4">
                <section className="flex flex-col gap-2 text-sm">
                  <h3 className="font-medium">What the AI saw</h3>
                  <p className={asset.caption ? "" : "text-muted-foreground"}>
                    {asset.caption || "Not analyzed yet."}
                  </p>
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
                  {asset.analyzer && (
                    <p className="text-xs text-muted-foreground">Labeled by {asset.analyzer}</p>
                  )}
                </section>
                <section className="flex flex-col gap-2 text-sm">
                  <h3 className="font-medium">Details</h3>
                  <code className="rounded-md bg-muted p-2 text-xs break-all">{asset.path}</code>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                    {asset.facts.map(([label, value]) => (
                      <div key={label} className="contents">
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="break-all">
                          {value.startsWith("https://") ? (
                            <a
                              className="text-primary underline-offset-4 hover:underline"
                              href={value}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Open on Fab
                            </a>
                          ) : (
                            value
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
                {shown && <LinkList title="Uses" items={shown.uses} onOpen={onOpen} />}
                {shown && <LinkList title="Used by" items={shown.usedBy} onOpen={onOpen} />}
                <details className="text-sm">
                  <summary className="font-medium">As text for agents</summary>
                  <p className="mt-1 text-xs text-muted-foreground">
                    The same text comes with each result of asset-browser search, and search matches
                    its words.
                  </p>
                  <pre className="mt-2 rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
                    {asset.text}
                  </pre>
                  <Button variant="outline" className="mt-2" onClick={() => void copy(asset.text)}>
                    {copied === asset.text ? "Copied" : "Copy text"}
                  </Button>
                </details>
              </div>
            </div>
          </>
        )}
      </GrowingDialogContent>
    </Dialog>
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
