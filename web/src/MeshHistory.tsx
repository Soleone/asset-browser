import type { Draft, GeneratedMesh } from "@/api";
import { takeUrl } from "@/api";
import { CheckResult } from "@/CheckResult";
import { Button } from "@/components/ui/button";
import { pickedTake } from "@/mesh-jobs";

const words = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(", ");
const shortModel = (id?: string | null) => id?.split("/").pop()?.replaceAll("-", " ");

/** Which pictures, models and seeds a generated mesh came from. Its steps can be opened while they are kept. */
export function MeshHistory({
  made,
  draft,
  onSteps,
}: {
  made: GeneratedMesh;
  draft?: Draft;
  onSteps: (draft: Draft) => void;
}) {
  const { delivery } = made;
  const review = draft && pickedTake(draft, "finish")?.review;
  const rows = [
    [
      "Picture",
      words(
        made.imageOrigin === "openai"
          ? "OpenAI"
          : made.imageOrigin === "supplied"
            ? "Supplied"
            : shortModel(made.imageModel),
        made.imageSeed !== undefined && `seed ${made.imageSeed}`,
      ),
    ],
    [
      "Mesh",
      words(
        shortModel(made.model),
        delivery?.seed !== undefined && `seed ${delivery.seed}`,
        delivery?.quality === "draft" && "rough detail",
      ),
    ],
    [
      "Triangles",
      delivery?.triangles &&
        `${delivery.triangles.toLocaleString()}${delivery.sourceTriangles ? ` from ${delivery.sourceTriangles.toLocaleString()}` : ""}`,
    ],
    ["Style", made.style],
    ["Credit", made.credit],
    ["Made", made.createdAt && new Date(made.createdAt).toLocaleString()],
  ].filter(([, value]) => value);
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
      <h3 className="text-xs font-medium text-muted-foreground">How it was made</h3>
      {draft && draft.takes.image.length > 0 && (
        <ul className="grid grid-cols-4 gap-2">
          {draft.takes.image.map((take, index) => (
            <li
              key={take.id}
              aria-current={take.id === draft.pick.image || undefined}
              className="aspect-square overflow-hidden rounded-md bg-muted opacity-60 aria-[current]:opacity-100 aria-[current]:ring-2 aria-[current]:ring-primary"
            >
              <img
                src={takeUrl(draft.id, take.id, "picture")}
                alt={`Picture ${index + 1}${take.id === draft.pick.image ? ", used for the mesh" : ""}`}
                className="size-full object-contain"
              />
            </li>
          ))}
        </ul>
      )}
      <p className="wrap-anywhere">{made.prompt}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 wrap-anywhere tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {review && <CheckResult review={review} />}
      {draft && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => onSteps(draft)}>
          Fix or change it
        </Button>
      )}
    </section>
  );
}
