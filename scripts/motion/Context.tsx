import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Pin, Undo2 } from "lucide-react";
import { FilterSelect } from "@/FilterSelect";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ThemeProvider } from "@/components/soleone/theme";
import { themeOptions } from "virtual:theme-options";
import "./index.css";

const requests = {
  Prop: "A sidearm in its holster, shown alone without its owner.",
  Character: "A sentry returning from a long patrol.",
  Sound: "One close recording of the sidearm being drawn. No music or voices.",
  Motion: "Beckon someone closer twice with the right hand",
};
type Medium = keyof typeof requests;
const media = Object.keys(requests) as Medium[];
const worlds = {
  Breakwater: {
    Prop: "A coastal fortress, blackened steel and salt-stained leather.",
    Character: "Wind-battered coastal fortress, layered waxed canvas and aged brass.",
    Sound: "Leather sliding on salt-worn steel in a stone guardhouse.",
    Motion: "standing on a windblown pier",
  },
  Relay: {
    Prop: "An orbital salvage station, sealed polymer casing and a magnetic latch.",
    Character: "Orbital salvage crew, patched pressure suit and rubberized fasteners.",
    Sound: "A magnetic catch releases with a click inside a metal airlock.",
    Motion: "standing on the deck of a salvage station",
  },
};
const people = {
  "The Veteran": {
    Prop: "Well maintained, with a padded lining to prevent rattling.",
    Character: "Broad shoulders, weathered face, practical kit with no ornament.",
    Sound: "A controlled, muted draw with almost no rattle.",
    Motion: "with a quiet shoulder turn and both feet planted",
  },
  "The Recruit": {
    Prop: "Factory finish, oversized grip and a bright training tag.",
    Character: "Young adult with immaculate gear and an uneasy expression.",
    Sound: "A hesitant tug, a brief snag and a sharp release.",
    Motion: "with a hesitant pause and a small shift of weight",
  },
};

function useLayer(initial: Record<string, typeof requests>, label: string, medium: Medium) {
  const [notes, setNotes] = useState(initial);
  const [name, choose] = useState(Object.keys(initial)[0]);
  const [enabled, include] = useState(true);
  const current = notes[name];
  const text = current?.[medium] ?? "";
  const applied = enabled && text.trim() !== "";
  return {
    text: applied ? text.trim() : "",
    name: applied ? name : "",
    selector: (
      <FilterSelect
        label={label}
        value={name}
        onChange={choose}
        items={[
          ...Object.keys(initial).map((value) => ({ value, label: value })),
          { value: "none", label: `No ${label.toLowerCase()}` },
        ]}
      />
    ),
    editor: current && (
      <section className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={label} className="font-medium">
            {name}
          </label>
          <Switch
            checked={enabled}
            onCheckedChange={include}
            aria-label={`Include ${label.toLowerCase()}`}
          />
        </div>
        <Textarea
          id={label}
          rows={3}
          disabled={!enabled}
          value={text}
          onChange={(e) => setNotes({ ...notes, [name]: { ...current, [medium]: e.target.value } })}
        />
      </section>
    ),
  };
}

type Snapshot = { medium: Medium; context: string; request: string; direction: string };
function Preview() {
  const [medium, select] = useState<Medium>("Prop");
  const [prompts, change] = useState(requests);
  const [pin, keep] = useState<Snapshot>();
  const [edits, revise] = useState<Record<string, string>>({});
  const project = useLayer(worlds, "Project", medium);
  const persona = useLayer(people, "Persona", medium);
  const request = prompts[medium];
  const context = [project.name, persona.name].filter(Boolean).join(" · ") || "Request only";
  const cues = [project.text, persona.text].filter(Boolean);
  const composed = !cues.length
    ? request
    : medium === "Motion"
      ? [request.trim().replace(/\.$/, ""), ...cues].join(", ")
      : [request.trim(), ...cues].join(" ");
  const id = JSON.stringify([medium, context, request, ...cues]);
  const direction = edits[id] ?? composed;
  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 text-sm sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <h1 className="text-xl font-semibold tracking-tight">Generation preview</h1>
        <div className="flex flex-wrap gap-2">
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Project</span>
            {project.selector}
          </div>
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Persona</span>
            {persona.selector}
          </div>
        </div>
      </header>
      <p className="text-muted-foreground">
        Pin a direction, then switch projects. This demo combines sample notes locally. It doesn’t
        run models or save files.
      </p>
      <Tabs value={medium} onValueChange={(value) => select(value as Medium)}>
        <TabsList>
          {media.map((m) => (
            <TabsTrigger key={m} value={m}>
              {m}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div className="grid gap-7 md:grid-cols-2">
        <div className="space-y-5">
          <section className="grid gap-2">
            <label className="font-medium" htmlFor="request">
              Your request
            </label>
            <Textarea
              id="request"
              rows={3}
              value={request}
              onChange={(e) => change({ ...prompts, [medium]: e.target.value })}
            />
          </section>
          <section className="space-y-4 border-t pt-4">
            <p className="text-muted-foreground">
              {medium} notes · Edit a sample or switch it off.
            </p>
            {project.editor}
            {persona.editor}
            {!project.editor && !persona.editor && (
              <p>No context selected. Only your request will be used.</p>
            )}
          </section>
        </div>
        <div className="space-y-6">
          <section className="grid gap-2">
            <label htmlFor="direction" className="font-medium">
              {medium} direction
            </label>
            <Textarea
              key={id}
              id="direction"
              rows={6}
              value={direction}
              onChange={(e) => revise({ ...edits, [id]: e.target.value })}
            />
            <p className="text-muted-foreground">
              Edits here apply only to this request and context.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                disabled={!request.trim() || !direction.trim()}
                onClick={() => keep({ medium, context, request, direction })}
              >
                <Pin />
                {pin ? "Replace pin" : "Pin for comparison"}
              </Button>
              {direction !== composed && (
                <Button variant="outline" onClick={() => revise({ ...edits, [id]: composed })}>
                  <Undo2 />
                  Undo edit
                </Button>
              )}
            </div>
          </section>
          {pin && (
            <section
              className="space-y-2 border-t pt-4 wrap-anywhere"
              aria-label="Pinned direction"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-medium">Pinned {pin.medium.toLowerCase()}</h2>
                <Button variant="ghost" size="sm" onClick={() => keep(undefined)}>
                  Unpin
                </Button>
              </div>
              <p className="text-muted-foreground">{pin.context}</p>
              <p className="whitespace-pre-wrap">{pin.direction}</p>
              {pin.request !== request && (
                <p className="text-muted-foreground">Original request: {pin.request}</p>
              )}
            </section>
          )}
        </div>
      </div>
      <footer className="flex items-center justify-between gap-3 border-t pt-3 text-muted-foreground">
        <span>Sample changes last until you reload.</span>
        <Button variant="outline" onClick={() => location.reload()}>
          Reset samples
        </Button>
      </footer>
    </main>
  );
}
document.title = "Projects and Personas";
createRoot(document.getElementById("root")!).render(
  <ThemeProvider themes={themeOptions} storageKey="motion-preview">
    <Preview />
  </ThemeProvider>,
);
