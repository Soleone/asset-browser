export const requests = {
  Prop: "A single sidearm in its holster, without the owner.",
  Character: "A sentry coming back from patrol.",
  Sound: "One close recording of a sidearm being drawn, no voices.",
  Motion: "Beckon someone closer twice with the right hand",
};
export type Medium = keyof typeof requests;
export type Brief = {
  id: string;
  revision: number;
  name: string;
  general: string;
  cues: Partial<Record<Medium, string>>;
};
export type Layer = "Project" | "Persona";
export type Library = Record<Layer, { active: string; records: Brief[] }>;
export const samples: Library = {
  Project: {
    active: "fort",
    records: [
      {
        id: "fort",
        revision: 1,
        name: "Breakwater",
        general: "A windswept coastal fortress",
        cues: {
          Prop: "Salt-stained leather and blackened steel.",
          Character: "Waxed canvas and tarnished brass.",
          Sound: "Short, diffuse reflections from stone guardhouse walls.",
          Motion: "balancing against the sea wind",
        },
      },
      {
        id: "station",
        revision: 1,
        name: "Relay",
        general: "An orbital salvage station",
        cues: {
          Prop: "Sealed polymer and brushed alloy.",
          Character: "Patched pressure suit with rubberized fasteners.",
          Sound: "Tight metallic reflections in a pressurized station.",
          Motion: "on the deck of a salvage station",
        },
      },
    ],
  },
  Persona: {
    active: "veteran",
    records: [
      {
        id: "veteran",
        revision: 1,
        name: "The Veteran",
        general: "Restrained, practical and meticulous",
        cues: {
          Prop: "Well maintained with padded contact surfaces where needed.",
          Character: "Weathered face, broad shoulders and practical kit.",
          Sound: "Controlled, muted handling with almost no rattle.",
          Motion: "with restrained shoulder movement and steady, economical gestures",
        },
      },
      {
        id: "recruit",
        revision: 1,
        name: "The Recruit",
        general: "Eager but inexperienced",
        cues: {
          Prop: "Factory finish with a bright training tag.",
          Character: "Young adult with immaculate gear and an uneasy expression.",
          Sound: "Uneven timing and nervous, abrupt accents.",
          Motion: "with a small shift of weight",
        },
      },
    ],
  },
};

export function selected(group: Library[Layer]) {
  return group.records.find((record) => record.id === group.active);
}

export function saveBrief(group: Library[Layer], draft: Brief) {
  const name = draft.name.trim();
  if (!name) throw Error("Enter a name.");
  if (group.records.some((r) => r.id !== draft.id && r.name.toLowerCase() === name.toLowerCase()))
    throw Error("Choose a different name.");
  const record = { ...draft, name, revision: draft.revision + 1 };
  return {
    active: record.id,
    records: draft.revision
      ? group.records.map((r) => (r.id === record.id ? record : r))
      : [...group.records, record],
  };
}

// Only the chosen text and identity cross the snapshot boundary, never the whole record.
export function resolveDirection(library: Library, medium: Medium, raw: string, excluded: Layer[]) {
  const layers = (["Project", "Persona"] as const).flatMap((layer) => {
    const record = selected(library[layer]);
    if (!record || excluded.includes(layer)) return [];
    const { id, revision, name, general, cues } = record;
    const text = cues[medium]?.trim() || general.trim();
    return text ? [{ layer, id, revision, name, text }] : [];
  });
  const cues = layers.map((l) => l.text);
  const effective = !cues.length
    ? raw
    : medium === "Motion"
      ? [raw.trim().replace(/\.$/, ""), ...cues].join(", ")
      : [raw.trim(), ...cues].join("\n");
  return { medium, raw, layers, effective, resolver: "medium-note-1" };
}
export type Snapshot = ReturnType<typeof resolveDirection> & {
  override?: string;
  suggestion?: { agent: string; effective: string; use: Layer[] };
};
