import { useEffect, useState } from "react";
import { loadAgentModels } from "@/api";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectGroup, SelectItem, SelectValue } from "@/components/ui/select";
import { WideComboboxContent } from "@/components/variants/combobox";
import { AnchoredSelectContent, FixedSelectTrigger } from "@/components/variants/select";
import { Looking, SettingList, SettingRow, SetupProblem } from "@/SettingRows";
import { type UseSetup, agentSettings, effortOf, readSpec } from "@/setup";

const NOBODY = "nobody";

/** Who describes assets and checks what was made, and with which two models. */
export function AgentChoice({
  setup: { setup, computer, saving, look, save },
}: {
  setup: UseSetup;
}) {
  const [picked, setPicked] = useState<string>();
  if (!setup || !computer) return <Looking>Looking for agents</Looking>;
  const { settings } = setup;
  const small = readSpec(settings.llms?.small?.[0] ?? settings.vision?.[0]);
  const smart = readSpec(settings.llms?.smart?.[0]);
  const chosen = picked ?? small?.agent ?? NOBODY;
  const agent = computer.agents.find(({ id }) => id === chosen);
  const choose = (id: string) => {
    setPicked(id);
    const next = computer.agents.find((entry) => entry.id === id);
    // Pi reaches many providers, so there the models have to be named first.
    if (!next) void save({ vision: null, llms: null });
    else if (next.small) void save(agentSettings(id, next.small, next.smart, settings));
  };
  const lanes = [...new Set(settings.vision?.map((spec) => readSpec(spec)?.agent))];
  return (
    <div className="flex flex-col gap-4">
      <RadioGroup
        aria-label="Agent"
        value={chosen}
        disabled={saving}
        onValueChange={(value) => choose(value as string)}
      >
        <SettingList>
          {computer.agents.map(({ id, label, installed, ready, problem, url }) => (
            <SettingRow
              key={id}
              title={<label htmlFor={`agent-${id}`}>{label}</label>}
              action={
                ready || chosen === id ? (
                  <RadioGroupItem id={`agent-${id}`} value={id} />
                ) : (
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-4"
                  >
                    {installed ? "How to sign in" : "Get it"}
                  </a>
                )
              }
            >
              {ready ? "Installed and signed in" : problem}
            </SettingRow>
          ))}
          <SettingRow
            title={<label htmlFor="agent-nobody">Nobody for now</label>}
            action={<RadioGroupItem id="agent-nobody" value={NOBODY} />}
          >
            Nothing is sent. Search uses the file names.
          </SettingRow>
        </SettingList>
      </RadioGroup>
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <Button variant="outline" size="sm" onClick={() => void look(true)}>
          Look again
        </Button>
        {computer.agents.some(({ ready }) => !ready) &&
          "Installed one just now? It can take a restart of Supplydrop to find it."}
      </div>
      {agent && (
        <AgentModels
          key={agent.id}
          agent={agent.id}
          small={small?.agent === agent.id ? small : { model: agent.small, effort: "medium" }}
          smart={smart?.agent === agent.id ? smart : { model: agent.smart, effort: "medium" }}
          saving={saving}
          onSave={(fast, clever) =>
            void save(
              agentSettings(agent.id, fast.model, clever.model, settings, {
                small: fast.effort,
                smart: clever.effort,
              }),
            )
          }
        />
      )}
      {lanes.length > 1 && (
        <p className="text-sm text-muted-foreground">
          The settings file shares descriptions between {lanes.join(" and ")}. Choosing here
          replaces that with one agent.
        </p>
      )}
    </div>
  );
}

type Choice = { model: string; effort: string };
type Model = { id: string; label: string; efforts: string[] };

const EFFORTS: Record<string, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Maximum",
};

// An agent takes seconds to list its models, and they don't change while the page is open.
const listed = new Map<string, Promise<Model[]>>();
function modelsOf(agent: string) {
  const known = listed.get(agent) ?? loadAgentModels(agent).then(({ models }) => models);
  listed.set(agent, known);
  known.catch(() => listed.delete(agent));
  return known;
}

