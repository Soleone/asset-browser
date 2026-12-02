import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import { Button } from "@/components/ui/button";
import { WideComboboxContent } from "@/components/variants/combobox";

type Item = { value: string; label: string };

// The choice as the search takes it: "" for every item, else the shorter of "a,b" (only these) and "-a,b" (all but these).
function encodeChoice(shown: string[], all: string[]) {
  if (shown.length === all.length) return "";
  const hidden = all.filter((value) => !shown.includes(value));
  return shown.length && shown.length <= hidden.length ? shown.join(",") : `-${hidden.join(",")}`;
}

function decodeChoice(choice: string, all: string[]) {
  if (!choice) return all;
  const listed = choice.replace(/^-/, "").split(",");
  return choice.startsWith("-") ? all.filter((value) => !listed.includes(value)) : listed;
}

/** A menu of checkmarks, all on by default, with a field to narrow the list by typing. */
export function FilterChecklist({
  noun,
  items,
  value,
  onChange,
}: {
  noun: string;
  items: Item[];
  value: string;
  onChange: (value: string) => void;
}) {
  const all = items.map((item) => item.value);
  const shown = decodeChoice(value, all);
  const choose = (next: string[]) => onChange(encodeChoice(next, all));
  const summary =
    shown.length === all.length
      ? `All ${noun}`
      : shown.length === 1
        ? (items.find((item) => item.value === shown[0])?.label ?? shown[0])
        : `${shown.length} of ${all.length} ${noun}`;

  return (
    <Combobox
      multiple
      items={items}
      value={items.filter((item) => shown.includes(item.value))}
      isItemEqualToValue={(a: Item, b: Item) => a.value === b.value}
      onValueChange={(next: Item[]) => choose(next.map((item) => item.value))}
      // Keeps what was typed while ticking several matches.
      onInputValueChange={(_, details) => details.isItemPress && details.cancel()}
    >
      <ComboboxTrigger
        render={<Button variant="outline" className="w-28 max-w-full shrink-0" />}
        aria-label={`Filter ${noun}`}
        title={summary}
      >
        <span className="truncate">{summary}</span>
      </ComboboxTrigger>
      <WideComboboxContent>
        <div className="flex items-center gap-1 p-1">
          <ComboboxInput showTrigger={false} placeholder={`Type to filter ${noun}`} />
          <Button variant="ghost" size="sm" onClick={() => choose(all)}>
            All
          </Button>
          <Button variant="ghost" size="sm" onClick={() => choose([])}>
            None
          </Button>
        </div>
        <ComboboxEmpty>No {noun} match.</ComboboxEmpty>
        <ComboboxList>
          {(item: Item) => (
            <ComboboxItem key={item.value} value={item}>
              <span className="wrap-anywhere">{item.label}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </WideComboboxContent>
    </Combobox>
  );
}
