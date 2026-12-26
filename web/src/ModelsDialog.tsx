import {
  AudioLines,
  Bone,
  Box,
  Download,
  Folder,
  ImageIcon,
  LoaderCircle,
  type LucideIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import {
  type GenerationModel,
  type MeshSnapshot,
  type ModelAction,
  type ModelFiles,
  changeModel,
  loadModelFiles,
  pickFolder,
} from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { gigabytes } from "@/setup";

type Act = (action: ModelAction, id: string) => void;

type ModelsProps = Pick<MeshSnapshot, "models" | "move"> & { refresh: () => Promise<void> };

const working = ({ models, move }: Pick<MeshSnapshot, "models" | "move">) =>
  Boolean(move.progress) ||
  Object.values(models)
    .flat()
    .some(({ progress }) => Boolean(progress));

export function ModelsDialog(props: ModelsProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        {working(props) && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
        Models
      </DialogTrigger>
      <AnchoredDialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Models</DialogTitle>
          <DialogDescription>The ones that are on can be chosen for an asset.</DialogDescription>
        </DialogHeader>
        <ModelsPanel {...props} />
      </AnchoredDialogContent>
    </Dialog>
  );
}

/** Which models the forms offer, downloading more of them, and the folder they are kept in. */
export function ModelsPanel({ models, move, refresh }: ModelsProps) {
  const [error, setError] = useState("");
  const [files, setFiles] = useState<ModelFiles | null>(null);
  const act: Act = (action, id) => {
    setError("");
    void changeModel(action, id)
      .catch((problem: Error) => setError(problem.message))
      .then(refresh);
  };
  const busy = working({ models, move });
  useEffect(() => {
    loadModelFiles().then(setFiles, (problem: Error) => setError(problem.message));
  }, [busy]);
  const rows = (group: GenerationModel[]) =>
    group.map((model) => (
      <ModelRow
        key={model.id}
        model={model}
        bytes={files?.models[model.id]?.bytes}
        last={model.on && group.filter(({ on }) => on).length === 1}
        waiting={Boolean(move.progress)}
        act={act}
      />
    ));
  return (
    <>
      {error && (
        <p role="alert" className="wrap-anywhere text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-6 pt-2">
        <Group icon={ImageIcon} title="Images" note="Draw what the asset looks like">
          <ul className="flex flex-col gap-1.5">{rows(models.image)}</ul>
        </Group>
        <Group icon={Box} title="Meshes" note="Build the image in 3D">
          <ul className="flex flex-col gap-1.5">{rows(models.mesh)}</ul>
        </Group>
        <Group icon={Bone} title="Motion" note="Animate people">
          <ul className="flex flex-col gap-1.5">{rows(models.motion)}</ul>
        </Group>
        {models.sound && (
          <Group icon={AudioLines} title="Sound" note="Make sound effects">
            <ul className="flex flex-col gap-1.5">{rows(models.sound)}</ul>
          </Group>
        )}
        <Group icon={Folder} title="Downloads" note="Where the model files are kept">
          {files ? (
            <ModelFolder
              key={files.folder}
              files={files}
              elsewhere={Object.values(models)
                .flat()
                .filter(({ id }) => files.models[id]?.elsewhere)
                .map(({ label }) => label)}
              move={move}
              waiting={busy}
              act={act}
            />
          ) : (
            <div className={tile}>
              {error ? "The folder can't be read." : <Working>Looking through the folder</Working>}
            </div>
          )}
        </Group>
      </div>
    </>
  );
}

function Group({
  icon: Icon,
  title,
  note,
  children,
}: {
  icon: LucideIcon;
  title: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2">
        <Icon className="size-4" aria-hidden />
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-sm text-muted-foreground">{note}</p>
      </div>
      {children}
    </section>
  );
}

const tile = "flex gap-4 rounded-lg bg-muted/50 px-3.5 py-3 text-sm";

function Working({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 tabular-nums">
      <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />
      {children}
    </p>
  );
}

function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="line-clamp-6 wrap-anywhere text-destructive">
      {children}
    </p>
  );
}

function ModelRow({
  model,
  bytes,
  last,
  waiting,
  act,
}: {
  model: GenerationModel;
  bytes?: number;
  /** The only one left on, which has to stay. */
  last: boolean;
  /** All of them are being moved. */
  waiting: boolean;
  act: Act;
}) {
  const [confirmingUninstall, setConfirmingUninstall] = useState(false);
  const removable = model.installed && model.id !== "openai";
  return (
    <li className={tile}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h4 className={model.on ? "font-medium" : "font-medium text-muted-foreground"}>
            {model.label}
          </h4>
          <p className="flex gap-2 text-xs text-muted-foreground tabular-nums">
            {model.installed && bytes !== undefined && <span>{gigabytes(bytes)}</span>}
            {model.url && (
              <a
                href={model.url}
                target="_blank"
                rel="noreferrer"
                className="underline-offset-4 hover:text-foreground hover:underline"
              >
                {model.license}
              </a>
            )}
          </p>
        </div>
        <p className="text-muted-foreground">{model.note}</p>
        {!model.installed && model.gated && (
          <p className="text-muted-foreground">
            <a
              href={model.gated}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4 hover:text-foreground"
            >
              {model.gatedName ? `Accept the ${model.gatedName} license` : "Accept the license"}
            </a>{" "}
            first{model.gatedName ? ` (used by ${model.label})` : ""}, and sign in to Hugging Face
            under Settings, Generation.
          </p>
        )}
        {model.progress && <Working>{model.progress}</Working>}
        {model.error && <Problem>{model.error}</Problem>}
        {confirmingUninstall && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-xs text-muted-foreground">
              Remove {model.label}
              {bytes !== undefined ? ` (${gigabytes(bytes)})` : ""}? You can download it again
              later.
            </span>
            <Button
              variant="destructive"
              size="sm"
              disabled={waiting}
              onClick={() => {
                setConfirmingUninstall(false);
                act("uninstall", model.id);
              }}
            >
              Uninstall
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmingUninstall(false)}>
              Cancel
            </Button>
          </div>
        )}
      </div>
      {model.installed ? (
        <div className="flex items-center gap-2">
          {removable && !confirmingUninstall && (
            <Button
              variant="ghost"
              size="sm"
              disabled={waiting}
              aria-label={`Uninstall ${model.label}`}
              onClick={() => setConfirmingUninstall(true)}
            >
              Uninstall
            </Button>
          )}
          <Switch
            aria-label={model.label}
            checked={model.on}
            disabled={last}
            onCheckedChange={(on) => act(on ? "on" : "off", model.id)}
          />
        </div>
      ) : model.progress ? (
        <Button variant="outline" size="sm" onClick={() => act("cancel", model.id)}>
          Cancel
        </Button>
      ) : model.gigabytes ? (
        <Button
          variant="outline"
          size="sm"
          disabled={waiting}
          onClick={() => act("install", model.id)}
        >
          <Download aria-hidden />
          {model.gigabytes} GB
        </Button>
      ) : (
        <span className="text-muted-foreground">Not set up</span>
      )}
    </li>
  );
}

