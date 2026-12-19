import { useEffect, useState } from "react";
import { mannyModel } from "@/motion";
import { createRoot } from "react-dom/client";
import { ArrowLeft, LoaderCircle } from "lucide-react";
import { Thumb } from "@/Thumb";
import type { Asset } from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ThemeProvider } from "@/components/soleone/theme";
import { themeOptions } from "virtual:theme-options";
import { Preview, type Clip } from "./MotionReview";
import "./index.css";

declare const __TARGET__: string;
type Character = Asset & { id: number; supported: boolean };
type Job = { id: string; prompt: string; duration: number; seed: number; clips: Clip[] };
type State = {
  characters: Character[];
  jobs: Job[];
  active?: { stage: string; id: string; done: boolean; prompt: string };
};
async function api(path: string, body?: object) {
  const result = await fetch(
    `/motion/${path}`,
    body
      ? {
          method: "POST",
          headers: {
            "X-Target": __TARGET__,
            "X-Rights": "local-evaluation",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }
      : {},
  );
  const data = await result.json();
  if (!result.ok) throw Error(data.error);
  return data;
}
function Workspace() {
  const [state, setState] = useState<State>();
  const [selected, select] = useState(
    new URLSearchParams(location.search).get("target") === mannyModel,
  );
  const [open, show] = useState("");
  const [rights, confirm] = useState(false);
  const [pending, busy] = useState(false);
  const [error, report] = useState("");
  const [watch, setWatch] = useState("");
  const [prompt, describe] = useState("");
  const [seed, reseed] = useState(83);
  const [duration, time] = useState(4);
  const [takes, count] = useState(2);
  const active = state?.active;
  const running = active && !active.done;
  useEffect(() => {
    let disposed = false;
    let timer: number;
    async function refresh() {
      try {
        const data: State = await api("state");
        if (disposed) return;
        setState(data);
        if (data.active && !data.active.done) timer = window.setTimeout(refresh, 1500);
        else if (watch && data.jobs.some((j) => j.id === watch)) show(watch);
      } catch {
        if (!disposed) report("Could not reach the local Motion server. Reload to retry.");
      }
    }
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [watch]);
  async function change(path: string, body = {}) {
    busy(true);
    report("");
    try {
      const result = await api(path, body);
      setState(await api("state"));
      if (path === "start") setWatch(result.id);
    } catch (e) {
      report((e as Error).message);
    } finally {
      busy(false);
    }
  }
  const job = state?.jobs.find((j) => j.id === open);
  const clips = job?.clips.filter((c) => c.state !== "discarded") ?? [];
  const target = state?.characters.find((c) => c.supported);
  const reviewing = job && clips.length > 0;
  return (
    <div className="mx-auto max-w-6xl p-4 md:px-8">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex items-center gap-3">
          {(selected || reviewing) && (
            <Button
              variant="ghost"
              onClick={() => {
                if (reviewing) {
                  show("");
                  select(true);
                } else select(false);
              }}
            >
              <ArrowLeft />
              {reviewing ? "All takes" : "Browse"}
            </Button>
          )}
          <h1 className="text-xl font-semibold">
            {reviewing ? "Review motion" : selected ? "Animate Manny" : "Browse characters"}
          </h1>
        </div>
        <p className="text-sm text-muted-foreground">
          {reviewing
            ? `Manny · 30 fps · ${job.duration} s · Seed ${job.seed} · ${job.clips.length} generated`
            : "Motion · Local evaluation"}
        </p>
      </header>
      {error && (
        <p role="alert" className="mb-4 text-destructive">
          {error}
        </p>
      )}
      {!state ? (
        <p>Reading local catalog…</p>
      ) : reviewing ? (
        <>
          <Preview
            key={job.id + clips.map((c) => c.name).join()}
            review={{
              id: job.id,
              prompt: job.prompt,
              clips,
              decide: (name, action) => change(`${job.id}/${name}/${action}`),
            }}
          />
        </>
      ) : !selected ? (
        <>
          <p className="mb-5 text-muted-foreground">
            Choose a character from the local catalog. Only the full Manny rig has been verified.
          </p>
          <div className="grid max-w-2xl grid-cols-2 gap-4">
            {state.characters.map((c) => (
              <article className="space-y-3" key={c.id}>
                <Thumb asset={c} />
                <h2 className="break-all font-medium">{c.name}</h2>
                <Button
                  disabled={!c.supported}
                  variant={c.supported ? "default" : "outline"}
                  onClick={() => select(true)}
                >
                  {c.supported ? "Generate motion" : "Unsupported rig"}
                </Button>
              </article>
            ))}
          </div>
        </>
      ) : (
        <div className="grid gap-8 lg:grid-cols-2">
          <form
            className="flex flex-col gap-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (rights && !running && !pending)
                void change("start", { character: target?.id, prompt, seed, duration, takes });
            }}
          >
            <div className="flex items-center gap-4">
              {target && (
                <div className="w-20 overflow-hidden rounded-lg">
                  <Thumb asset={target} />
                </div>
              )}
              <div>
                <h2 className="font-medium">{target?.name}</h2>
                <p className="text-sm text-muted-foreground">Full skeleton · Kimodo SOMA RP 1.2</p>
              </div>
            </div>
            <label className="flex flex-col gap-2 text-sm font-medium">
              Describe one unarmed movement
              <Textarea
                placeholder="A tired guard walks forward slowly, looking to the left"
                required
                maxLength={500}
                value={prompt}
                onChange={(e) => describe(e.target.value)}
              />
            </label>
            <div className="grid grid-cols-3 gap-3">
              {(
                [
                  ["Seconds", duration, time, 2, 6],
                  ["Takes", takes, count, 1, 4],
                  ["Seed", seed, reseed, 0, 4294967295],
                ] as const
              ).map(([label, value, set, min, max]) => (
                <label key={label} className="flex min-w-0 flex-col gap-2 text-sm">
                  {label}
                  <Input
                    required
                    type="number"
                    value={Number.isNaN(value) ? "" : value}
                    min={min}
                    max={max}
                    onChange={(e) => set(e.target.valueAsNumber)}
                  />
                </label>
              ))}
            </div>
            <label className="flex items-start gap-3 text-sm">
              <Checkbox checked={rights} onCheckedChange={(v) => confirm(v)} />I have permission to
              use this character and model for local evaluation.
            </label>
            {running ? (
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => void change(`cancel/${active.id}`)}
              >
                Cancel generation
              </Button>
            ) : (
              <Button type="submit" disabled={!rights || pending || !prompt.trim()}>
                Generate motion
              </Button>
            )}
            {active && (
              <p role="status" className="flex items-center gap-2 text-sm">
                {running && <LoaderCircle className="size-4 animate-spin" />}
                {active.stage}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              Runs on this computer. A cold start can take several minutes. Nothing is imported into
              Unreal.
            </p>
          </form>
          <section className="space-y-4 lg:border-l lg:pl-8">
            <h2 className="font-semibold">Recent motion</h2>
            {state.jobs.every((j) => j.clips.every((c) => c.state === "discarded")) && (
              <p className="text-sm text-muted-foreground">
                Your generated takes will appear here. Keep a take to export it.
              </p>
            )}
            {state.jobs.map((j) => {
              const visible = j.clips.filter((c) => c.state !== "discarded");
              return (
                visible.length > 0 && (
                  <article key={j.id} className="space-y-2 border-b pb-4">
                    <p className="break-words">{j.prompt}</p>
                    <p className="text-sm text-muted-foreground">
                      {j.duration} s · Seed {j.seed} · {visible.length} available ·{" "}
                      {visible.filter((c) => c.state === "kept").length} kept
                    </p>
                    <Button variant="outline" onClick={() => show(j.id)}>
                      Review takes
                    </Button>
                  </article>
                )
              );
            })}
            <p className="text-xs text-muted-foreground">
              Discard removes a draft from review. Original job files stay on disk.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
document.title = "Motion · Manny";
createRoot(document.getElementById("root")!).render(
  <ThemeProvider themes={themeOptions} storageKey="motion-preview">
    <Workspace />
  </ThemeProvider>,
);
