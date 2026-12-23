import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ProjectGroup } from "@/api";
import { Button } from "@/components/ui/button";
import { partsOf } from "@/project-nav";
import { Count, GroupMenu } from "@/Sidebar";

/** The parts of an area or of the inventory on one line, with those that don't fit in a menu at its end. */
export function GroupParts({
  groups,
  value,
  onChange,
}: {
  groups: ProjectGroup[];
  value: string;
  onChange: (id: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(Infinity);
  const [whole] = value.split("/");
  const parts = partsOf(groups, whole);
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    // Buttons that wrapped below the first line are cut off.
    const observer = new ResizeObserver(() => {
      const current = row.current;
      if (!current) return;
      const [all, ...rest] = [...current.children] as HTMLElement[];
      if (all) setFits(rest.filter((part) => part.offsetTop === all.offsetTop).length);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [groups, whole]);

  const hidden = parts.slice(fits);
  const hiddenChoice = hidden.find(({ id }) => id === value);
  const variant = (current: boolean) => (current ? "secondary" : "ghost");
  return (
    <div
      role="group"
      aria-label={`Within ${groups.find(({ id }) => id === whole)?.label}`}
      className="flex items-center gap-1"
    >
      <div ref={row} className="flex h-7 min-w-0 flex-1 flex-wrap gap-1 overflow-hidden">
        <Button
          size="sm"
          variant={variant(value === whole)}
          aria-pressed={value === whole}
          onClick={() => onChange(whole)}
        >
          All
        </Button>
        {parts.map(({ id, label, assets }, index) => (
          <Button
            key={id}
            size="sm"
            variant={variant(id === value)}
            aria-pressed={id === value}
            className={index < fits ? undefined : "invisible"}
            onClick={() => onChange(id)}
          >
            {label}
            <Count>{assets.toLocaleString()}</Count>
          </Button>
        ))}
      </div>
      {hidden.length > 0 && (
        <GroupMenu
          title="More parts"
          groups={hidden}
          current={value}
          side="bottom"
          trigger={<Button size="sm" variant={variant(Boolean(hiddenChoice))} />}
          onChoose={onChange}
        >
          {hiddenChoice?.label ?? `${hidden.length} more`}
          <ChevronDown data-icon="inline-end" />
        </GroupMenu>
      )}
    </div>
  );
}
