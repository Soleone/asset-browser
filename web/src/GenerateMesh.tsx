import { X } from "lucide-react";
import { useState } from "react";
import {
  type Asset,
  type MeshInput,
  type MeshJob,
  type MeshKind,
  type MeshQuality,
  setMeshModel,
  startMesh,
  uploadedReference,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { elapsed } from "@/FetchActivity";
import { FilterSelect } from "@/FilterSelect";
import { type useMeshJobs, activeMesh, usualTime } from "@/mesh-jobs";
import { MeshJobs, type Reference } from "@/MeshJobs";
import { ModelControl } from "@/ModelControl";
import { PackField, usePackTarget } from "@/PackTarget";
import { IconButton } from "@/Tip";

const guide = "https://github.com/Soleone/asset-browser/blob/main/mesh/README.md";
const qualityNotes: Record<MeshQuality, string> = {
  draft: "One quick take. Colors and fine detail come out rougher.",
  standard: "Up to three full-detail takes. The best one is saved.",
};

type Painter = "openai" | "local";
const painters: Record<Painter, { label: string; takes: number; note: string }> = {
  openai: {
    label: "OpenAI",
    takes: 2,
    note: "Sends the description to OpenAI and uses your ChatGPT plan through Codex.",
  },
  local: { label: "FLUX.2 klein", takes: 4, note: "Draws on this machine, with simpler results." },
};

/** Text or a picture to a mesh in a custom pack. Every submit queues a job, so several can wait in line. */
export function GenerateMesh({
  kind,
  onKind,
  meshes,
  onOpen,
}: {
  kind: MeshKind;
  onKind: (kind: MeshKind) => void;
  meshes: ReturnType<typeof useMeshJobs>;
  onOpen: (asset: Asset) => void;
}) {
  const { state, refresh } = meshes;
  const choice = usePackTarget();
  const [prompt, setPrompt] = useState("");
  const [reference, setReference] = useState<Reference | null>(null);
  const [origin, setOrigin] = useState<"supplied" | "openai" | "local">("supplied");
  const [painter, setPainter] = useState<Painter>(
    localStorage.getItem("referencePainter") === "local" ? "local" : "openai",
  );
  const [height, setHeight] = useState("1");
  const [quality, setQuality] = useState<MeshQuality>("standard");
  const [takes, setTakes] = useState("");
  const [triangles, setTriangles] = useState("");
  const [retain, setRetain] = useState(localStorage.getItem("retainMeshMaster") !== "false");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const jobs = (state?.jobs ?? []).filter((job) => !job.action);
  const busy = jobs.some(activeMesh);
  const limits = state?.triangleLimits[kind];
  const usual = usualTime(jobs, { kind, quality });
  const locked = submitting || !choice.packs || !state;

  const attempt = async (work: () => Promise<unknown>) => {
    setError("");
    setSubmitting(true);
    try {
      await work();
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setSubmitting(false);
      void refresh();
    }
  };
  const build = () =>
    attempt(async () => {
      const input: MeshInput = {
        kind,
        prompt,
        quality,
        retain,
        pack: await choice.resolve(),
        ...(kind === "prop" && { height: Number(height) }),
        ...(takes && { takes: Number(takes) }),
        ...(triangles && { triangles: Number(triangles) }),
        ...(!reference && { imageOrigin: painter }),
        ...(reference && "image" in reference && { image: reference.image }),
        ...(reference &&
          "imageData" in reference && { imageData: reference.imageData, imageOrigin: origin }),
      };
      await startMesh(input);
    });
  const chooseFile = (file?: File) => {
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) return setError("Choose a PNG up to 16 MiB.");
    setError("");
    const reader = new FileReader();
    reader.onloadend = () => {
      const src = typeof reader.result === "string" ? reader.result : "";
      try {
        setReference({ src, imageData: uploadedReference(src), label: file.name });
        setOrigin("supplied");
      } catch (problem) {
        setError((problem as Error).message);
      }
    };
    reader.readAsDataURL(file);
  };
  const reuse = (job: MeshJob) => {
    onKind(job.kind);
    setPrompt(job.prompt);
    setReference(null);
    setQuality(job.quality ?? "standard");
    setTriangles(job.triangles ? String(job.triangles) : "");
    setTakes(job.pack && job.takes ? String(job.takes) : "");
    if (job.height) setHeight(String(job.height));
    if (job.pack) choice.setPack(job.pack);
  };
  const problem = error || choice.error || meshes.error;

  if (state?.setup) {
    return (
      <p className="max-w-prose text-sm">
        {state.setup}{" "}
        <a href={guide} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          Setup guide
        </a>
      </p>
    );
  }
  return (
    <div className="grid items-start gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!locked) void build();
        }}
      >
        <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4">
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
          <div className="flex flex-col gap-1.5 text-sm">
            <span>Reference image</span>
            {reference ? (
              <div className="flex items-center gap-3">
                <img
                  src={reference.src}
                  alt=""
                  className="size-24 rounded-lg border bg-muted object-contain"
                />
                <div className="flex min-w-0 flex-col items-start gap-2">
                  <span className="wrap-anywhere text-muted-foreground">{reference.label}</span>
                  {"imageData" in reference && (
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
                  )}
                </div>
                <IconButton label="Remove reference" onClick={() => setReference(null)}>
                  <X />
                </IconButton>
              </div>
            ) : (
              <>
                <Input
                  type="file"
                  accept="image/png"
                  aria-label="Use a PNG"
                  onChange={(event) => chooseFile(event.target.files?.[0])}
                />
                <span className="mt-1.5">Or draw with</span>
                <div className="flex flex-wrap items-center gap-2">
                  <FilterSelect
                    label="Draw with"
                    value={painter}
                    onChange={(value) => {
                      setPainter(value as Painter);
                      localStorage.setItem("referencePainter", value);
                    }}
                    items={Object.entries(painters).map(([value, { label }]) => ({ value, label }))}
                  />
                  <Button
                    variant="outline"
                    disabled={locked || !prompt.trim()}
                    onClick={() =>
                      void attempt(() =>
                        startMesh({
                          kind,
                          prompt,
                          takes: painters[painter].takes,
                          imageOrigin: painter,
                        }),
                      )
                    }
                  >
                    Draw {painters[painter].takes} to choose from
                  </Button>
                </div>
                <p className="text-muted-foreground">
                  {painters[painter].note} Without a picked image, the build draws one itself.
                </p>
              </>
            )}
          </div>
          <div className="flex flex-col gap-1.5 text-sm">
            <span>Quality</span>
            <FilterSelect
              label="Quality"
              value={quality}
              onChange={(value) => setQuality(value as MeshQuality)}
              items={[
                { value: "standard", label: "Standard" },
                { value: "draft", label: "Draft" },
              ]}
            />
            <p className="text-muted-foreground">
              {qualityNotes[quality]}
              {usual && ` Usually about ${elapsed(0, usual)}.`}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-3">
            {kind === "prop" && (
              <label className="flex flex-col gap-1.5 text-sm">
                Height (m)
                <Input
                  type="number"
                  required
                  min={0.01}
                  max={100}
                  step="any"
                  value={height}
                  onChange={(event) => setHeight(event.target.value)}
                />
              </label>
            )}
            <label className="flex flex-col gap-1.5 text-sm">
              Triangles
              <Input
                type="number"
                min={limits?.[0]}
                max={limits?.[1]}
                placeholder={limits?.[0].toLocaleString()}
                value={triangles}
                onChange={(event) => setTriangles(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm">
              Most takes
              <Input
                type="number"
                min={1}
                max={6}
                placeholder={quality === "draft" ? "1" : "3"}
                value={takes}
                onChange={(event) => setTakes(event.target.value)}
              />
            </label>
          </div>
          <PackField choice={choice} />
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={retain}
              onCheckedChange={(value) => {
                setRetain(value);
                localStorage.setItem("retainMeshMaster", String(value));
              }}
            />
            Keep the detailed mesh, to export other triangle counts later (about 25 MB)
          </label>
        </fieldset>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={locked || !prompt.trim()}>
            {busy ? "Add to queue" : kind === "prop" ? "Build prop" : "Build character"}
          </Button>
          {submitting && (
            <p role="status" className="text-sm text-muted-foreground">
              Starting…
            </p>
          )}
        </div>
        {problem && (
          <p role="alert" className="mt-3 wrap-anywhere text-sm text-destructive">
            {problem}
          </p>
        )}
      </form>
      <section aria-label="Mesh jobs" className="flex min-w-0 flex-col gap-3">
        <ModelControl
          name="TRELLIS.2"
          state={state?.model ?? "off"}
          note={
            state?.model === "ready" && !busy
              ? `Unloads after ${state.idleMinutes} idle minutes`
              : undefined
          }
          disabled={!state || busy || submitting}
          onChange={(load) => void attempt(() => setMeshModel(load))}
        />
        <MeshJobs
          jobs={jobs}
          onReference={(job, picked) => {
            onKind(job.kind);
            setPrompt(job.prompt);
            setReference(picked);
          }}
          onReuse={reuse}
          onOpen={onOpen}
          onError={setError}
        />
      </section>
    </div>
  );
}
