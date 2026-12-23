import { Tag, X } from "lucide-react";
import { useState } from "react";
import type { Asset, TagChange, TagCount } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { WideComboboxContent } from "@/components/variants/combobox";

const SUGGESTED = 8;

/**
 * Your tags on one asset or several: each with how many of them have it, a field to add one, and the most used tags
 * not on all of them yet. onPick makes a tag's name a button.
 */
export function TagEditor({
  assets,
  known,
  onChange,
  onPick,
}: {
  assets: Asset[];
  known: TagCount[];
  onChange: (change: TagChange) => Promise<void>;
  onPick?: (tag: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const counts = new Map<string, number>();
  for (const asset of assets)
    for (const tag of asset.userTags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const typed = draft
    .trim()
    .toLowerCase()
    .replace(/[\s,]+/g, "-");
  const suggestions = known
    .map(({ tag }) => tag)
    .filter((tag) => (counts.get(tag) ?? 0) < assets.length && tag.startsWith(typed))
    .slice(0, SUGGESTED);
  const add = (tag: string) => {
    setDraft("");
    void onChange({ add: [tag] });
  };
  return (
    <div className="flex flex-col gap-2">
      {counts.size > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {[...counts]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([tag, count]) => (
              <Badge key={tag} variant="secondary">
                {onPick ? (
                  <button type="button" onClick={() => onPick(tag)}>
                    {tag}
                  </button>
                ) : (
                  tag
                )}
                {count < assets.length && (
                  <span className="text-muted-foreground">
                    {count}/{assets.length}
                  </span>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${tag}`}
                  className="rounded-full p-0.5 hover:bg-background/60"
                  onClick={() => void onChange({ remove: [tag] })}
                >
                  <X className="size-3" />
                </button>
              </Badge>
            ))}
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (typed) add(typed);
        }}
      >
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Add a tag and press Enter"
          aria-label="Add a tag"
          autoComplete="off"
        />
      </form>
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {suggestions.map((tag) => (
            <Badge
              key={tag}
              variant="outline"
              render={<button type="button" onClick={() => add(tag)} />}
            >
              + {tag}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

/** Tags every selected asset at once. */
export function TagsDialog({
  assets,
  known,
  open,
  onOpenChange,
  onChange,
}: {
  assets: Asset[];
  known: TagCount[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (change: TagChange) => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AnchoredDialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            Tag {assets.length} asset{assets.length === 1 ? "" : "s"}
          </DialogTitle>
          <DialogDescription>
            Adding or removing a tag changes every selected asset. A count like 1/3 means only some
            have it.
          </DialogDescription>
        </DialogHeader>
        <TagEditor assets={assets} known={known} onChange={onChange} />
      </AnchoredDialogContent>
    </Dialog>
  );
}

type Item = { value: string; label: string };

/** Your tags as a filter: results have every ticked tag. value is the ticked tags, comma-separated. */
export function TagFilter({
  tags,
  value,
  onChange,
}: {
  tags: TagCount[];
  value: string;
  onChange: (value: string) => void;
}) {
  const items = tags.map(({ tag, assets }) => ({ value: tag, label: `${tag} (${assets})` }));
  const ticked = value ? value.split(",") : [];
  const summary = ticked.length ? ticked.join(" + ") : "Your tags";
  return (
    <Combobox
      multiple
      items={items}
      value={items.filter((item) => ticked.includes(item.value))}
      isItemEqualToValue={(a: Item, b: Item) => a.value === b.value}
      onValueChange={(next: Item[]) => onChange(next.map((item) => item.value).join(","))}
      onInputValueChange={(_, details) => details.isItemPress && details.cancel()}
    >
      <ComboboxTrigger
        render={
          <Button
            variant={ticked.length ? "secondary" : "outline"}
            className="max-w-56 min-w-28 shrink-0"
          />
        }
        aria-label="Filter by your tags"
        title={summary}
      >
        <Tag data-icon="inline-start" className="max-xl:hidden" />
        <span className="truncate">{summary}</span>
      </ComboboxTrigger>
      <WideComboboxContent>
        <div className="flex items-center gap-1 p-1">
          <ComboboxInput showTrigger={false} placeholder="Type to filter tags" />
          <Button variant="ghost" size="sm" onClick={() => onChange("")}>
            Clear
          </Button>
        </div>
        <p className="px-2 pb-1 text-xs text-muted-foreground">Results have every ticked tag.</p>
        <ComboboxEmpty>No tags match.</ComboboxEmpty>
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