function AgentModels({
  agent,
  small,
  smart,
  saving,
  onSave,
}: {
  agent: string;
  small: Choice;
  smart: Choice;
  saving: boolean;
  onSave: (small: Choice, smart: Choice) => void;
}) {
  const [models, setModels] = useState<Model[]>();
  const [problem, setProblem] = useState("");
  const [picked, setPicked] = useState({ small, smart });
  useEffect(() => {
    // Saving opens the server anew, which would cut the question off.
    if (saving) return;
    let current = true;
    modelsOf(agent).then(
      (found) => {
        if (!current) return;
        setModels(found);
        setProblem("");
      },
      (error: Error) => current && setProblem(error.message),
    );
    return () => {
      current = false;
    };
  }, [agent, saving]);
  const pick = (change: Partial<typeof picked>) => {
    const next = { ...picked, ...change };
    setPicked(next);
    // Pi has no usual models, so both have to be picked before there is anything to save.
    if (next.small.model && next.smart.model) onSave(next.small, next.smart);
  };
  if (problem)
    return <SetupProblem>{`Could not ask which models there are. ${problem}`}</SetupProblem>;
  if (!models) return <Looking>Asking which models there are</Looking>;
  const thinks = [picked.small, picked.smart].some(({ model }) => effortsOf(models, model).length);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <ModelPicker
          label="Fast model"
          note="For the many small jobs, such as describing pictures"
          models={models}
          value={picked.small}
          disabled={saving}
          onChange={(choice) => pick({ small: choice })}
        />
        <ModelPicker
          label="Smart model"
          note="For plans and decisions"
          models={models}
          value={picked.smart}
          disabled={saving}
          onChange={(choice) => pick({ smart: choice })}
        />
      </div>
      {thinks && (
        <p className="text-sm text-muted-foreground">
          Higher effort takes longer and uses more of your plan. For the fast model that adds up
          with every asset it describes.
        </p>
      )}
    </div>
  );
}

const effortsOf = (models: Model[], id: string) =>
  models.find((model) => model.id === id)?.efforts ?? [];

function ModelPicker({
  label,
  note,
  models,
  value: { model, effort },
  disabled,
  onChange,
}: {
  label: string;
  note: string;
  models: Model[];
  value: Choice;
  disabled: boolean;
  onChange: (choice: Choice) => void;
}) {
  const chosen = models.find(({ id }) => id === model);
  const efforts = effortsOf(models, model).map((level) => ({
    value: level,
    label: EFFORTS[level] ?? level,
  }));
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <div className="flex gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="font-medium">{label}</span>
          <Combobox
            items={models}
            value={chosen ?? null}
            isItemEqualToValue={(a: Model, b: Model) => a.id === b.id}
            onValueChange={(next: Model | null) =>
              next && onChange({ model: next.id, effort: effortOf(next.efforts, effort) })
            }
          >
            <ComboboxTrigger
              render={<Button variant="outline" className="justify-between" />}
              aria-label={label}
              disabled={disabled}
            >
              {/* The settings file can name one the agent doesn't list. */}
              <span className="truncate">{chosen?.label ?? (model || "Choose a model")}</span>
            </ComboboxTrigger>
            <WideComboboxContent>
              <ComboboxInput showTrigger={false} placeholder="Type to filter models" />
              <ComboboxEmpty>No models match.</ComboboxEmpty>
              <ComboboxList>
                {(item: Model) => (
                  <ComboboxItem key={item.id} value={item}>
                    <span className="wrap-anywhere">{item.label}</span>
                  </ComboboxItem>
                )}
              </ComboboxList>
            </WideComboboxContent>
          </Combobox>
        </div>
        {efforts.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">Effort</span>
            <Select
              items={efforts}
              value={effort}
              disabled={disabled}
              onValueChange={(next) => next && onChange({ model, effort: next })}
            >
              <FixedSelectTrigger
                aria-label={`Effort of the ${label.toLowerCase()}`}
                className="w-32"
              >
                <SelectValue />
              </FixedSelectTrigger>
              <AnchoredSelectContent>
                <SelectGroup>
                  {efforts.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </AnchoredSelectContent>
            </Select>
          </div>
        )}
      </div>
      <span className="text-muted-foreground">{note}</span>
    </div>
  );
}
