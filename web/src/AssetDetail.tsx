import {
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  File,
  Folder,
  FolderMinus,
  FolderPlus,
  Info,
  Star,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type Asset,
  type Draft,
  type FittingAsset,
  type Fitting,
  type Linked,
  type ProjectGroup,
  type TagChange,
  type TagCount,
  type Worn,
  SHOWCASE,
  assetCopyPath,
  assetKey,
  generatedMesh,
  generatedMotion,
  generatedSound,
  masterLimits,
  canAddToProject,
  loadAsset,
  loadFitting,
  loadLinks,
  selectAnimationMesh,
  loadSimilar,
} from "@/api";
import { AuditionPanel } from "@/AuditionPanel";
import { actionCounts, nameHas, uniqueNames } from "@/clips";
import { ClipList } from "@/ClipList";
import { GearPanel } from "@/GearPanel";
import type { Place } from "@/gear/places";
import { KindIcon, kindOf } from "@/KindIcon";
import { LabelSection, type NewLabel } from "@/Labels";
import { MeshDelivery } from "@/MeshDelivery";
import { MeshHistory } from "@/MeshHistory";
import { CustomSoundDelete } from "@/GenerateSound";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Thumb } from "@/Thumb";
import { Clipped, IconButton, Tip } from "@/Tip";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { GrowingDialogContent } from "@/components/variants/dialog";
import { Skins } from "@/Skins";
import { StepList } from "@/Steps";
import { TagEditor } from "@/Tags";
import { UsedIn } from "@/UsedIn";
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
  /** The parts of that project, empty until it has been read. */
  groups: ProjectGroup[];
  onGroup: (id: string) => void;
  onAddToProject: (asset: Asset) => void;
  onAddSetToProject: (set: string) => void;
  onRemoveFromProject: (asset: Asset) => void;
  projectItems: { value: string; label: string }[];
  onProject: (value: string) => void;
  /** Labels used in any project, the last used first, to suggest. */
  labels: string[];
  onLabel: (labels: NewLabel[]) => Promise<void>;
  /** Your tags across the catalog, most used first, to suggest. */
  tags: TagCount[];
  onRetag: (change: TagChange) => Promise<void>;
  /** Lists the assets with this tag of yours. */
  onUserTag: (tag: string) => void;
  /** Searches for the words of an AI tag. */
  onTag: (tag: string) => void;
  /** Lists everything on a skeleton, given as its stored Skeleton value. */
  onSkeleton: (skeleton: string) => void;
  /** within: the clips Previous and Next step through, when one is opened from an animation list. */
  onOpen: (asset: Asset, within?: Asset[]) => void;
  onGenerate: (asset: Asset) => void;
  /** Opens the steps a mesh was made in. */
  onSteps: (draft: Draft) => void;
  onDeleteSound: () => void;
  /** The assets before and after this one in the results: null at either end, or for an asset opened from a link. */
  prev: Asset | null;
  next: Asset | null;
  onClose: () => void;
};

// Facts the header, the badge and the footer already show.
const placed = new Set(["Kind", "Pack", "Length", "Size", "Fab page", "Fab NoAI"]);

