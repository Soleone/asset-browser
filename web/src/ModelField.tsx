import type { GenerationModel } from "@/api";
import { FilterSelect } from "@/FilterSelect";

/** Which model does a step, with what it is good at. One that was turned off stays only where it is in use. */
export function ModelField({
  label,
  models,
  value,
  note,
  onChange,
}: {
  label: string;
  models: GenerationModel[];
  value: string;
  note?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      <FilterSelect
        label={label}
        value={value}
        onChange={onChange}
        items={models
          .filter((model) => model.on || model.id === value)
          .map(({ id, label }) => ({ value: id, label }))}
      />
      <p className="text-xs text-muted-foreground">
        {models.find(({ id }) => id === value)?.note} {note}
      </p>
    </div>
  );
}
