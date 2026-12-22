import { ChevronRight, Folder, LibraryBig } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ProjectGroup } from "@/api";
import { Popover, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectGroup, SelectItem, SelectValue } from "@/components/ui/select";
import { NavButton, NavMenuContent, NavSelectTrigger } from "@/components/variants/nav";
import { AnchoredSelectContent } from "@/components/variants/select";
import { fitSidebar, wholeGroups } from "@/project-nav";

export const Count = ({ children }: { children: ReactNode }) => (
  <span className="ml-auto pl-2 text-xs text-muted-foreground tabular-nums">{children}</span>
);

function GroupRow({
  group,
  current,
  onChoose,
}: {
  group: ProjectGroup;
  current: boolean;
  onChoose: (id: string) => void;
}) {
  return (
    <NavButton current={current} onClick={() => onChoose(group.id)}>
      <span className="truncate">{group.label}</span>
      <Count>
        {group.unplaced && "not placed · "}
        {group.assets.toLocaleString()}
      </Count>
    </NavButton>
  );
}

/** Groups behind one button, for when there is no room to list them. */
export function GroupMenu({
  title,
  groups,
  current,
  side,
  trigger,
  children,
  onChoose,
}: {
  title: string;
  groups: ProjectGroup[];
  current: string;
  side: "right" | "bottom";
  trigger: React.ReactElement;
  children: ReactNode;
  onChoose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger}>{children}</PopoverTrigger>
      <NavMenuContent
        side={side}
        align={side === "right" ? "start" : "end"}
        wide={groups.length > 12}
      >
        <PopoverTitle className="sr-only">{title}</PopoverTitle>
        {groups.map((group) => (
          <GroupRow
            key={group.id}
            group={group}
            current={group.id === current}
            onChoose={(id) => {
              setOpen(false);
              onChoose(id);
            }}
          />
        ))}
      </NavMenuContent>
    </Popover>
  );
}

const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className="flex h-9 items-end px-2 pb-1 text-xs font-medium text-muted-foreground">
    {children}
  </h2>
);

/** Where to browse: the whole library, or the chosen project and its parts. It fits its height instead of scrolling. */
export function Sidebar({
  projects,
  project,
  assets,
  groups,
  showProject,
  group,
  onEverything,
  onProject,
  onGroup,
}: {
  projects: { value: string; label: string }[];
  project: string;
  assets?: number;
  groups: ProjectGroup[];
  showProject: boolean;
  group: string;
  onEverything: () => void;
  onProject: (value: string) => void;
  /** An empty id is the whole project. */
  onGroup: (id: string) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const [height, setHeight] = useState(innerHeight);
  useEffect(() => {
    const observer = new ResizeObserver(() => setHeight(nav.current!.clientHeight));
    observer.observe(nav.current!);
    return () => observer.disconnect();
  }, []);

  const whole = group.split("/")[0];
  const { shown, folded, foldInventory } = fitSidebar(groups, height, whole);
  const inventory = wholeGroups(groups, "inventory");
  const chosenInventory = inventory.find(({ id }) => id === whole);
  const row = (found: ProjectGroup) => (
    <GroupRow
      key={found.id}
      group={found}
      current={showProject && found.id === whole}
      onChoose={onGroup}
    />
  );
  return (
    <nav ref={nav} aria-label="Where to browse" className="size-full overflow-y-auto p-2">
      <NavButton current={!showProject} onClick={onEverything}>
        <LibraryBig />
        Everything
      </NavButton>
      <div className="mt-2">
        <Select
          items={projects}
          value={project}
          onValueChange={(next) => next !== null && onProject(next)}
        >
          <NavSelectTrigger aria-label="Project">
            <Folder />
            <SelectValue />
          </NavSelectTrigger>
          <AnchoredSelectContent>
            <SelectGroup>
              {projects.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          </AnchoredSelectContent>
        </Select>
      </div>
      {assets !== undefined && (
        <NavButton current={showProject && !whole} onClick={() => onGroup("")}>
          Whole project
          <Count>{assets.toLocaleString()}</Count>
        </NavButton>
      )}
      {wholeGroups(groups, "rest").map(row)}
      {shown.length > 0 && <Heading>Places</Heading>}
      {shown.map(row)}
      {folded.length > 0 && (
        <GroupMenu
          title="More places"
          groups={folded}
          current={whole}
          side="right"
          trigger={<NavButton />}
          onChoose={onGroup}
        >
          <span className="text-muted-foreground">
            {folded.length} more {folded.length === 1 ? "place" : "places"}
          </span>
          <ChevronRight className="ml-auto text-muted-foreground" />
        </GroupMenu>
      )}
      {inventory.length > 0 && <Heading>Inventory</Heading>}
      {foldInventory ? (
        <GroupMenu
          title="Inventory"
          groups={inventory}
          current={whole}
          side="right"
          trigger={<NavButton current={showProject && Boolean(chosenInventory)} />}
          onChoose={onGroup}
        >
          <span className="truncate">
            {chosenInventory?.label ?? inventory.map(({ label }) => label).join(", ")}
          </span>
          <ChevronRight className="ml-auto text-muted-foreground" />
        </GroupMenu>
      ) : (
        inventory.map(row)
      )}
    </nav>
  );
}
