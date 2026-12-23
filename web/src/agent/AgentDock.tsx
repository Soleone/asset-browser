import {
  agentClient,
  emptyAgent,
  type AgentEngine,
  type AgentSettings,
} from "@soleone/agent-host/client";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import type { Asset, MeshSnapshot, TagCount } from "@/api";
import { GenerationCard, type Proposal } from "@/agent/GenerationCard";
import { assetReferences, panelMessages } from "@/agent/messages";
import {
  AgentModelFields,
  AgentPanel,
  AgentSessionSwitcher,
  AgentSidebar,
} from "@/components/soleone/agent";
import type { Library } from "@/direction";

const agent = agentClient("/api/agent/");
/** Leaves the choice to the agent's own settings. */
const DEFAULT = "default";
const AUTO = "auto";

const suggestions = [
  "What do I have that fits a flooded crypt?",
  "Tell me about the assets I selected",
  "Put matching wooden props for my selection in a new list",
  "Suggest three props my selection is missing, to generate",
];

/** What the agent's tools in src/agent.js did that the page has to follow. */
export type AgentEvent =
  | {
      type: "tags";
      tags: TagCount[];
      results: Pick<Asset, "pack" | "path" | "userTags" | "labels" | "text">[];
    }
  | { type: "list"; list: string }
  | {
      type: "show";
      query: { q: string; kind: string; pack: string; tag: string; ids: string };
      list: string;
    };

/** The app with an agent docked beside it that can look through the catalog, organize it and propose what to generate. */
export function AgentDock({
  onOpenAsset,
  onEvent,
  library,
  meshes,
  onGenerating,
  onShowGenerated,
  children,
}: {
  onOpenAsset: (pack: string, path: string) => void;
  onEvent: (event: AgentEvent) => void;
  /** The project and persona notes a proposal starts with. */
  library: Library;
  meshes: MeshSnapshot | null;
  onGenerating: (item: Proposal) => void;
  onShowGenerated: (item: Proposal) => void;
  children: ReactNode;
}) {
  const [state, setState] = useState(emptyAgent);
  const [prompt, setPrompt] = useState("");
  const [engines, setEngines] = useState<AgentEngine[]>([]);
  const [failure, setFailure] = useState<string>();

  const heard = useEffectEvent(onEvent);
  useEffect(() => agent.watch(setState, (event) => heard(event)), []);
  useEffect(() => {
    // Without the list, the picker still shows what is in use.
    void agent.models().then(setEngines, () => {});
  }, []);

  async function run(change: Promise<unknown>) {
    try {
      await change;
      setFailure(undefined);
      return true;
    } catch (error) {
      setFailure((error as Error).message);
      return false;
    }
  }

  const label = (name: string) => engines.find((each) => each.agent === name)?.label ?? name;

  return (
    <AgentSidebar
      busy={state.busy}
      header={
        <AgentSessionSwitcher
          sessions={state.chats.map(({ id, title, lastActive, settings }) => ({
            id,
            title,
            lastActive,
            detail: label(settings.agent),
            busy: id === state.current && state.busy,
          }))}
          current={state.current ?? null}
          onSelect={(id) => void run(agent.open(id))}
          onNew={() => void run(agent.fresh())}
        />
      }
      agent={
        <AgentPanel
          messages={panelMessages(state.messages, state.busy)}
          prompt={prompt}
          onPromptChange={setPrompt}
          busy={state.busy}
          model={
            state.model ?? {
              name: `${label(state.settings.agent)} ${state.settings.model ?? ""}`.trim(),
              thinking: state.settings.effort ?? AUTO,
            }
          }
          modelPicker={
            <ModelPicker
              engines={engines}
              settings={state.settings}
              onChange={(settings) => void run(agent.configure(settings))}
            />
          }
          error={failure ?? state.error}
          placeholder="Ask about your assets…"
          emptyTitle="Ask about your assets"
          emptyDescription="It can search the catalog, see what you have selected, change your tags and lists, and propose assets for you to generate."
          suggestions={suggestions}
          onSend={(text, images) => run(agent.prompt(text, images))}
          onStop={() => void run(agent.abort())}
          acceptImages
          references={assetReferences(onOpenAsset)}
          renderTool={(tool) =>
            tool.name === "propose_generation" && tool.status === "complete" ? (
              <GenerationCard
                id={tool.id}
                items={tool.arguments!.items as Proposal[]}
                library={library}
                state={meshes}
                onStarted={onGenerating}
                onShow={onShowGenerated}
              />
            ) : undefined
          }
        />
      }
    >
      {children}
    </AgentSidebar>
  );
}

/** Both agents' models in one list, by "agent/model". */
function ModelPicker({
  engines,
  settings,
  onChange,
}: {
  engines: AgentEngine[];
  settings: AgentSettings;
  onChange: (settings: AgentSettings) => void;
}) {
  const models = engines.flatMap(({ agent: name, label, models, error }) =>
    error
      ? [
          {
            id: `${name}/${DEFAULT}`,
            label: `${label} (not available)`,
            thinkingLevels: [AUTO],
            thinking: AUTO,
            disabled: true,
          },
        ]
      : [{ id: DEFAULT, label: `${label} default`, efforts: [] as string[] }, ...models].map(
          (model) => ({
            id: `${name}/${model.id}`,
            label: model.label,
            thinkingLevels: [AUTO, ...model.efforts],
            thinking: AUTO,
          }),
        ),
  );
  return (
    <>
      <AgentModelFields
        models={models}
        model={`${settings.agent}/${settings.model ?? DEFAULT}`}
        thinking={settings.effort ?? AUTO}
        disabled={!engines.length}
        onChange={(id, effort) => {
          const slash = id.indexOf("/");
          const model = id.slice(slash + 1);
          onChange({
            agent: id.slice(0, slash),
            model: model === DEFAULT ? undefined : model,
            effort: effort === AUTO ? undefined : effort,
          });
        }}
      />
      <p className="text-xs text-muted-foreground">
        {engines.length
          ? "Applies from the next message. Switching between Claude and Pi starts a new chat."
          : "Asking Claude and Pi which models they have…"}
      </p>
    </>
  );
}
