import { Bot, Check, Copy, File, Folder, FolderMinus, FolderPlus, Star } from "lucide-react";
import { type RefObject, useEffect, useState } from "react";
import {
  type Asset,
  type Draft,
  type Linked,
  type ProjectGroup,
  type TagChange,
  type TagCount,
  SHOWCASE,
  assetCopyPath,
  assetKey,
  canAddToProject,
  generatedMesh,
  generatedMotion,
  generatedSound,
  loadLinks,
  loadSimilar,
  masterLimits,
} from "@/api";
import { CustomSoundDelete } from "@/GenerateSound";
import { kindOf } from "@/KindIcon";
import { LabelSection, type NewLabel } from "@/Labels";
import { MeshDelivery } from "@/MeshDelivery";
import { MeshHistory } from "@/MeshHistory";
import { Skins } from "@/Skins";
import { StepList } from "@/Steps";
import { TagEditor } from "@/Tags";
import { Clipped, IconButton } from "@/Tip";
import { UsedIn } from "@/UsedIn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/** What the app does for the asset shown, in the popup as on a character's page. */
export type AssetHandlers = {
  list: string;
  isPicked: (asset: Asset) => boolean;
  onTogglePick: (asset: Asset) => void;
  /** The project chosen in the header, empty when none. */
  project: string;
  projectItems: { value: string; label: string }[];
  onProject: (value: string) => void;
  /** The parts of that project, empty until it has been read. */
  groups: ProjectGroup[];
  onGroup: (id: string) => void;
  onAddToProject: (asset: Asset) => void;
  onRemoveFromProject: (asset: Asset) => void;
  /** Labels used in any project, the last used first, to suggest. */
  labels: string[];
  onLabel: (labels: NewLabel[]) => Promise<void>;
  /** Your tags across the catalog, most used first, to suggest. */
  tags: TagCount[];
  onRetag: (asset: Asset, change: TagChange) => Promise<void>;
  /** Lists the assets with this tag of yours. */
  onUserTag: (tag: string) => void;
  /** Searches for the words of an AI tag. */
  onTag: (tag: string) => void;
  /** Lists everything on a skeleton, given as its stored Skeleton value. */
  onSkeleton: (skeleton: string) => void;
  /** within: the assets Previous and Next step through, when one is opened from a list. */
  onOpen: (asset: Asset, within?: Asset[]) => void;
  onGenerate: (asset: Asset) => void;
  /** Opens the steps a mesh was made in. */
  onSteps: (draft: Draft) => void;
  onDeleteSound: () => void;
};

