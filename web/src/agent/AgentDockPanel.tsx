import type { AgentEngine, AgentSettings, AgentState } from "@soleone/agent-host/client";
import { useState } from "react";
import type { MeshSnapshot } from "@/api";
import { GenerationCard, type Proposal } from "@/agent/GenerationCard";
import { assetReferences, panelMessages } from "@/agent/messages";
import { AgentModelFields, AgentPanel } from "@/components/soleone/agent";
import type { Library } from "@/direction";

/** Leaves the choice to the agent's own settings. */
const DEFAULT = "default";
const AUTO = "auto";

const suggestions = [
  "What do I have that fits a flooded crypt?",
  "Tell me about the assets I selected",
  "Put matching wooden props for my selection in a new list",
  "Suggest three props my selection is missing, to generate",
];

/** Lazy-loaded body of AgentDock so react-markdown, remark-gfm and message parsing stay out of the initial bundle. */
export default function AgentDockPanel({
  state,
  engines,
  failure,
  library,
  meshes,
  label,
  onOpenAsset,
  onSend,
  onStop,
  onConfigure,
  onGenerating,
  onShowGenerated,
}: {
  state: AgentState;
  engines: AgentEngine[];
  failure?: string;
  library: Library;
  meshes: MeshSnapshot | null;
  label: (name: string) => string;
  onOpenAsset: (pack: string, path: string) => void;
  onSend: (text: string, images: { data: string; mimeType: string }[]) => Promise<boolean>;
  onStop: () => void;
  onConfigure: (settings: AgentSettings) => void;
  onGenerating: (item: Proposal) => void;
  onShowGenerated: (item: Proposal) => void;
}) {
  const [prompt, setPrompt] = useState("");
  return (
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
        <ModelPicker engines={engines} settings={state.settings} onChange={onConfigure} />
      }
      error={failure ?? state.error}
      placeholder="Ask about your assets…"
      emptyTitle="Ask about your assets"
      emptyDescription="It can search the catalog, see what you have selected, change your tags and lists, and propose assets for you to generate."
      suggestions={suggestions}
      onSend={onSend}
      onStop={onStop}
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
