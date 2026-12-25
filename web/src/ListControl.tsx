import { Check, ChevronDown, FolderPlus, Plus, Star } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { PickList } from "@/api";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { NavButton, NavMenuContent, NavMenuTitle } from "@/components/variants/nav";
import { Count } from "@/Sidebar";
import { Tip } from "@/Tip";

/** The pick lists in a menu. */
export function ListMenu({
  title,
  tip,
  lists,
  current,
  trigger,
  onChoose,
  children,
}: {
  title: string;
  tip?: string;
  lists: PickList[];
  current?: string;
  trigger: React.ReactElement;
  onChoose: (list: string) => void;
  /** More actions below the lists. Choosing one closes the menu too. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = (
    <PopoverTrigger render={trigger}>
      <ChevronDown />
    </PopoverTrigger>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {tip ? <Tip label={tip}>{button}</Tip> : button}
      <NavMenuContent align="end" onClick={() => setOpen(false)}>
        <NavMenuTitle>{title}</NavMenuTitle>
        {lists.map(({ list, assets }) => (
          <NavButton key={list} aria-pressed={list === current} onClick={() => onChoose(list)}>
            <span className="truncate">{list}</span>
            {list === current && <Check />}
            <Count>{assets.toLocaleString()}</Count>
          </NavButton>
        ))}
        {children && <div className="mt-1 border-t pt-1">{children}</div>}
      </NavMenuContent>
    </Popover>
  );
}

/** The list stars go to. The star shows only that list, the arrow switches lists, and assets can be dropped on it. */
export function ListControl({
  lists,
  list,
  only,
  project,
  onOnly,
  onChoose,
  onNew,
  onAddToProject,
  onDropAssets,
}: {
  lists: PickList[];
  list: string;
  only: boolean;
  project: string;
  onOnly: () => void;
  onChoose: (list: string) => void;
  onNew: () => void;
  onAddToProject?: () => void;
  onDropAssets: () => void;
}) {
  const count = lists.find((entry) => entry.list === list)?.assets ?? 0;
  return (
    <ButtonGroup
      aria-label="Pick list"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        onDropAssets();
      }}
    >
      <Tip label={`Only show "${list}"`}>
        <Button
          variant={only ? "secondary" : "outline"}
          aria-label={`Only show "${list}"`}
          aria-pressed={only}
          onClick={onOnly}
        >
          <Star
            data-icon="inline-start"
            className={only ? "fill-primary text-primary" : undefined}
          />
          <span className="max-w-32 truncate max-xl:hidden">{list}</span>
          <span className="text-muted-foreground tabular-nums">{count.toLocaleString()}</span>
        </Button>
      </Tip>
      <ListMenu
        title="Stars go to"
        tip="Switch list"
        lists={lists}
        current={list}
        trigger={<Button variant="outline" size="icon" aria-label="Switch list" />}
        onChoose={onChoose}
      >
        <NavButton onClick={onNew}>
          <Plus />
          New list…
        </NavButton>
        {count > 0 && onAddToProject && (
          <NavButton onClick={onAddToProject}>
            <FolderPlus />
            <span className="truncate">Add this list to {project || "a project"}…</span>
          </NavButton>
        )}
      </ListMenu>
    </ButtonGroup>
  );
}
