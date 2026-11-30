import {
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  File,
  Folder,
  FolderPlus,
  Info,
  Star,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { type Asset, type Linked, type Skeleton, loadLinks } from "@/api";
import { KindIcon, kindOf } from "@/KindIcon";
import { Thumb } from "@/Thumb";
import { IconButton, Tip } from "@/Tip";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog";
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
  /** Lists everything on a skeleton, given as its stored Skeleton value. */
  onSkeleton: (skeleton: string) => void;
  onOpen: (asset: Asset) => void;
  /** The assets before and after this one in the results: null at either end, or for an asset opened from a link. */
  prev: Asset | null;
  next: Asset | null;
  onClose: () => void;
};

// Facts the header, the badge and the footer already show.
const placed = new Set(["Kind", "Pack", "Length", "Fab page", "Fab NoAI"]);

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
  onSkeleton,
  onOpen,
  prev,
  next,
  onClose,
}: Props) {
  // Which of the asset's path or text was copied last, so its button says so.
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (value: string) => {
    await navigator.clipboard.writeText(value);
    setCopied(value);
  };
  const [links, setLinks] = useState<{
    path: string;
    uses: Linked[];
    usedBy: Linked[];
    skeleton: Skeleton | null;
    mesh: Asset | null;
  } | null>(null);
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
  const fact = (label: string) => asset?.facts.find(([l]) => l === label)?.[1];
  const length = fact("Length");
  const fab = fact("Fab page");
  const pickLabel = picked ? `Remove from "${list}"` : `Add to "${list}"`;
  return (
    <Dialog open={asset !== null} onOpenChange={(open) => open || onClose()}>
      <GrowingDialogContent
        from={from}
        showCloseButton={false}
        className="sm:max-w-4xl"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" && prev) onOpen(prev);
          if (event.key === "ArrowRight" && next) onOpen(next);
        }}
      >
        {asset && (
          <>
            <div className="flex items-center gap-3">
              <KindIcon asset={asset} className="size-10 shrink-0 rounded-lg bg-muted p-2.5" />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <DialogTitle>
                  <Tip label={asset.name}>
                    <span className="inline-block max-w-full truncate align-top">{asset.name}</span>
                  </Tip>
                </DialogTitle>
                <DialogDescription>
                  <span className="block truncate">
                    {packTitle(asset.pack)}
                    {length && ` · ${length}`}
                  </span>
                </DialogDescription>
              </div>
              {fact("Fab NoAI") === "yes" && (
                <Tip label="The seller opted out of AI training on Fab">
                  <Badge variant="outline">NoAI</Badge>
                </Tip>
              )}
              <div className="flex shrink-0 items-center gap-0.5">
                <IconButton label={pickLabel} onClick={() => onTogglePick(asset)}>
                  <Star className={picked ? "fill-primary text-primary" : ""} />
                </IconButton>
                <IconButton
                  label={`Add to ${project || "a project"}…`}
                  onClick={() => onAddToProject(asset)}
                >
                  <FolderPlus />
                </IconButton>
                <IconButton
                  label={copied === asset.path ? "Copied" : "Copy path"}
                  onClick={() => void copy(asset.path)}
                >
                  {copied === asset.path ? <Check /> : <Copy />}
                </IconButton>
                <IconButton
                  label={
                    copied === asset.text
                      ? "Copied"
                      : "Copy as text for agents, the same text search returns"
                  }
                  onClick={() => void copy(asset.text)}
                >
                  {copied === asset.text ? <Check /> : <Bot />}
                </IconButton>
                <span className="mx-1 h-5 w-px bg-border" />
                <IconButton
                  label="Previous (←)"
                  disabled={!prev}
                  onClick={() => prev && onOpen(prev)}
                >
                  <ChevronLeft />
                </IconButton>
                <IconButton label="Next (→)" disabled={!next} onClick={() => next && onOpen(next)}>
                  <ChevronRight />
                </IconButton>
                <IconButton label="Close" onClick={onClose}>
                  <X />
                </IconButton>
              </div>
            </div>
            <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_18rem]">
              <div className="relative">
                <Preview asset={asset} neighbours={neighbours} />
                {asset.media.length === 0 && asset.kind !== "material" && (
                  <Tip label="Only a thumbnail so far: this pack was cataloged before 3D models, full textures and sounds were saved. Staging the pack again adds them.">
                    <span className="absolute bottom-2 left-2 rounded-md bg-background/80 p-1">
                      <Info aria-label="Only a thumbnail" className="size-4" />
                    </span>
                  </Tip>
                )}
              </div>
              <aside className="flex min-w-0 flex-col gap-4 text-sm">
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
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                  {shown?.mesh && (
                    <>
                      <dt className="text-muted-foreground">Mesh</dt>
                      <dd className="min-w-0">
                        <MeshLink mesh={shown.mesh} packTitle={packTitle} onOpen={onOpen} />
                      </dd>
                    </>
                  )}
                  {asset.facts
                    .filter(([label]) => !placed.has(label))
                    .map(([label, value]) => (
                      <div key={label} className="contents">
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="line-clamp-2 break-words">
                          {label === "Skeleton" && shown?.skeleton ? (
                            <SkeletonLink skeleton={shown.skeleton} onClick={onSkeleton} />
                          ) : (
                            value
                          )}
                        </dd>
                      </div>
                    ))}
                </dl>
                <Tip label={asset.path}>
                  <div className="flex max-w-full items-center gap-1.5 self-start text-xs text-muted-foreground">
                    <Folder className="size-3.5 shrink-0" />
                    <span className="truncate">{asset.path}</span>
                  </div>
                </Tip>
                {shown && (
                  <LinkList
                    key={asset.path + "uses"}
                    title="Uses"
                    items={shown.uses}
                    onOpen={onOpen}
                  />
                )}
                {shown && (
                  <LinkList
                    key={asset.path + "usedBy"}
                    title="Used by"
                    items={shown.usedBy}
                    onOpen={onOpen}
                  />
                )}
                <p className="mt-auto text-xs text-muted-foreground">
                  {asset.analyzer && (
                    <Tip label={`Labeled by ${asset.analyzer}`}>
                      <span>Described by AI</span>
                    </Tip>
                  )}
                  {asset.analyzer && fab && " · "}
                  {fab && (
                    <a
                      className="underline-offset-4 hover:text-foreground hover:underline"
                      href={fab}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open on Fab ↗
                    </a>
                  )}
                </p>
              </aside>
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

// Long lists show their first few, so the popup never scrolls until asked.
const SHOWN_LINKS = 4;

function LinkList({
  title,
  items,
  onOpen,
}: {
  title: string;
  items: Linked[];
  onOpen: (asset: Asset) => void;
}) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const visible = all ? items : items.slice(0, SHOWN_LINKS);
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs text-muted-foreground">
        {title} ({items.length})
      </h3>
      <ul className="flex flex-col gap-0.5">
        {visible.map((item) => {
          const [Icon, kind] = item.kind ? kindOf(item) : [File, "Not in the catalog"];
          return (
            <li key={item.path} className="min-w-0">
              <Tip label={`${kind}: ${item.path}`}>
                {item.kind ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-1.5 text-left hover:underline"
                    onClick={() => onOpen(item)}
                  >
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{item.name}</span>
                  </button>
                ) : (
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Icon className="size-3.5 shrink-0" />
                    <span className="truncate">{item.name}</span>
                  </span>
                )}
              </Tip>
            </li>
          );
        })}
      </ul>
      {items.length > SHOWN_LINKS && !all && (
        <button
          type="button"
          className="self-start text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setAll(true)}
        >
          +{items.length - SHOWN_LINKS} more
        </button>
      )}
    </section>
  );
}

function MeshLink({
  mesh,
  packTitle,
  onOpen,
}: {
  mesh: Asset;
  packTitle: (pack: string) => string;
  onOpen: (asset: Asset) => void;
}) {
  const [Icon] = kindOf(mesh);
  return (
    <Tip label={`Open the mesh this animation plays on, from ${packTitle(mesh.pack)}`}>
      <button
        type="button"
        className="flex max-w-full items-center gap-1.5 text-left underline-offset-4 hover:underline"
        onClick={() => onOpen(mesh)}
      >
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{mesh.name}</span>
      </button>
    </Tip>
  );
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function SkeletonLink({
  skeleton,
  onClick,
}: {
  skeleton: Skeleton;
  onClick: (skeleton: string) => void;
}) {
  return (
    <Tip label="Show every mesh and animation on this skeleton, from any pack">
      <button
        type="button"
        className="text-left underline-offset-4 hover:underline"
        onClick={() => onClick(skeleton.path)}
      >
        {skeleton.name}
        <span className="text-muted-foreground">
          {" "}
          · {count(skeleton["skeletal-mesh"], "mesh")}, {count(skeleton.animation, "animation")}
        </span>
      </button>
    </Tip>
  );
}
