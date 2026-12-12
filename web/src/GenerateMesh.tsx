import { useEffect, useState } from "react";
import {
  type CustomPack,
  type MeshJob,
  type MeshKind,
  createCustomPack,
  loadCustomPacks,
  loadMeshJobs,
  meshImageUrl,
  startMesh,
  stopMesh,
  uploadedReference,
} from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { FilterSelect } from "@/FilterSelect";

const NEW_PACK = "new";
const guide = "https://github.com/Soleone/asset-browser/blob/main/mesh/README.md";

/** Text to reference images to a mesh in a custom pack: draw, pick one, build it. */
export function GenerateMeshDialog({
  onClose,
  onBrowse,
}: {
  onClose: () => void;
  onBrowse: (pack: string, kind: string) => void;
}) {
  const [packs, setPacks] = useState<CustomPack[] | null>(null);
  const [pack, setPack] = useState(localStorage.getItem("generatedPack") ?? "");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<MeshKind>("prop");
  const [prompt, setPrompt] = useState("");
  const [retain, setRetain] = useState(localStorage.getItem("retainMeshMaster") !== "false");
  const [height, setHeight] = useState("1");
  const [jobs, setJobs] = useState<MeshJob[]>([]);
  const [setup, setSetup] = useState<string | null>(null);
  const [drawId, setDrawId] = useState<string>();
  const [buildId, setBuildId] = useState<string>();
  const [picked, setPicked] = useState<number>();
  const [upload, setUpload] = useState<string>();
  const [origin, setOrigin] = useState<"supplied" | "openai" | "local">("supplied");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const draw = jobs.find(({ id }) => id === drawId);
  const build = jobs.find(({ id }) => id === buildId);
  const running = [draw, build].find((job) => job && !job.endedAt);
  const images = upload
    ? [upload]
    : (draw?.results.flatMap((result) => ("image" in result ? [result.image] : [])) ?? []);
  const buildKind = draw?.kind ?? kind;
  const saved = build?.results.find((result) => "path" in result);

  useEffect(() => {
    const controller = new AbortController();
    loadCustomPacks(controller.signal).then(
      (set) => setPacks(set.packs),
      (problem: Error) => controller.signal.aborted || setError(problem.message),
    );
    // Reopened while a job runs: follow it again.
    loadMeshJobs(controller.signal).then(
      (state) => {
        setJobs(state.jobs);
        setSetup(state.setup);
        const busy = state.jobs.find((job) => !job.action && !job.endedAt);
        if (busy?.pack) setBuildId(busy.id);
        else if (busy) setDrawId(busy.id);
      },
      (problem: Error) => controller.signal.aborted || setError(problem.message),
    );
    return () => controller.abort();
  }, []);

  // Mesh jobs report no events; a job takes minutes, so polling every two seconds is plenty.
  const active = Boolean(running);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      loadMeshJobs().then(
        (state) => setJobs(state.jobs),
        () => {},
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [active]);

  const target =
    pack === NEW_PACK || packs?.some((entry) => entry.pack === pack)
      ? pack
      : (packs?.[0]?.pack ?? NEW_PACK);
  const locked = submitting || !!running || !packs || !!setup;

  const start = async (input: Parameters<typeof startMesh>[0], adopt: (id: string) => void) => {
    setError("");
    setSubmitting(true);
    try {
      const { job } = await startMesh(input);
      setJobs((previous) => [job, ...previous]);
      adopt(job.id);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const drawImages = () =>
    start({ kind, prompt, takes: 4 }, (id) => {
      setUpload(undefined);
      setDrawId(id);
      setBuildId(undefined);
      setPicked(undefined);
    });

  const chooseFile = (file?: File) => {
    setUpload(undefined);
    setPicked(undefined);
    setBuildId(undefined);
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) return setError("Choose a PNG up to 16 MiB.");
    setSubmitting(true);
    setError("");
    const reader = new FileReader();
    reader.onloadend = () => {
      setSubmitting(false);
      try {
        setUpload(uploadedReference(typeof reader.result === "string" ? reader.result : ""));
      } catch (problem) {
        return setError((problem as Error).message);
      }
      setDrawId(undefined);
      setOrigin("supplied");
      setPicked(0);
    };
    reader.readAsDataURL(file);
  };

  const buildMesh = async () => {
    if (picked === undefined) return;
    let id = target;
    if (target === NEW_PACK) {
      try {
        const { pack: created } = await createCustomPack(name.trim());
        id = created.pack;
        setPacks((previous) => [...(previous ?? []), created]);
        setName("");
      } catch (problem) {
        return setError((problem as Error).message);
      }
    }
    setPack(id);
    localStorage.setItem("generatedPack", id);
    await start(
      {
        kind: buildKind,
        retain,
        prompt: draw?.prompt ?? prompt,
        pack: id,
        ...(upload ? { imageData: upload, imageOrigin: origin } : { image: images[picked] }),
        ...(buildKind === "prop" && { height: Number(height) }),
      },
      setBuildId,
    );
  };

  return (
    <Dialog open onOpenChange={(open) => open || onClose()}>
      <AnchoredDialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Generate a prop or character</DialogTitle>
          <DialogDescription>
            Choose a PNG or draw references locally, then build a mesh. Drawing takes about a
            minute, a prop about 6 minutes and a character about 13. Jobs keep running when you
            close this.
          </DialogDescription>
        </DialogHeader>
        {setup && (
          <p className="text-sm">
            {setup}{" "}
            <a
              href={guide}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              Setup guide
            </a>
          </p>
        )}
        {!setup && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!locked) void drawImages();
            }}
          >
            <fieldset disabled={locked} className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>Kind</span>
                <FilterSelect
                  label="Kind"
                  value={kind}
                  onChange={(value) => setKind(value as MeshKind)}
                  items={[
                    { value: "prop", label: "Prop" },
                    { value: "character", label: "Character (mannequin rig)" },
                  ]}
                />
              </div>
              <label className="flex flex-col gap-1.5 text-sm">
                Description
                <Textarea
                  required
                  maxLength={2000}
                  value={prompt}
                  placeholder={
                    kind === "prop"
                      ? "An old wooden treasure chest bound with rusted iron bands"
                      : "A wiry green-skinned goblin warrior with leather scraps"
                  }
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm">
                Use a reference PNG (up to 16 MiB)
                <Input
                  key={drawId}
                  type="file"
                  accept="image/png"
                  onChange={(event) => chooseFile(event.target.files?.[0])}
                />
              </label>
            </fieldset>
            <DialogFooter>
              <p role="status" className="mr-auto self-center text-sm text-muted-foreground">
                {submitting ? "Starting…" : !packs ? "Loading…" : running?.progress}
              </p>
              {running ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={running.state === "stopping"}
                  onClick={() =>
                    void stopMesh(running.id).catch((problem: Error) => setError(problem.message))
                  }
                >
                  Stop
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant={images.length ? "outline" : "default"}
                  disabled={locked || !prompt.trim()}
                >
                  {upload ? "Draw instead" : images.length ? "Draw again" : "Draw references"}
                </Button>
              )}
            </DialogFooter>
          </form>
        )}
        {(error || draw?.error || build?.error) && (
          <p role="alert" className="wrap-anywhere text-sm text-destructive">
            {error || build?.error || draw?.error}
          </p>
        )}
        {images.length > 0 && (
          <section className="flex flex-col gap-3 border-t pt-3" aria-label="Reference images">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {images.map((_, index) => (
                <button
                  key={index}
                  type="button"
                  disabled={locked}
                  aria-pressed={picked === index}
                  aria-label={`Reference ${index + 1}`}
                  onClick={() => setPicked(index)}
                  className="overflow-hidden rounded-lg border bg-muted outline-offset-2 aria-pressed:outline-2 aria-pressed:outline-primary disabled:opacity-60"
                >
                  <img
                    src={upload ? `data:image/png;base64,${upload}` : meshImageUrl(draw!.id, index)}
                    alt=""
                    className="aspect-square w-full object-contain"
                  />
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                disabled={locked}
                checked={retain}
                onCheckedChange={(value) => {
                  setRetain(value);
                  localStorage.setItem("retainMeshMaster", String(value));
                }}
              />
              Keep the winning mesh for later exports (uses extra disk space)
            </label>
            <fieldset disabled={locked} className="flex flex-wrap items-end gap-3 text-sm">
              {upload && (
                <div className="flex flex-col gap-1.5">
                  Image source
                  <FilterSelect
                    label="Image source"
                    value={origin}
                    onChange={(value) => setOrigin(value as typeof origin)}
                    items={[
                      { value: "supplied", label: "Other or unknown" },
                      { value: "openai", label: "OpenAI" },
                      { value: "local", label: "Local FLUX.2 klein 4B" },
                    ]}
                  />
                </div>
              )}
              <div className="flex flex-col gap-1.5">
                Custom pack
                <FilterSelect
                  label="Custom pack"
                  value={target}
                  onChange={setPack}
                  items={[
                    ...(packs ?? []).map(({ pack, title }) => ({ value: pack, label: title })),
                    { value: NEW_PACK, label: "New pack…" },
                  ]}
                />
              </div>
              {target === NEW_PACK && (
                <label className="flex flex-col gap-1.5">
                  New pack name
                  <Input
                    required
                    maxLength={64}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
              )}
              {buildKind === "prop" && (
                <label className="flex w-28 flex-col gap-1.5">
                  Height (m)
                  <Input
                    type="number"
                    min={0.01}
                    max={100}
                    step="any"
                    value={height}
                    onChange={(event) => setHeight(event.target.value)}
                  />
                </label>
              )}
              <Button
                className="ml-auto"
                disabled={
                  locked ||
                  picked === undefined ||
                  (target === NEW_PACK && !name.trim()) ||
                  (upload && !prompt.trim()) ||
                  (buildKind === "prop" && !(Number(height) > 0))
                }
                onClick={() => void buildMesh()}
              >
                Build mesh
              </Button>
            </fieldset>
          </section>
        )}
        {saved && "path" in saved && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm">
            <div className="wrap-anywhere">
              <p>Saved {saved.path}</p>
              {saved.warnings?.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </div>
            <Button variant="outline" size="sm" onClick={() => onBrowse(saved.pack, saved.kind)}>
              Show in Browse
            </Button>
          </div>
        )}
      </AnchoredDialogContent>
    </Dialog>
  );
}
