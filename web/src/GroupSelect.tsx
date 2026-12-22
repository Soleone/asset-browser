import type { ProjectGroup } from "@/api";
import { Select, SelectGroup, SelectItem, SelectLabel, SelectValue } from "@/components/ui/select";
import { AnchoredSelectContent, FixedSelectTrigger } from "@/components/variants/select";

const WHOLE_PROJECT = "whole-project";
const SECTIONS = [
  { label: "Areas", prefix: "area." },
  { label: "Enemies", prefix: "enemy." },
  { label: "Items", prefix: "item." },
  { label: "Weapons", prefix: "weapon." },
  { label: "Things", prefix: "thing." },
  { label: "The rest", prefix: "rest." },
];

/** Narrows a project to one of its areas, places, enemies, items, weapons or kinds of things, or to the rest. */
export function GroupSelect({
  groups,
  value,
  onChange,
}: {
  groups: ProjectGroup[];
  value: string;
  onChange: (value: string) => void;
}) {
  const sections = SECTIONS.map(({ label, prefix }) => ({
    label,
    groups: groups.filter(({ id }) => id.startsWith(prefix)),
  })).filter((section) => section.groups.length);
  const items = [
    { value: WHOLE_PROJECT, label: "Whole project" },
    ...groups.map(({ id, label }) => ({ value: id, label })),
  ];
  return (
    <Select
      items={items}
      value={value || WHOLE_PROJECT}
      onValueChange={(next) => next !== null && onChange(next === WHOLE_PROJECT ? "" : next)}
    >
      <FixedSelectTrigger aria-label="Part of the project">
        <SelectValue />
      </FixedSelectTrigger>
      <AnchoredSelectContent>
        <SelectGroup>
          <SelectItem value={WHOLE_PROJECT}>Whole project</SelectItem>
        </SelectGroup>
        {sections.map((section) => (
          <SelectGroup key={section.label}>
            <SelectLabel>{section.label}</SelectLabel>
            {section.groups.map(({ id, label, assets }) => (
              <SelectItem key={id} value={id}>
                {label} ({assets})
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </AnchoredSelectContent>
    </Select>
  );
}
