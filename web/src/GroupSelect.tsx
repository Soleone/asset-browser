import type { ProjectGroup } from "@/api";
import { Select, SelectGroup, SelectItem, SelectLabel, SelectValue } from "@/components/ui/select";
import { AnchoredSelectContent, FixedSelectTrigger } from "@/components/variants/select";

const ALL = "all";
const sectionOf = ({ id }: ProjectGroup) =>
  id.startsWith("area.") ? "Places" : id.startsWith("rest.") ? "The rest" : "Inventory";

function GroupMenu({
  name,
  all,
  sections,
  value,
  onChange,
}: {
  name: string;
  all: string;
  sections: { label?: string; groups: ProjectGroup[] }[];
  value: string;
  onChange: (value: string) => void;
}) {
  const items = [
    { value: ALL, label: all },
    ...sections.flatMap(({ groups }) => groups.map(({ id, label }) => ({ value: id, label }))),
  ];
  return (
    <Select
      items={items}
      value={value || ALL}
      onValueChange={(next) => next !== null && onChange(next === ALL ? "" : next)}
    >
      <FixedSelectTrigger aria-label={name}>
        <SelectValue />
      </FixedSelectTrigger>
      <AnchoredSelectContent>
        <SelectGroup>
          <SelectItem value={ALL}>{all}</SelectItem>
        </SelectGroup>
        {sections.map(({ label: section, groups }) => (
          <SelectGroup key={section ?? ""}>
            {section && <SelectLabel>{section}</SelectLabel>}
            {groups.map(({ id, label, assets, unplaced }) => (
              <SelectItem key={id} value={id}>
                {label} ({assets}){unplaced && ", not placed"}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </AnchoredSelectContent>
    </Select>
  );
}

/** Narrows a project to an area or a part of its inventory, then to one place, enemy, item and so on in it. */
export function GroupSelect({
  groups,
  value,
  onChange,
}: {
  groups: ProjectGroup[];
  value: string;
  onChange: (value: string) => void;
}) {
  const whole = value.split("/")[0];
  const parts = groups.filter(({ id }) => whole && id.startsWith(`${whole}/`));
  const wholes = groups.filter(({ id }) => !id.includes("/"));
  const sections = ["Places", "Inventory", "The rest"]
    .map((label) => ({ label, groups: wholes.filter((group) => sectionOf(group) === label) }))
    .filter((section) => section.groups.length);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <GroupMenu
        name="Part of the project"
        all="Whole project"
        sections={sections}
        value={whole}
        onChange={onChange}
      />
      {parts.length > 0 && (
        <GroupMenu
          name={`Within ${groups.find(({ id }) => id === whole)?.label}`}
          all={whole.startsWith("area.") ? "All places" : "All"}
          sections={[{ groups: parts }]}
          value={value === whole ? "" : value}
          onChange={(part) => onChange(part || whole)}
        />
      )}
    </div>
  );
}
