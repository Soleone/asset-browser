import { Select, SelectItem, SelectValue } from "@/components/ui/select";
import { AnchoredSelectContent, FixedSelectTrigger } from "@/components/variants/select";

type Item = { value: string; label: string };

export function FilterSelect({
  items,
  value,
  onChange,
}: {
  items: Item[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select items={items} value={value} onValueChange={(next) => next !== null && onChange(next)}>
      <FixedSelectTrigger title={items.find((item) => item.value === value)?.label}>
        <SelectValue />
      </FixedSelectTrigger>
      <AnchoredSelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </AnchoredSelectContent>
    </Select>
  );
}
