import { Select, SelectGroup, SelectItem, SelectValue } from "@/components/ui/select";
import { AnchoredSelectContent, FixedSelectTrigger } from "@/components/variants/select";

type Item = { value: string; label: string };

export function FilterSelect({
  items,
  value,
  onChange,
  label,
}: {
  label?: string;
  items: Item[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select items={items} value={value} onValueChange={(next) => next !== null && onChange(next)}>
      <FixedSelectTrigger
        aria-label={label}
        title={items.find((item) => item.value === value)?.label}
      >
        <SelectValue />
      </FixedSelectTrigger>
      <AnchoredSelectContent>
        <SelectGroup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </AnchoredSelectContent>
    </Select>
  );
}
