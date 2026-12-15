import { Download, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { type GenerationModel, type MeshSnapshot, changeModel } from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { AnchoredDialogContent } from "@/components/variants/dialog";

/** Which models the forms offer, and downloading more of them. */
export function ModelsDialog({
  models,
  refresh,
}: {
  models: MeshSnapshot["models"];
  refresh: () => Promise<void>;
}) {
  const [error, setError] = useState("");
  const act = (action: Parameters<typeof changeModel>[0], id: string) => {
    setError("");
    void changeModel(action, id)
      .catch((problem: Error) => setError(problem.message))
      .then(refresh);
  };
  const installing = [...models.image, ...models.mesh].some(({ progress }) => progress);
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        {installing && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
        Models
      </DialogTrigger>
      <AnchoredDialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Models</DialogTitle>
          <DialogDescription>The ones that are on can be chosen for an asset.</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="wrap-anywhere text-sm text-destructive">
            {error}
          </p>
        )}
        {(
          [
            ["Pictures", models.image],
            ["Meshes", models.mesh],
          ] as const
        ).map(([title, group]) => (
          <section key={title}>
            <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
            <ul className="divide-y">
              {group.map((model) => (
                <ModelRow
                  key={model.id}
                  model={model}
                  last={model.on && group.filter(({ on }) => on).length === 1}
                  waiting={installing}
                  act={act}
                />
              ))}
            </ul>
          </section>
        ))}
      </AnchoredDialogContent>
    </Dialog>
  );
}

function ModelRow({
  model,
  last,
  waiting,
  act,
}: {
  model: GenerationModel;
  /** The only one left on, which has to stay. */
  last: boolean;
  /** Another one is being installed. */
  waiting: boolean;
  act: (action: Parameters<typeof changeModel>[0], id: string) => void;
}) {
  return (
    <li className="flex items-start gap-6 py-3 text-sm">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h4 className="font-medium">{model.label}</h4>
        <p className="text-muted-foreground">{model.note}</p>
        {model.url && (
          <p className="text-xs text-muted-foreground">
            <a
              href={model.url}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4 hover:text-foreground"
            >
              {model.license}
            </a>
            {!model.installed &&
              model.gated &&
              ". Accept it there and sign in with hf auth login before downloading."}
          </p>
        )}
        {model.progress && (
          <p role="status" className="flex items-center gap-2 tabular-nums">
            <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />
            {model.progress}
          </p>
        )}
        {model.error && (
          <p role="alert" className="line-clamp-6 wrap-anywhere text-destructive">
            {model.error}
          </p>
        )}
      </div>
      {model.installed ? (
        <Switch
          aria-label={model.label}
          checked={model.on}
          disabled={last}
          onCheckedChange={(on) => act(on ? "on" : "off", model.id)}
        />
      ) : model.progress ? (
        <Button variant="outline" size="sm" onClick={() => act("cancel", model.id)}>
          Cancel
        </Button>
      ) : model.gigabytes ? (
        <Button
          variant="outline"
          size="sm"
          disabled={waiting}
          onClick={() => act("install", model.id)}
        >
          <Download aria-hidden />
          {model.gigabytes} GB
        </Button>
      ) : (
        <span className="text-muted-foreground">Not set up</span>
      )}
    </li>
  );
}
