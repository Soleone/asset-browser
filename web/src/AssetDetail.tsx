import { useState } from "react";
import { type Asset } from "@/api";
import { Thumb } from "@/Thumb";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

type Props = {
  asset: Asset | null;
  packTitle: (pack: string) => string;
  list: string;
  picked: boolean;
  onTogglePick: (asset: Asset) => void;
  onTag: (tag: string) => void;
  onClose: () => void;
};

export function AssetDetail({
  asset,
  packTitle,
  list,
  picked,
  onTogglePick,
  onTag,
  onClose,
}: Props) {
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  return (
    <Sheet open={asset !== null} onOpenChange={(open) => open || onClose()}>
      <SheetContent className="overflow-y-auto">
        {asset && (
          <>
            <SheetHeader>
              <SheetTitle className="break-all">{asset.name}</SheetTitle>
              <SheetDescription>{asset.caption || "No caption yet."}</SheetDescription>
            </SheetHeader>
            <div className="flex flex-col gap-4 px-4 pb-6">
              <div className="overflow-hidden rounded-lg">
                <Thumb asset={asset} />
              </div>
              <div className="flex gap-2">
                <Button
                  variant={picked ? "secondary" : "default"}
                  onClick={() => onTogglePick(asset)}
                >
                  {picked ? `Remove from "${list}"` : `Add to "${list}"`}
                </Button>
                <Button
                  variant="outline"
                  onClick={async () => {
                    await navigator.clipboard.writeText(asset.path);
                    setCopiedPath(asset.path);
                  }}
                >
                  {copiedPath === asset.path ? "Copied" : "Copy path"}
                </Button>
              </div>
              {asset.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {asset.tags.map((tag) => (
                    <Badge
                      key={tag}
                      variant="outline"
                      render={<button type="button" onClick={() => onTag(tag)} />}
                    >
                      {tag}
                    </Badge>
                  ))}
                </div>
              )}
              <code className="rounded-md bg-muted p-2 text-xs break-all">{asset.path}</code>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                {facts(asset, packTitle).map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="break-all">{value}</dd>
                  </div>
                ))}
              </dl>
              {asset.metadata.fabUrl && (
                <Button
                  variant="link"
                  className="self-start"
                  render={<a href={asset.metadata.fabUrl} target="_blank" rel="noreferrer" />}
                >
                  Open on Fab
                </Button>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function facts(asset: Asset, packTitle: (pack: string) => string) {
  const m = asset.metadata;
  const rows: [string, string | null | undefined][] = [
    ["Kind", asset.kind],
    ["Pack", packTitle(asset.pack)],
    ["Triangles", m.Triangles],
    ["Vertices", m.Vertices],
    ["Engine", m.fabEngineVersion],
    ["Labeled by", asset.analyzer],
  ];
  return rows.filter((row): row is [string, string] => Boolean(row[1]));
}
