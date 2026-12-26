import { useId, useState } from "react";
import {
  type Computer,
  type GenerationModel,
  type MeshSnapshot,
  changeModel,
  signInToHuggingFace,
} from "@/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { FolderButton, Looking, SettingList, SettingRow, SetupProblem } from "@/SettingRows";
import { type UseSetup, gigabytes, useSetup } from "@/setup";

const sets = [
  {
    id: "things",
    title: "Pictures and 3D models",
    note: "Props, characters and creatures, from a description.",
    models: ["flux2", "trellis2"],
    memory: 24,
  },
  {
    id: "motion",
    title: "Motion",
    note: "Animations for people, from a description.",
    models: ["kimodo"],
    memory: 8,
  },
  {
    id: "sound",
    title: "Sounds",
    note: "Sound effects, from a description.",
    models: ["stable-audio"],
    memory: 12,
  },
];

/** Picking what to make instead of which models: it downloads what that takes, one after the other. */
export function ModelSetup({
  setup: { setup, computer, saving, error, save, attempt, look },
  models,
  refresh,
}: {
  setup: UseSetup;
  models: MeshSnapshot["models"];
  refresh: () => Promise<void>;
}) {
  const [chosen, setChosen] = useState<string[]>(["things"]);
  const [picked, setPicked] = useState<string>();
  const field = useId();
  if (!setup || !computer) return <Looking>Looking at the graphics card</Looking>;
  const all = Object.values(models).flat();
  const coming = all.filter(({ progress }) => progress);
  if (coming.length) return <Installing models={coming} refresh={refresh} />;

  const offers = sets.map((set) => {
    const parts = set.models.map((id) => all.find((model) => model.id === id));
    const missing = parts.filter((model) => !model?.installed);
    return {
      ...set,
      parts: parts.filter((model) => model !== undefined),
      missing: missing.filter((model) => model !== undefined),
      size: missing.reduce((sum, model) => sum + (model?.gigabytes ?? 0), 0),
      problem: !missing.length
        ? "Set up already."
        : missing.every((model) => model?.gigabytes)
          ? tooSmall(computer.card, set.memory)
          : "The app can only set this up on Windows.",
    };
  });
  const wanted = offers.filter(({ id, problem }) => chosen.includes(id) && !problem);
  const missing = wanted.flatMap((set) => set.missing);
  const size = wanted.reduce((sum, set) => sum + set.size, 0);
  const folder = picked ?? setup.settings.meshModels ?? computer.suggested.meshModels;
  const free = computer.drives.find(({ path }) => folder.startsWith(path))?.free;
  const licenses = missing.filter(({ gated }) => gated);
  const failed = all.filter((model) => model.error);

  const start = async () => {
    if (folder !== setup.settings.meshModels && !(await save({ meshModels: folder }))) return;
    await attempt(async () => {
      for (const { id } of missing) await changeModel("install", id);
    });
    await refresh();
  };
  return (
    <section className="flex max-w-2xl flex-col gap-4">
      <h2 className="text-lg font-semibold">What do you want to make?</h2>
      <SettingList>
        {offers.map(({ id, title, note, parts, size: gigabytesNeeded, problem }) => (
          <SettingRow
            key={id}
            title={<label htmlFor={`${field}-${id}`}>{title}</label>}
            action={
              <div className="flex items-center gap-3 tabular-nums">
                {!problem && `${gigabytesNeeded} GB`}
                <Checkbox
                  id={`${field}-${id}`}
                  checked={!problem && chosen.includes(id)}
                  disabled={Boolean(problem)}
                  onCheckedChange={(on) =>
                    setChosen(on ? [...chosen, id] : chosen.filter((entry) => entry !== id))
                  }
                />
              </div>
            }
          >
            <p>
              {note} {problem}
            </p>
            <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
              {parts.map((model) => (
                <li key={model.id}>
                  <a
                    href={model.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-foreground underline underline-offset-4"
                  >
                    {model.label}
                  </a>{" "}
                  {model.installed ? "is set up" : model.gigabytes && `${model.gigabytes} GB`}
                </li>
              ))}
            </ul>
          </SettingRow>
        ))}
      </SettingList>
      <SettingList>
        <SettingRow
          title="Keep the models in"
          action={<FolderButton name="Models folder" disabled={saving} onPick={setPicked} />}
        >
          <p>{folder}</p>
          {free !== undefined && <p>{gigabytes(free)} free. A fast drive loads them sooner.</p>}
        </SettingRow>
        {licenses.length > 0 && (
          <HuggingFace
            signedIn={computer.huggingFace}
            licenses={licenses}
            onSignIn={(token) =>
              attempt(async () => {
                await signInToHuggingFace(token);
                await look(true);
              })
            }
          />
        )}
      </SettingList>
      <SetupProblem>{error}</SetupProblem>
      {failed.map(({ id, label, error: problem }) => (
        <SetupProblem key={id}>
          {label}: {problem}
        </SetupProblem>
      ))}
      <Button
        size="lg"
        className="self-start"
        disabled={saving || !missing.length || (licenses.length > 0 && !computer.huggingFace)}
        onClick={() => void start()}
      >
        {saving
          ? "Starting…"
          : missing.length
            ? `Download ${size} GB and set up`
            : "Choose something to make"}
      </Button>
      {free !== undefined && size * 1e9 > free && (
        <p className="text-sm text-warning">
          That drive has less room than this needs. Choose another folder.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Everything runs on this computer. The sizes include Python and what else each model needs.
      </p>
    </section>
  );
}

const tooSmall = (card: Computer["card"], memory: number) =>
  !card
    ? "Needs an NVIDIA graphics card, and none was found."
    : card.gigabytes < memory
      ? `Needs a graphics card with ${memory} GB of memory. Yours has ${card.gigabytes} GB.`
      : "";

function Installing({
  models,
  refresh,
}: {
  models: GenerationModel[];
  refresh: () => Promise<void>;
}) {
  return (
    <section className="flex max-w-2xl flex-col gap-4">
      <h2 className="text-lg font-semibold">Setting up</h2>
      <SettingList>
        {models.map(({ id, label, progress }) => (
          <SettingRow
            key={id}
            title={label}
            action={
              <Button
                variant="outline"
                size="sm"
                aria-label={`Cancel ${label}`}
                onClick={() => void changeModel("cancel", id).then(refresh, refresh)}
              >
                Cancel
              </Button>
            }
          >
            <span role="status" className="tabular-nums">
              {progress}
            </span>
          </SettingRow>
        ))}
      </SettingList>
      <p className="text-sm text-muted-foreground">
        You can use the rest of the app meanwhile. Closing it stops the download, and starting it
        again goes on from there.
      </p>
    </section>
  );
}

/** Some models download only for people who accepted their license, and Hugging Face knows them by a token. */
export function HuggingFace({
  signedIn,
  licenses = [],
  onSignIn,
}: {
  signedIn: boolean;
  licenses?: GenerationModel[];
  onSignIn: (token: string) => Promise<unknown>;
}) {
  const [token, setToken] = useState("");
  return (
    <SettingRow title="Hugging Face account" status={signedIn ? "ready" : "todo"}>
      <div className="flex flex-col gap-2">
        {licenses.map(({ id, label, gated, gatedName }) => (
          <p key={id}>
            <a
              href={gated}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              {gatedName ? `Accept the ${gatedName} license` : `Accept the license for ${label}`}
            </a>
            {gatedName ? ` (used by ${label})` : ""} before downloading it.
          </p>
        ))}
        {signedIn ? (
          <p>Signed in.</p>
        ) : (
          <>
            <p>
              Free, and only needed for models with a license to accept.{" "}
              <a
                href="https://huggingface.co/settings/tokens/new?tokenType=read"
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                Make a token
              </a>{" "}
              that can read, and paste it here.
            </p>
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void onSignIn(token);
              }}
            >
              <Input
                type="password"
                autoComplete="off"
                aria-label="Hugging Face token"
                placeholder="hf_…"
                value={token}
                onChange={(event) => setToken(event.target.value)}
              />
              <Button type="submit" variant="outline" disabled={!token.trim()}>
                Sign in
              </Button>
            </form>
          </>
        )}
      </div>
    </SettingRow>
  );
}

/** In place of a form that has no model yet. */
export function SetUpModels({
  state,
  refresh,
}: {
  state: MeshSnapshot;
  refresh: () => Promise<void>;
}) {
  return <ModelSetup setup={useSetup()} models={state.models} refresh={refresh} />;
}
