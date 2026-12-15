import type { ReactNode } from "react";

/** A few choices in one bar, where only one counts. Children share its box, for what the choice fills in. */
export function Segments<Value extends string>({
  label,
  items,
  value,
  onChange,
  children,
}: {
  label: string;
  items: { value: Value; label: string }[];
  /** Empty while something in between is set. */
  value?: Value;
  onChange: (value: Value) => void;
  children?: ReactNode;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      <div className="rounded-lg bg-muted p-1">
        <div className="flex">
          {items.map((item) => (
            <label
              key={item.value}
              className="flex-1 cursor-pointer rounded-md border border-transparent py-0.5 text-center text-sm font-medium text-muted-foreground transition-colors hover:text-foreground has-checked:bg-background has-checked:text-foreground has-checked:shadow-sm dark:has-checked:border-input dark:has-checked:bg-input/30 has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-disabled:pointer-events-none has-disabled:opacity-50"
            >
              <input
                type="radio"
                name={label}
                className="sr-only"
                checked={item.value === value}
                onChange={() => onChange(item.value)}
              />
              {item.label}
            </label>
          ))}
        </div>
        {children}
      </div>
    </fieldset>
  );
}
