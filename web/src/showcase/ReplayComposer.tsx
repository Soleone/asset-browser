import { useState } from "react";
import { type MeshKind, type MeshSnapshot, replayExample } from "@/api";
import { Button } from "@/components/ui/button";

const wording: Record<MeshKind, { question: string; create: string }> = {
  prop: { question: "What should it be?", create: "Create prop" },
  character: { question: "Who should it be?", create: "Create character" },
  creature: { question: "What animal should it be?", create: "Create creature" },
};

/** Stands in for the composer in the demo, which can only make what was made before. */
export function ReplayComposer({
  kind,
  state,
  onCreated,
}: {
  kind: MeshKind;
  state: MeshSnapshot;
  onCreated: (id: string) => Promise<void>;
}) {
  const left = (state.examples ?? []).filter(
    (example) => example.kind === kind && !state.drafts.some(({ id }) => id === example.id),
  );
  const [chosen, setChosen] = useState<string>();
  const example = left.find(({ id }) => id === chosen) ?? left[0];
  const { question, create } = wording[kind];
  return (
    <form
      className="flex flex-col gap-4 rounded-xl border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void replayExample(example.id).then(() => onCreated(example.id));
      }}
    >
      {example ? (
        <>
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">{question}</legend>
            {left.map(({ id, prompt }) => (
              <label
                key={id}
                className="cursor-pointer rounded-lg border p-3 text-sm transition-colors hover:bg-muted has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
              >
                <input
                  type="radio"
                  name="example"
                  className="sr-only"
                  checked={id === example.id}
                  onChange={() => setChosen(id)}
                />
                {prompt}
              </label>
            ))}
          </fieldset>
          <Button type="submit" size="lg">
            {create}
          </Button>
        </>
      ) : (
        <p className="text-sm">You made every {kind} in the demo.</p>
      )}
      <p className="text-xs text-muted-foreground">
        The demo replays finished runs in seconds. The app makes whatever you describe, on your PC,
        and takes a few minutes for a mesh.
      </p>
    </form>
  );
}
