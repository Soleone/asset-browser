import type { ProjectGroup } from "@/api";
import { Select, SelectGroup, SelectItem, SelectLabel, SelectValue } from "@/components/ui/select";
import { AnchoredSelectContent, FixedSelectTrigger } from "@/components/variants/select";

const WHOLE_PROJECT = "whole-project";

/** Narrows a project to one of its areas, places or enemies. */
export function GroupSelect({
  groups,
  value,
  onChange,
}: {
  groups: ProjectGroup[];
  value: string;
  onChange: (value: string) => void;
}) {
  const sections = [
    { label: "Areas", groups: groups.filter(({ id }) => id.startsWith("area.")) },
    { label: "Enemies", groups: groups.filter(({ id }) => id.startsWith("enemy.")) },
  ].filter((section) => section.groups.length);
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
      <FixedSelectTrigger aria-label="Area or enemy">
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
