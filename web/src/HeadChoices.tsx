import { Check } from "lucide-react";
import type { Draft, DraftTake } from "@/api";
import { headUrl } from "@/api";

/** The heads that were built from a close-up for the picked mesh, beside that close-up. */
export function HeadChoices({
  draft,
  current,
  disabled,
  onChoose,
}: {
  draft: Draft;
  current: DraftTake;
  disabled: boolean;
  onChoose: (head: number) => void;
}) {
  const body = draft.takes.mesh.find(({ id }) => id === (current.headOf ?? current.id));
  if (!body?.headChoices) return null;
  return (
    <section aria-label="Head" className="flex flex-col gap-3">
      <div className="text-sm">
        <h2 className="font-medium">Head</h2>
        <p className="text-muted-foreground">
          {body.head === undefined
            ? "Wherever a new head joins this mesh, the seam would show, so it kept the one it was built with. Click one to use it anyway: it becomes another take."
            : "The app puts on the one most like the picture. If another looks better, click it: the body stays, and it becomes another take."}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-5">
        <figure className="flex flex-col gap-1.5">
          <img
            src={headUrl(draft.id, body.id, "picture")}
            alt=""
            className="aspect-square w-full rounded-xl bg-muted object-contain"
          />
          <figcaption className="text-xs text-muted-foreground">The picture</figcaption>
        </figure>
        <ul className="grid grid-cols-2 gap-3 sm:col-span-4 sm:grid-cols-4">
          {Array.from({ length: body.headChoices }, (_, head) => (
            <li key={head}>
              <button
                type="button"
                aria-label={`Head ${head + 1}`}
                aria-pressed={head === current.head}
                disabled={disabled || head === current.head}
                onClick={() => onChoose(head)}
                className="group flex w-full flex-col gap-1.5 text-left text-xs text-muted-foreground outline-none"
              >
                <span className="relative block aspect-square w-full overflow-hidden rounded-xl bg-muted ring-1 ring-transparent transition-shadow group-enabled:group-hover:ring-ring group-focus-visible:ring-3 group-focus-visible:ring-ring group-aria-pressed:ring-2 group-aria-pressed:ring-primary">
                  <img
                    src={headUrl(draft.id, body.id, head)}
                    alt=""
                    className="size-full object-contain"
                  />
                  {head === current.head && (
                    <span className="absolute top-2 right-2 grid size-6 place-items-center rounded-full bg-primary text-primary-foreground">
                      <Check className="size-4" aria-hidden />
                    </span>
                  )}
                </span>
                {head === body.head ? `Head ${head + 1}, chosen by the app` : `Head ${head + 1}`}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
