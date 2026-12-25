import { agentClient, emptyAgent, type AgentEngine } from "@soleone/agent-host/client";
import { Suspense, lazy, useEffect, useEffectEvent, useState, type ReactNode } from "react";
import type { Asset, MeshSnapshot, TagCount } from "@/api";
import type { Proposal } from "@/agent/GenerationCard";
import { AgentSessionSwitcher } from "@/components/soleone/agent/agent-sessions";
import { AgentSidebar } from "@/components/soleone/agent/agent-sidebar";
import type { Library } from "@/direction";

const AgentDockPanel = lazy(() => import("@/agent/AgentDockPanel"));
const agent = agentClient("/api/agent/");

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
        <Suspense fallback={null}>
          <AgentDockPanel
            state={state}
            engines={engines}
            failure={failure}
            library={library}
            meshes={meshes}
            label={label}
            onOpenAsset={onOpenAsset}
            onSend={(text, images) => run(agent.prompt(text, images))}
            onStop={() => void run(agent.abort())}
            onConfigure={(settings) => void run(agent.configure(settings))}
            onGenerating={onGenerating}
            onShowGenerated={onShowGenerated}
          />
        </Suspense>
      }
    >
      {children}
    </AgentSidebar>
  );
}
