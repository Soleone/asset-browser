import { Suspense, lazy, useMemo, useState } from "react";
import { type Asset, SHOWCASE } from "@/api";
import { MotionSets } from "@/MotionSets";
import { ROLES, type Role, clipUrl, clipsFor, inOrder } from "@/clips";
import { FilterSelect } from "@/FilterSelect";
import { Thumb } from "@/Thumb";

const AuditionView = lazy(() => import("@/viewers/AuditionView"));
const NONE = "none";

/** Picks one clip for each part of getting around and plays them in order on a character. */
export function AuditionPanel({ character, clips }: { character: Asset; clips: Asset[] }) {
  const choices = useMemo(
    () => Object.fromEntries(ROLES.map((role) => [role, clipsFor(role, clips)])),
    [clips],
  );
  const [chosen, setChosen] = useState<Partial<Record<Role, string>>>(() =>
    Object.fromEntries(
      ROLES.flatMap((role) =>
        choices[role].matching.length ? [[role, clipUrl(choices[role].matching[0])]] : [],
      ),
    ),
  );
  const steps = useMemo(() => inOrder(chosen), [chosen]);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {steps.length > 0 ? (
        <Suspense
          fallback={
            <div className="overflow-hidden rounded-lg">
              <Thumb asset={character} />
            </div>
          }
        >
          <AuditionView character={character} steps={steps} />
        </Suspense>
      ) : (
        <p className="text-sm text-muted-foreground">Choose a clip to play.</p>
      )}
      <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {ROLES.map((role) => (
          <div key={role} className="flex min-w-0 flex-col gap-1.5">
            <span>{role}</span>
            <FilterSelect
              label={role}
              value={chosen[role] ?? NONE}
              onChange={(url) => setChosen({ ...chosen, [role]: url === NONE ? undefined : url })}
              items={[
                { value: NONE, label: "None" },
                ...[...choices[role].matching, ...choices[role].others].map((clip) => ({
                  value: clipUrl(clip),
                  label: clip.name,
                })),
              ]}
            />
          </div>
        ))}
      </div>
      {!SHOWCASE && <MotionSets clips={clips} chosen={chosen} onChoose={setChosen} />}
    </div>
  );
}
