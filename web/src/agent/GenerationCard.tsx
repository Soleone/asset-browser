import {
  AudioLines,
  Bone,
  Box,
  Check,
  type LucideIcon,
  PawPrint,
  PersonStanding,
} from "lucide-react";
import { useState } from "react";
import {
  type HumanAssembly,
  type MeshSnapshot,
  createDraft,
  createMotion,
  startSavedGeneration,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { type Library, type Medium, approved, resolveDirection, selected } from "@/direction";
import type { GeneratePlace } from "@/Generate";
import { chosenModel } from "@/mesh-jobs";
import { type Preset, qualityPreset } from "@/QualityPicker";

/** One asset of a propose_generation call. src/agent.js has checked it. */
export type Proposal = {
  type: GeneratePlace["tab"];
  prompt: string;
  size?: number;
  quality?: Preset;
  auto?: boolean;
  seconds?: number;
  loop?: boolean;
  takes?: number;
  pack?: string;
  /** The animal a creature is built like. */
  build?: string;
};

const types: Record<Proposal["type"], [LucideIcon, Medium]> = {
  prop: [Box, "Prop"],
  character: [Bone, "Character"],
  creature: [PawPrint, "Creature"],
  motion: [PersonStanding, "Motion"],
  sound: [AudioLines, "Sound"],
};

/** A sound's takes, and a motion's, unless the agent says otherwise. */
const takesOf = ({ type, takes }: Proposal) => takes ?? (type === "motion" ? 3 : 1);
const packName = (pack: string) => pack.split("/").at(-1);

function details(item: Proposal) {
  const { type, size, quality = "standard", auto, seconds, loop, pack, build } = item;
  const takes = takesOf(item);
  const parts =
    type === "motion" || type === "sound"
      ? [
          `${seconds} s`,
          loop && "loop",
          `${takes} ${takes === 1 ? "take" : "takes"}`,
          type === "sound" && `saved to ${packName(pack!)}`,
        ]
      : [
          build && `built like a ${build}`,
          `${quality} quality`,
          size && `${size} m`,
          auto ? "built in one go" : "stops for you to pick a picture",
        ];
  return [types[type][1], ...parts].filter(Boolean).join(" · ");
}

/** Starts it as its form in Generate would, with the brief and models chosen there. */
export function startProposal(item: Proposal, library: Library, state: MeshSnapshot) {
  const {
    type,
    prompt,
    size,
    quality = "standard",
    auto = false,
    seconds = 0,
    loop,
    pack,
    build,
  } = item;
  const resolved = resolveDirection(library, types[type][1], prompt, []);
  const direction = resolved.layers.length ? approved(resolved) : undefined;
  if (type === "sound")
    return startSavedGeneration({
      pack: pack!,
      prompt,
      duration: seconds,
      takes: takesOf(item),
      direction,
    });
  if (type === "motion")
    return createMotion({
      prompt,
      duration: seconds,
      loop: loop ?? false,
      takes: takesOf(item),
      direction,
    });
  const project = selected(library.Project);
  return createDraft({
    kind: type,
    prompt,
    ...qualityPreset(quality, type, state.triangleLimits[type][0]),
    imageModel: chosenModel(state.models, "image").id,
    meshModel: chosenModel(state.models, "mesh").id,
    project: project?.id,
    ...(!project?.style && { style: state.style }),
    check: localStorage.getItem("checkAssets") !== "off",
    auto,
    direction,
    ...(type !== "character" && { size }),
    ...(type === "creature" && { build, ...(build === "hydra" && { heads: 3 }) }),
    ...(type === "character" && {
      assembly: (localStorage.getItem("humanAssembly") as HumanAssembly | null) ?? "freeform",
    }),
  });
}

/** What the agent proposes to generate. Only the button here starts it; `id` keeps what was started from starting again. */
export function GenerationCard({
  id,
  items,
  library,
  state,
  onStarted,
  onShow,
}: {
  id: string;
  items: Proposal[];
  library: Library;
  state: MeshSnapshot | null;
  onStarted: (item: Proposal) => void;
  onShow: (item: Proposal) => void;
}) {
  const key = `agentStarted:${id}`;
  const [started, setStarted] = useState<number[]>(() =>
    JSON.parse(localStorage.getItem(key) ?? "[]"),
  );
  const [skipped, setSkipped] = useState<number[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const open = items.flatMap((_, index) =>
    started.includes(index) || skipped.includes(index) ? [] : [index],
  );
  const builds = items.some(({ type }) => type !== "motion" && type !== "sound");
  const briefs = new Set(
    items.flatMap(({ type, prompt }) =>
      resolveDirection(library, types[type][1], prompt, []).layers.map(({ name }) => name),
    ),
  );
  const notes = [
    builds &&
      state &&
      `${chosenModel(state.models, "image").label} draws, ${chosenModel(state.models, "mesh").label} builds.`,
    briefs.size > 0 && `With ${[...briefs].join(" and ")}.`,
  ].filter(Boolean);

  const start = async () => {
    if (!state) return;
    setError("");
    setStarting(true);
    let done = started;
    try {
      for (const index of open) {
        await startProposal(items[index], library, state);
        done = [...done, index];
        localStorage.setItem(key, JSON.stringify(done));
        setStarted(done);
        onStarted(items[index]);
      }
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div
      role="group"
      aria-label="Proposed assets"
      className="flex min-w-0 flex-col gap-3 rounded-lg border p-3 text-sm"
    >
      <ul className="flex flex-col gap-3">
        {items.map((item, index) => {
          const [Icon] = types[item.type];
          const running = started.includes(index);
          return (
            <li key={index}>
              <label className="flex items-start gap-2">
                {running ? (
                  <Check className="mt-0.5 size-4 shrink-0" aria-label="Started" />
                ) : (
                  <Checkbox
                    className="mt-0.5"
                    checked={!skipped.includes(index)}
                    disabled={starting}
                    onCheckedChange={(checked) =>
                      setSkipped((now) =>
                        checked ? now.filter((each) => each !== index) : [...now, index],
                      )
                    }
                  />
                )}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="wrap-anywhere">{item.prompt}</span>
                  <span className="text-xs text-muted-foreground">{details(item)}</span>
                </span>
                <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              </label>
            </li>
          );
        })}
      </ul>
      {notes.length > 0 && started.length < items.length && (
        <p className="text-xs text-muted-foreground">{notes.join(" ")}</p>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {started.length < items.length && (
          <Button
            size="sm"
            disabled={starting || !open.length || !state}
            onClick={() => void start()}
          >
            {starting ? "Starting…" : `Start ${open.length}`}
          </Button>
        )}
        {started.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => onShow(items[started[0]])}>
            {items[started[0]].type === "sound" ? "Show in Browse" : "Show in Generate"}
          </Button>
        )}
      </div>
    </div>
  );
}
