import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Looking, SettingList, SettingRow } from "@/SettingRows";
import { type UseSetup, agentSettings, readSpec } from "@/setup";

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
          key={`${agent.id} ${small?.model} ${smart?.model}`}
          small={small?.agent === agent.id ? small.model : agent.small}
          smart={smart?.agent === agent.id ? smart.model : agent.smart}
          example={agent.small ? undefined : "openrouter/vendor/model"}
          saved={small?.agent === agent.id}
          saving={saving}
          onSave={(fast, clever) => void save(agentSettings(agent.id, fast, clever, settings))}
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

function AgentModels({
  small,
  smart,
  example,
  saved,
  saving,
  onSave,
}: {
  small: string;
  smart: string;
  example?: string;
  /** Whether these are the ones in use. */
  saved: boolean;
  saving: boolean;
  onSave: (small: string, smart: string) => void;
}) {
  const [fast, setFast] = useState(small);
  const [clever, setClever] = useState(smart);
  const changed = !saved || fast.trim() !== small || clever.trim() !== smart;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(fast.trim(), clever.trim());
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <ModelInput
          label="Fast model"
          note="For the many small jobs, such as describing pictures"
          placeholder={example}
          value={fast}
          onChange={setFast}
        />
        <ModelInput
          label="Smart model"
          note="For plans and decisions"
          placeholder={example}
          value={clever}
          onChange={setClever}
        />
      </div>
      {changed && (
        <Button
          type="submit"
          size="sm"
          className="self-start"
          disabled={saving || !fast.trim() || !clever.trim()}
        >
          Use these models
        </Button>
      )}
    </form>
  );
}

function ModelInput({
  label,
  note,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  note: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      <Input
        required
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="text-muted-foreground">{note}</span>
    </label>
  );
}
