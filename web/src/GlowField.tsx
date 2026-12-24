import { Check, Plus } from "lucide-react";
import type { CSSProperties } from "react";
import type { DraftTake, Glow } from "@/api";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

/** Whether a game mesh gives off light, how strongly, and which of its main colors do. */
export function GlowField({
  value,
  made,
  onChange,
}: {
  value: Glow | null | undefined;
  /** The game mesh the colors are from. */
  made: DraftTake | undefined;
  onChange: (value: Glow | null) => void;
}) {
  const colors = value?.colors ?? made?.glow?.colors;
  // Small parts can have a color that is too rare to be among the main ones.
  const choices = [...new Set([...(made?.palette ?? []), ...(colors ?? [])])];
  return (
    <div className="flex flex-col gap-3 text-sm">
      <label className="flex items-center justify-between gap-2">
        <span className="font-medium">Glow</span>
        <Switch
          checked={Boolean(value)}
          onCheckedChange={(on) => onChange(on ? { strength: 3, ...made?.glow } : null)}
        />
      </label>
      {value && (
        <>
          <label className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Strength</span>
            <Input
              type="number"
              min={0.1}
              max={100}
              step="any"
              className="w-20"
              value={value.strength || ""}
              onChange={(event) => onChange({ ...value, strength: Number(event.target.value) })}
            />
          </label>
          {colors && made?.palette ? (
            <fieldset className="min-w-0">
              <legend className="mb-1.5 text-muted-foreground">Colors that glow</legend>
              <div className="grid grid-cols-5 justify-items-start gap-2">
                {choices.map((color) => {
                  const on = colors.includes(color);
                  return (
                    <button
                      key={color}
                      type="button"
                      aria-label={color}
                      aria-pressed={on}
                      // The last one stays: no glow at all is what the switch is for.
                      disabled={on && colors.length === 1}
                      className="grid size-8 place-items-center rounded-md border bg-(--swatch) outline-none transition-shadow focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:ring-2 aria-pressed:ring-foreground"
                      style={{ "--swatch": color } as CSSProperties}
                      onClick={() =>
                        onChange({
                          ...value,
                          colors: on
                            ? colors.filter((other) => other !== color)
                            : [...colors, color],
                        })
                      }
                    >
                      {on && (
                        <Check className="size-4 rounded-full bg-background p-0.5" aria-hidden />
                      )}
                    </button>
                  );
                })}
                <label className="relative grid size-8 cursor-pointer place-items-center rounded-md border border-dashed text-muted-foreground has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
                  <Plus className="size-4" aria-hidden />
                  <input
                    type="color"
                    aria-label="Another color"
                    className="absolute inset-0 size-full cursor-pointer opacity-0"
                    // Browsers report every color passed over; leaving the picker settles on one.
                    onBlur={(event) =>
                      colors.includes(event.target.value) ||
                      onChange({ ...value, colors: [...colors, event.target.value] })
                    }
                  />
                </label>
              </div>
            </fieldset>
          ) : (
            <p className="text-xs text-muted-foreground">
              The brightest parts glow first. Then you can pick other colors.
            </p>
          )}
        </>
      )}
    </div>
  );
}
