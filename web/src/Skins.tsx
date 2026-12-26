import { cn } from "cn";
import { Plus } from "lucide-react";
import { useState } from "react";
import { type Asset, type Draft, type GeneratedMesh, assetKey, createSkin } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Thumb } from "@/Thumb";

/** Every look of a generated mesh to switch between, and the start of another one. */
export function Skins({
  asset,
  skins,
  onOpen,
  onCreated,
  className,
}: {
  asset: Asset;
  /** Empty while the mesh has only one look. */
  skins: Asset[];
  onOpen: (asset: Asset) => void;
  onCreated: (draft: Draft) => void;
  className?: string;
}) {
  const [look, setLook] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const create = async () => {
    setSending(true);
    setError("");
    try {
      onCreated((await createSkin(asset, look ?? "")).draft);
    } catch (problem) {
      setError((problem as Error).message);
      setSending(false);
    }
  };
  return (
    <section className={cn("flex min-w-0 flex-col gap-3 rounded-lg border p-3", className)}>
      <h3 className="text-xs font-medium text-muted-foreground">Skins</h3>
      {skins.length > 0 && (
        <ul className="grid grid-cols-3 gap-2">
          {skins.map((skin) => (
            <li key={assetKey(skin)} className="min-w-0">
              <button
                type="button"
                aria-current={assetKey(skin) === assetKey(asset) || undefined}
                onClick={() => onOpen(skin)}
                className="group flex w-full flex-col gap-1 text-left text-xs outline-none"
              >
                <span className="overflow-hidden rounded-md ring-1 ring-transparent transition-shadow group-hover:ring-ring group-focus-visible:ring-3 group-focus-visible:ring-ring group-aria-[current]:ring-2 group-aria-[current]:ring-primary">
                  <Thumb asset={skin} />
                </span>
                <span className="line-clamp-2 text-muted-foreground group-aria-[current]:text-foreground">
                  {(skin.metadata.generated as GeneratedMesh).skinOf?.look ?? "Original"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {look === null ? (
        <Button variant="outline" size="sm" className="self-start" onClick={() => setLook("")}>
          <Plus data-icon="inline-start" />
          New skin
        </Button>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <Input
            autoFocus
            required
            maxLength={500}
            aria-label="How the new skin looks"
            placeholder="Polished gold with light wear"
            value={look}
            disabled={sending}
            // The dialog steps through assets with the arrow keys.
            onKeyDown={(event) => event.stopPropagation()}
            onChange={(event) => setLook(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            The shape stays. Only colors and materials change.
          </p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={sending || !look.trim()}>
              Draw it
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={sending}
              onClick={() => setLook(null)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