export function AssetDetail({
  asset,
  from,
  packTitle,
  list,
  picked,
  onTogglePick,
  project,
  groups,
  onGroup,
  onAddToProject,
  onAddSetToProject,
  onRemoveFromProject,
  projectItems,
  onProject,
  labels,
  onLabel,
  tags,
  onRetag,
  onUserTag,
  onTag,
  onSkeleton,
  onOpen,
  onGenerate,
  onSteps,
  onDeleteSound,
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
  const [links, setLinks] = useState<
    (Awaited<ReturnType<typeof loadLinks>> & { key: string }) | null
  >(null);
  const [fitting, setFitting] = useState<(Fitting & { key: string }) | null>(null);
  useEffect(() => {
    if (!asset) return;
    let current = true;
    void loadLinks(asset).then((found) => current && setLinks({ key: assetKey(asset), ...found }));
    if (asset.kind === "skeletal-mesh" || asset.kind === "animation")
      void loadFitting(asset).then(
        (found) => current && setFitting({ key: assetKey(asset), ...found }),
      );
    return () => {
      current = false;
    };
  }, [asset]);
  const neighbours = useMemo(
    () => [prev, next].filter((a) => a !== null).filter(shows3d),
    [prev, next],
  );
  const shown = links && asset && links.key === assetKey(asset) ? links : null;
  const fits = fitting && asset && fitting.key === assetKey(asset) ? fitting : null;
  // The clip playing on a character, until another asset opens.
  const [played, setPlayed] = useState<{ on: string; clip: FittingAsset } | null>(null);
  const playing = played && asset && played.on === assetKey(asset) ? played.clip : null;
  const copyPath = asset ? assetCopyPath(asset) : "";
  const limits = !SHOWCASE && asset ? masterLimits(asset) : null;
  const generated = !SHOWCASE && asset ? generatedSound(asset) : null;
  const recipe = generated ?? (!SHOWCASE && asset ? generatedMotion(asset) : null);
  const made = !SHOWCASE && asset ? generatedMesh(asset) : null;
  const fact = (label: string) => asset?.facts.find(([l]) => l === label)?.[1];
  const measure = fact("Length") ?? fact("Size");
  const fab = fact("Fab page");
  const popup = useRef<HTMLDivElement>(null);
  const labelInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    popup.current?.scrollTo(0, 0);
  }, [asset]);
  // The key of the character whose clips play together, so opening another asset ends it.
  const [auditioned, setAuditioned] = useState("");
  const auditioning = asset !== null && auditioned === assetKey(asset);
  // What the character on screen tries on, until another asset opens. places: null until its shape has been read.
  const [gear, setGear] = useState<{ on: string; worn: Worn[]; places: Place[] | null }>();
  const trying = asset && gear?.on === assetKey(asset) ? gear : null;
  const setPlaces = useCallback(
    (places: Place[]) => setGear((now) => now && { ...now, places }),
    [],
  );
  const clips = asset?.kind === "skeletal-mesh" && media(asset, "model") && fits ? fits.fits : [];
  const pickLabel = picked ? `Remove from "${list}"` : `Add to "${list}"`;
  return (
    <Dialog open={asset !== null} onOpenChange={(open) => open || onClose()}>
      <GrowingDialogContent
        from={from}
        showCloseButton={false}
        ref={popup}
        // Focusing the first button by mouse would pop its tooltip on every open; the keyboard still gets it.
        initialFocus={(type) => type === "keyboard" || popup.current}
        className="sm:max-w-4xl"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" && prev) onOpen(prev);
          if (event.key === "ArrowRight" && next) onOpen(next);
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
        {asset && (
          <>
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
                {!SHOWCASE && (
                  <IconButton label={pickLabel} onClick={() => onTogglePick(asset)}>
                    <Star className={picked ? "fill-primary text-primary" : ""} />
                  </IconButton>
                )}
                {!SHOWCASE && canAddToProject(asset) && (
                  <IconButton
                    label={`Add to ${project || "a project"}…`}
                    onClick={() => onAddToProject(asset)}
                  >
                    <FolderPlus />
                  </IconButton>
                )}
                {asset.inProject && (
                  <IconButton
                    label={`Remove from ${project}…`}
                    onClick={() => onRemoveFromProject(asset)}
                  >
                    <FolderMinus />
                  </IconButton>
                )}
                <IconButton
                  label={copied === copyPath ? "Copied" : "Copy path"}
                  onClick={() => void copy(copyPath)}
                >
                  {copied === copyPath ? <Check /> : <Copy />}
                </IconButton>
                <IconButton
                  label={
                    copied === asset.text
                      ? "Copied"
                      : SHOWCASE
                        ? "Copy sample asset summary"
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
            <div className="grid min-w-0 grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_18rem]">
              {/* Stays in sight while the list of clips it plays scrolls. */}
              <div className="relative min-w-0 self-start md:sticky md:top-0">
                {auditioning && shown ? (
                  <AuditionPanel
                    character={asset}
                    clips={clips}
                    project={project}
                    onAddToProject={onAddSetToProject}
                  />
                ) : (
                  <Preview
                    asset={asset}
                    playing={playing}
                    characters={asset.kind === "animation" ? fits : null}
                    neighbours={neighbours}
                    worn={trying?.worn ?? null}
                    onPlaces={setPlaces}
                  />
                )}
                {asset.media.length === 0 && asset.kind !== "material" && (
                  <Tip label="Only a thumbnail so far: this pack was cataloged before 3D models, full textures and sounds were saved. Staging the pack again adds them.">
                    <span className="absolute bottom-2 left-2 rounded-md bg-background/80 p-1">
                      <Info aria-label="Only a thumbnail" className="size-4" />
                    </span>
                  </Tip>
                )}
              </div>
              <aside className="flex min-w-0 flex-col gap-4 text-sm">
                <div className="flex flex-wrap gap-2 empty:hidden">
                  {!SHOWCASE &&
                    asset.kind === "skeletal-mesh" &&
                    media(asset, "model") &&
                    !auditioning && (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-pressed={trying !== null}
                        onClick={() =>
                          setGear(
                            trying ? undefined : { on: assetKey(asset), worn: [], places: null },
                          )
                        }
                      >
                        {trying ? "Take gear off" : "Try on gear"}
                      </Button>
                    )}
                  {clips.length > 1 && (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-pressed={auditioning}
                      onClick={() => setAuditioned(auditioning ? "" : assetKey(asset))}
                    >
                      {auditioning ? "Back to the model" : "Play clips together"}
                    </Button>
                  )}
                </div>
                {trying && !auditioning && (
                  <GearPanel
                    key={trying.on}
                    places={trying.places}
                    worn={trying.worn}
                    onChange={(worn) => setGear({ ...trying, worn })}
                  />
                )}
                {fits && clips.length > 0 && !auditioning && (
                  <ClipList
                    key={assetKey(asset) + "clips"}
                    fitting={fits}
                    playing={playing}
                    onPlay={(clip) => {
                      setPlayed(clip && { on: assetKey(asset), clip });
                      if (clip) selectAnimationMesh(assetKey(asset));
                    }}
                    onOpen={(clip) => void loadAsset(clip.pack, clip.path).then((a) => onOpen(a))}
                    onTitle={
                      fits.rig
                        ? () => onSkeleton(`${fits.rig}-mannequin`)
                        : shown?.skeleton
                          ? () => onSkeleton(shown.skeleton!)
                          : undefined
                    }
                  />
                )}
                {!SHOWCASE && (
                  <LabelSection
                    asset={asset}
                    project={project}
                    projectItems={projectItems}
                    onProject={onProject}
                    known={labels}
                    onChange={onLabel}
                    // Back to the panel, so the arrow keys go on to the next asset.
                    onSaved={() => popup.current?.focus()}
                    inputRef={labelInput}
                  />
                )}
                {groups.length > 0 && (
                  <UsedIn
                    key={assetKey(asset) + "groups"}
                    asset={asset}
                    project={project}
                    groups={groups}
                    onGroup={onGroup}
                  />
                )}
                {made?.master && shown && (
                  <Skins
                    key={assetKey(asset) + "skins"}
                    asset={asset}
                    skins={shown.skins}
                    onOpen={onOpen}
                    onCreated={onSteps}
                  />
                )}
                {made && (
                  <MeshHistory
                    key={assetKey(asset) + "history"}
                    made={made}
                    draft={shown?.draft}
                    onSteps={onSteps}
                  />
                )}
                {limits && (
                  <MeshDelivery
                    key={assetKey(asset)}
                    asset={asset}
                    onPreview={onOpen}
                    {...limits}
                  />
                )}
                {recipe && (
                  <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
                    <h3 className="text-xs font-medium text-muted-foreground">Generation prompt</h3>
                    <p className="wrap-anywhere whitespace-pre-wrap">{recipe.prompt}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">Seed {recipe.seed}</p>
                    {generated && (
                      <div>
                        <Button variant="outline" size="sm" onClick={() => onGenerate(asset)}>
                          Generate more like this
                        </Button>
                      </div>
                    )}
                  </section>
                )}
                {!SHOWCASE && (
                  <section className="flex flex-col gap-2 rounded-lg border p-3">
                    <h3 className="text-xs font-medium text-muted-foreground">Your tags</h3>
                    <TagEditor
                      assets={[asset]}
                      known={tags}
                      onChange={onRetag}
                      onPick={onUserTag}
                    />
                  </section>
                )}
                <section className="flex flex-col gap-2 rounded-lg border border-dashed p-3">
                  <h3 className="flex justify-between gap-2 text-xs font-medium text-muted-foreground">
                    {SHOWCASE ? "Sample description" : "AI description"}
                    {asset.analyzer && <Clipped text={asset.analyzer} className="font-normal" />}
                  </h3>
                  <p className={asset.caption ? "" : "text-muted-foreground"}>
                    {asset.caption || "Not analyzed yet."}
                  </p>
                  {asset.aiTags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {asset.aiTags.map((tag) => (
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
                </section>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                  {shown?.mesh && (
                    <>
                      <dt className="text-muted-foreground">Pack mesh</dt>
                      <dd className="min-w-0">
                        <MeshLink mesh={shown.mesh} onOpen={onOpen} />
                      </dd>
                    </>
                  )}
                  {asset.facts
                    .filter(([label]) => !placed.has(label))
                    .map(([label, value]) => (
                      <div key={label} className="contents">
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="line-clamp-2 break-words">{value}</dd>
                      </div>
                    ))}
                </dl>
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <Folder className="size-3.5 shrink-0" />
                    <Clipped text={asset.path} />
                  </div>
                  {!SHOWCASE && shown?.canDeleteSound && (
                    <CustomSoundDelete
                      key={assetKey(asset)}
                      asset={asset}
                      onDeleted={onDeleteSound}
                    />
                  )}
                </div>
                {shown?.skeleton && asset.kind === "animation" && (
                  <LinkList
                    key={assetKey(asset) + "animations"}
                    title="Animations"
                    searchable
                    onTitle={() => onSkeleton(shown.skeleton!)}
                    items={uniqueNames(shown.animations)}
                    onOpen={onOpen}
                  />
                )}
                {media(asset, "audio") && (
                  <SimilarSounds key={asset.pack + asset.path} asset={asset} onOpen={onOpen} />
                )}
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
                <StepList asset={asset} />
                <p className="mt-auto text-xs text-muted-foreground">
                  {SHOWCASE && "Fictional Unreal reference · Not a downloadable Unreal asset"}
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

function Preview({
  asset,
  ...view
}: {
  asset: Asset;
  playing: FittingAsset | null;
  characters: Fitting | null;
  neighbours: Asset[];
  worn: Worn[] | null;
  onPlaces: (places: Place[]) => void;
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
      <ModelView asset={asset} {...view} />
    </Suspense>
  );
}

// Long lists show their first few, so the popup never scrolls until asked.
const SHOWN_LINKS = 4;

function LinkList({
  searchable,
  title,
  onTitle,
  items,
  onOpen,
}: {
  title: string;
  searchable?: boolean;
  /** Makes the title a button, for a list that has a page of its own. */
  onTitle?: () => void;
  items: Linked[];
  /** within: the assets the list shows for the current search, in order. */
  onOpen: (asset: Asset, within: Asset[]) => void;
}) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  if (!items.length) return null;
  const matches = query ? items.filter((item) => nameHas(item, query)) : items;
  const openable = matches.filter((item): item is Asset => item.kind !== undefined);
  const search = (next: string) => {
    setQuery(next);
    setAll(false);
  };
  const visible = all ? matches : matches.slice(0, SHOWN_LINKS);
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs text-muted-foreground">
        {onTitle ? (
          <button
            type="button"
            className="underline-offset-4 hover:text-foreground hover:underline"
            onClick={onTitle}
          >
            {title} ({items.length}) →
          </button>
        ) : (
          `${title} (${items.length})`
        )}
      </h3>
      {searchable && items.length > SHOWN_LINKS && (
        <Input
          type="search"
          aria-label="Find animations"
          placeholder="Find animations…"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {searchable && items.length > SHOWN_LINKS && (
        <div className="flex flex-wrap gap-1">
          {actionCounts(items).map(([action, count]) => (
            <Button
              key={action}
              size="xs"
              variant={query === action ? "secondary" : "ghost"}
              aria-pressed={query === action}
              onClick={() => search(query === action ? "" : action)}
            >
              {action} {count}
            </Button>
          ))}
        </div>
      )}
      {!matches.length && <p>No matching animations</p>}
      <ul className="flex flex-col gap-0.5">
        {visible.map((item) => {
          const Icon = item.kind ? kindOf(item)[0] : File;
          return (
            <li key={item.kind ? assetKey(item) : item.path} className="min-w-0">
              {item.kind ? (
                <button
                  type="button"
                  className="flex w-full items-center gap-1.5 text-left hover:underline"
                  onClick={() => onOpen(item, openable)}
                >
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <Clipped text={item.name} />
                </button>
              ) : (
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Icon className="size-3.5 shrink-0" />
                  <Clipped text={item.name} />
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {matches.length > SHOWN_LINKS && !all && (
        <button
          type="button"
          className="self-start text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setAll(true)}
        >
          +{matches.length - SHOWN_LINKS} more
        </button>
      )}
    </section>
  );
}

// Asked for, not loaded with every sound, since it compares against every sound in the catalog.
function SimilarSounds({ asset, onOpen }: { asset: Asset; onOpen: (asset: Asset) => void }) {
  const [sounds, setSounds] = useState<Asset[] | null | undefined>(undefined);
  if (sounds === undefined)
    return (
      <button
        type="button"
        className="self-start text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        onClick={() => void loadSimilar(asset).then((found) => setSounds(found.sounds))}
      >
        Find similar sounds
      </button>
    );
  if (sounds === null)
    return (
      <p className="text-xs text-muted-foreground">
        Similar sounds show once the import has heard this one.
      </p>
    );
  return <LinkList title="Similar sounds" items={sounds} onOpen={onOpen} />;
}

function MeshLink({ mesh, onOpen }: { mesh: Asset; onOpen: (asset: Asset) => void }) {
  const [Icon] = kindOf(mesh);
  return (
    <button
      type="button"
      className="flex max-w-full items-center gap-1.5 text-left underline-offset-4 hover:underline"
      onClick={() => onOpen(mesh)}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <Clipped text={mesh.name} />
    </button>
  );
}