const list = new Intl.ListFormat("en");

function ModelFolder({
  files,
  elsewhere,
  move,
  waiting,
  act,
}: {
  files: ModelFiles;
  /** Names of the models that are still in another folder. */
  elsewhere: string[];
  move: MeshSnapshot["move"];
  waiting: boolean;
  act: Act;
}) {
  const [folder, setFolder] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [pickerFailed, setPickerFailed] = useState(false);
  async function chooseFolder() {
    setPicking(true);
    setPickerFailed(false);
    try {
      const selected = await pickFolder();
      if (selected.folder) setFolder(selected.folder);
    } catch {
      setPickerFailed(true);
      setFolder(folder ?? files.folder);
    } finally {
      setPicking(false);
    }
  }
  const used = Object.values(files.models).reduce((sum, { bytes }) => sum + bytes, 0);
  return (
    <div className={`${tile} flex-col`}>
      <div className="flex gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="wrap-anywhere font-medium">{files.folder}</p>
          <p className="text-muted-foreground tabular-nums">
            {gigabytes(used)} of models, {gigabytes(files.free)} free here
          </p>
        </div>
        {move.progress ? (
          <Button variant="outline" size="sm" onClick={() => act("cancel", "move")}>
            Cancel
          </Button>
        ) : (
          <Button variant="outline" size="sm" disabled={waiting || picking} onClick={chooseFolder}>
            {picking ? "Choosing folder…" : folder === null ? "Change folder" : "Browse…"}
          </Button>
        )}
      </div>
      {move.progress && <Working>{move.progress}</Working>}
      {move.error && <Problem>{move.error}</Problem>}
      {folder === null && elsewhere.length > 0 && !move.progress && (
        <div className="flex items-center gap-4">
          <p className="min-w-0 flex-1 text-muted-foreground">
            {list.format(elsewhere)} {elsewhere.length === 1 ? "is" : "are"} still in another
            folder.
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={waiting || picking}
            onClick={() => act("move", files.folder)}
          >
            Move here
          </Button>
        </div>
      )}
      {folder !== null && !move.progress && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            act("move", folder);
            setFolder(null);
          }}
        >
          {pickerFailed && (
            <Problem>Could not open the folder picker. Enter a path instead.</Problem>
          )}
          <label className="flex flex-col gap-1.5">
            <span className="font-medium">New folder</span>
            <Input
              autoFocus
              required
              spellCheck={false}
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
            />
          </label>
          <p className="text-muted-foreground">
            Every downloaded model moves there, and new ones follow.
            {/^([a-z]:|\/mnt\/[a-z]\/)/i.test(folder) &&
              " Models load several times slower from a Windows drive."}
          </p>
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={waiting || picking || !folder.trim() || folder.trim() === files.folder}
            >
              Move models
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={picking}
              onClick={() => setFolder(null)}
            >
              Keep it here
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