/** What one can do with an asset, as a row of icons. */
export function AssetActions({
  asset,
  list,
  isPicked,
  onTogglePick,
  project,
  onAddToProject,
  onRemoveFromProject,
}: Pick<
  AssetHandlers,
  "list" | "isPicked" | "onTogglePick" | "project" | "onAddToProject" | "onRemoveFromProject"
> & { asset: Asset }) {
  // Which of the asset's path or text was copied last, so its button says so.
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (value: string) => {
    await navigator.clipboard.writeText(value);
    setCopied(value);
  };
  const copyPath = assetCopyPath(asset);
  const picked = isPicked(asset);
  const pickLabel = picked ? `Remove from "${list}"` : `Add to "${list}"`;
  return (
    <>
      <IconButton label={pickLabel} onClick={() => onTogglePick(asset)}>
        <Star className={picked ? "fill-primary text-primary" : ""} />
      </IconButton>
      {!SHOWCASE && canAddToProject(asset) && (
        <IconButton
          label={`Add to ${project || "a project"}…`}
          onClick={() => onAddToProject(asset)}
        >
          <FolderPlus />
        </IconButton>
      )}
      {!SHOWCASE && asset.inProject && (
        <IconButton label={`Remove from ${project}…`} onClick={() => onRemoveFromProject(asset)}>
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
          copied === asset.text ? "Copied" : "Copy as text for agents, the same text search returns"
        }
        onClick={() => void copy(asset.text)}
      >
        {copied === asset.text ? <Check /> : <Bot />}
      </IconButton>
    </>
  );
}

// Facts the header, the badge and the footer already show.
const placed = new Set(["Kind", "Pack", "Length", "Size", "Fab page", "Fab NoAI"]);

/** Everything the catalog has about an asset, and what you add to it. */
export function AssetAbout({
  asset,
  labelInput,
  onLabeled,
  project,
  groups,
  onGroup,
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
}: AssetHandlers & {
  asset: Asset;
  labelInput: RefObject<HTMLInputElement | null>;
  /** A label was saved, so the keyboard can go on to something else. */
  onLabeled: () => void;
}) {
  const [found, setFound] = useState<
    (Awaited<ReturnType<typeof loadLinks>> & { key: string }) | null
  >(null);
  useEffect(() => {
    const request = new AbortController();
    void loadLinks(asset, request.signal).then(
      (links) => !request.signal.aborted && setFound({ key: assetKey(asset), ...links }),
      (error) => {
        if (!request.signal.aborted) throw error;
      },
    );
    return () => request.abort();
  }, [asset]);
  const links = found?.key === assetKey(asset) ? found : null;
  const limits = SHOWCASE ? null : masterLimits(asset);
  const generated = generatedSound(asset);
  const recipe = generated ?? generatedMotion(asset);
  const made = generatedMesh(asset);
  const fab = asset.facts.find(([label]) => label === "Fab page")?.[1];
  return (
    <>
      <LabelSection
        asset={asset}
        project={project}
        projectItems={projectItems}
        onProject={onProject}
        known={labels}
        onChange={onLabel}
        onSaved={onLabeled}
        inputRef={labelInput}
      />
      {groups.length > 0 && (
        <UsedIn
          key={assetKey(asset) + "groups"}
          asset={asset}
          project={project}
          groups={groups}
          onGroup={onGroup}
        />
      )}
      {made?.master && links && (
        <Skins
          key={assetKey(asset) + "skins"}
          asset={asset}
          skins={links.skins}
          onOpen={onOpen}
          onCreated={onSteps}
        />
      )}
      {made && (
        <MeshHistory
          key={assetKey(asset) + "history"}
          made={made}
          draft={links?.draft}
          onSteps={onSteps}
        />
      )}
      {limits && (
        <MeshDelivery key={assetKey(asset)} asset={asset} onPreview={onOpen} {...limits} />
      )}
      {recipe && (
        <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
          <h3 className="text-xs font-medium text-muted-foreground">Generation prompt</h3>
          <p className="wrap-anywhere whitespace-pre-wrap">{recipe.prompt}</p>
          <p className="text-xs text-muted-foreground tabular-nums">Seed {recipe.seed}</p>
          {!SHOWCASE && generated && (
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
            onChange={(change) => onRetag(asset, change)}
            onPick={onUserTag}
          />
        </section>
      )}
      {!SHOWCASE && (
        <section className="flex flex-col gap-2 rounded-lg border border-dashed p-3">
          <h3 className="flex justify-between gap-2 text-xs font-medium text-muted-foreground">
            AI description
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
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {links?.mesh && (
          <>
            <dt className="text-muted-foreground">Pack mesh</dt>
            <dd className="min-w-0">
              <MeshLink mesh={links.mesh} onOpen={onOpen} />
            </dd>
          </>
        )}
        {links?.skeleton && (
          <>
            <dt className="text-muted-foreground">Same bones</dt>
            <dd>
              <button
                type="button"
                className="text-left underline-offset-4 hover:underline"
                onClick={() => onSkeleton(links.skeleton!)}
              >
                Show everything on its skeleton
              </button>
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
        {!SHOWCASE && links?.canDeleteSound && (
          <CustomSoundDelete key={assetKey(asset)} asset={asset} onDeleted={onDeleteSound} />
        )}
      </div>
      {!SHOWCASE && asset.media.some(({ role }) => role === "audio") && (
        <SimilarSounds key={asset.pack + asset.path} asset={asset} onOpen={onOpen} />
      )}
      {links && (
        <LinkList key={asset.path + "uses"} title="Uses" items={links.uses} onOpen={onOpen} />
      )}
      {links && (
        <LinkList
          key={asset.path + "usedBy"}
          title="Used by"
          items={links.usedBy}
          onOpen={onOpen}
        />
      )}
      <StepList asset={asset} />
      <p className="mt-auto text-xs text-muted-foreground">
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
    </>
  );
}

// Long lists show their first few, until asked.
const SHOWN_LINKS = 4;

function LinkList({
  title,
  items,
  onOpen,
}: {
  title: string;
  items: Linked[];
  /** within: the assets the list has, in order. */
  onOpen: (asset: Asset, within: Asset[]) => void;
}) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const openable = items.filter((item): item is Asset => item.kind !== undefined);
  const visible = all ? items : items.slice(0, SHOWN_LINKS);
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs text-muted-foreground">
        {title} ({items.length})
      </h3>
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
