import { useEffect, useState } from "react";
import {
  type FetchPlan,
  type FetchTarget,
  type Nanite,
  type Projects,
  changeProjects,
  planFetch,
  startFetch,
} from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { FilterSelect } from "@/FilterSelect";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

const size = (bytes: number) =>
  bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;

export function ProjectsDialog({
  open,
  onOpenChange,
  projects,
  onChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: Projects;
  onChange: (projects: Projects) => void;
}) {
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const change = async (what: { add: string } | { remove: string }) => {
    try {
      onChange(await changeProjects(what));
      setPath("");
      setError("");
    } catch (failed) {
      setError((failed as Error).message);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AnchoredDialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Projects</DialogTitle>
          <DialogDescription>
            Assets are only ever added to projects listed here. Agents can use the same names with
            asset-browser fetch --project.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-2">
          {projects.projects.map((project) => (
            <li key={project.name} className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">
                  {project.name}
                  <span className="font-normal text-muted-foreground">
                    {" "}
                    · {project.engine === null ? "file not found" : `Unreal ${project.engine}`}
                  </span>
                </span>
                <span className="text-xs break-all text-muted-foreground">{project.file}</span>
              </div>
              <Button variant="ghost" onClick={() => void change({ remove: project.name })}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (path.trim()) void change({ add: path.trim() });
          }}
        >
          <Input
            placeholder="Path to a .uproject or its folder, e.g. D:\Games\MyGame"
            value={path}
            onChange={(event) => setPath(event.target.value)}
          />
          <Button type="submit">Add</Button>
        </form>
        {error && <p className="text-destructive">{error}</p>}
      </AnchoredDialogContent>
    </Dialog>
  );
}

/** Shows what adding to a project would download and copy, and starts it on confirm. */
export function AddDialog({
  target,
  label,
  canApply,
  onClose,
  onStarted,
}: {
  target: FetchTarget | null;
  label: string;
  canApply: boolean;
  onClose: () => void;
  onStarted: () => void;
}) {
  const [plan, setPlan] = useState<{
    target: FetchTarget;
    plan?: FetchPlan;
    error?: string;
    nanite?: Nanite;
    closed?: boolean;
  }>();
  useEffect(() => {
    if (!target) return;
    let current = true;
    planFetch(target).then(
      (found) => current && setPlan({ target, plan: found }),
      (failed: Error) => current && setPlan({ target, error: failed.message }),
    );
    return () => {
      current = false;
    };
  }, [target]);
  const shown = plan?.target === target ? plan : undefined;
  const review = shown?.plan?.review;
  const blocked = !shown?.plan || (review ? !shown.closed : shown.plan.blockers.length > 0);
  const action = review?.recover
    ? "Recover update"
    : review
      ? "Update in Unreal"
      : "Add to project";
  const start = async () => {
    if (!target) return;
    try {
      await startFetch({ ...target, nanite: shown?.nanite, update: review?.token });
      onStarted();
    } catch (failed) {
      setPlan({ target, error: (failed as Error).message });
    }
  };
  return (
    <Dialog open={target !== null} onOpenChange={(open) => open || onClose()}>
      <AnchoredDialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="break-all">
            {review
              ? `${action}: ${label} in ${target?.project}`
              : `Add ${label} to ${target?.project}`}
          </DialogTitle>
          <DialogDescription>
            {review ? (
              <>
                Close the project and keep it closed until the job finishes.{" "}
                {review.recover
                  ? "Recover the interrupted update before choosing another export."
                  : `Replace the mesh and its four textures in place. Keep the original material, scene references and Nanite setting (${review.nanite ? "on" : "off"}).`}
              </>
            ) : shown?.plan?.generated && !shown.plan.packs.length ? (
              "The project’s own Unreal Editor imports this, so keep it open until the job finishes. Nothing is overwritten."
            ) : (
              "Fab downloads whole packs unless the needed files were kept from a previous fetch. Only the files these assets need are copied into Content. Nothing is overwritten. You can leave Unreal open. Fetches run one at a time."
            )}
            {!review &&
              shown?.plan?.generated &&
              shown.plan.packs.length > 0 &&
              " Keep the project open in Unreal: its editor imports the generated ones."}
          </DialogDescription>
        </DialogHeader>
        {!shown && <p className="text-muted-foreground">Working out what is needed…</p>}
        {shown?.error && <p className="text-destructive">{shown.error}</p>}
        {shown?.plan && (
          <div className="flex flex-col gap-3">
            {shown.plan.present ? (
              <p>Already in the project, and left as they are: {shown.plan.present}</p>
            ) : null}
            {shown.plan.generated?.map((item) => (
              <p key={item.path} className="wrap-anywhere">
                {item.path} · {item.kind}
                {review &&
                  !review.recover &&
                  item.triangles &&
                  ` · ${item.triangles.toLocaleString()} triangles (${item.route})`}
                {review && <span className="block text-muted-foreground">{item.to}</span>}
              </p>
            ))}
            {!review && shown.plan.generated?.some((item) => item.kind === "static-mesh") && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                Nanite for generated props
                <FilterSelect
                  label="Nanite for generated props"
                  value={shown.nanite ?? "inherit"}
                  onChange={(value) => setPlan({ ...shown, nanite: value as Nanite })}
                  items={[
                    { value: "inherit", label: "Use Unreal default" },
                    { value: "on", label: "On" },
                    { value: "off", label: "Off" },
                  ]}
                />
              </div>
            )}
            {shown.plan.packs.map((pack) => (
              <div key={pack.pack}>
                <p className="font-medium">{pack.title ?? pack.pack}</p>
                <p className="text-muted-foreground">
                  {pack.picked.length} picked · {pack.packages.length} required packages (
                  {size(pack.bytes)}), made for Unreal{" "}
                  {pack.engineVersion?.replace("UE_", "") ?? "unknown"}; the project uses{" "}
                  {shown.plan?.engine}
                </p>
                <p className="text-muted-foreground">
                  {pack.downloadBytes === null
                    ? `Fab download size unknown${pack.indexedPackBytes === null ? "" : ` · ${size(pack.indexedPackBytes)} of indexed pack files`}`
                    : `Estimated Fab download: ${size(pack.downloadBytes)}`}
                </p>
              </div>
            ))}
            {!review && shown.plan.blockers.length > 0 && (
              <ul className="list-disc pl-5 text-destructive">
                {shown.plan.blockers.map((blocker) => (
                  <li key={blocker}>{blocker}</li>
                ))}
              </ul>
            )}
            {review && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={shown.closed ?? false}
                  onCheckedChange={(closed) => setPlan({ ...shown, closed })}
                />
                I’ve closed this project in Unreal.
              </label>
            )}
            {!review && shown.plan.conflicts.length > 0 && (
              <ul className="text-xs break-all text-muted-foreground">
                {shown.plan.conflicts.map((conflict) => (
                  <li key={conflict.package}>
                    {conflict.package}{" "}
                    {conflict.file ? "is already in the project" : "comes from two packs"}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {!canApply && (
          <p className="text-muted-foreground">
            To add from here, start serve with --stage-worker, --scratch and --cache.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={blocked || !canApply} onClick={() => void start()}>
            {action}
          </Button>
        </DialogFooter>
      </AnchoredDialogContent>
    </Dialog>
  );
}
