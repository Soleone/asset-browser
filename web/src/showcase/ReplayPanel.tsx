import { type Draft, type DraftStep, type MeshSnapshot, draftSteps } from "@/api";
import { CheckResult } from "@/CheckResult";
import { Button } from "@/components/ui/button";
import { pickedTake } from "@/mesh-jobs";

const onwards: Partial<Record<DraftStep, string>> = {
  image: "Use this picture",
  cutout: "Build the mesh",
  mesh: "Make the game mesh",
};

/** Beside a step in the demo: what the check said, what comes next and what was asked for. */
export function ReplayPanel({
  draft,
  step,
  state,
  locked,
  onPick,
  onRun,
  onOpen,
}: {
  draft: Draft;
  step: DraftStep;
  state: MeshSnapshot;
  locked: boolean;
  onPick: (take: string) => void;
  onRun: () => void;
  onOpen: (saved: { pack: string; path: string }) => void;
}) {
  const take = pickedTake(draft, step);
  const [saved] = draft.saved;
  const goesOn = take && !draft.pick[draftSteps[draftSteps.indexOf(step) + 1]];
  // Only one of the pictures was made into a mesh.
  const built = state.examples?.find(({ id }) => id === draft.id)?.picture;
  const other = step === "image" && take && take.id !== built;
  const number = draft.takes.image.findIndex(({ id }) => id === built) + 1;
  return (
    <aside className="flex min-w-0 flex-col gap-4">
      {take && (
        <div className="flex flex-col gap-4 rounded-xl border bg-card p-4">
          {take.review && <CheckResult review={take.review} />}
          {step === "finish" ? (
            <Button size="lg" onClick={() => onOpen(saved)}>
              Open in Browse
            </Button>
          ) : other ? (
            <>
              <p className="text-sm text-muted-foreground">
                In the app, any picture can become the mesh. This run went on with picture {number}.
              </p>
              <Button
                size="lg"
                variant="outline"
                disabled={locked}
                onClick={() => built && onPick(built)}
              >
                Pick picture {number}
              </Button>
            </>
          ) : (
            goesOn && (
              <Button size="lg" disabled={locked} onClick={onRun}>
                {onwards[step]}
              </Button>
            )
          )}
        </div>
      )}
      <dl className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm">
        <Fact label="Description" value={draft.prompt} />
        <Fact label="Style" value={draft.style} />
        {take?.sizeCm && (
          <Fact
            label="Size"
            value={`${take.sizeCm.map((length) => Math.round(length)).join(" × ")} cm`}
          />
        )}
        {take?.clips && <Fact label="Animations" value={String(take.clips.length)} />}
      </dl>
    </aside>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="font-medium">{label}</dt>
      <dd className="text-muted-foreground">{value}</dd>
    </div>
  );
}
