import { describe, expect, test } from "vite-plus/test";
import {
  approved,
  directionError,
  directorPrompt,
  emptyLibrary,
  removeBrief,
  resolveDirection,
  saveBrief,
  setActive,
} from "@/direction";

describe("generate.direction", () => {
  test("generate.direction: switching projects keeps the active persona including None", () => {
    let lib = emptyLibrary();
    lib = {
      ...lib,
      Project: saveBrief(lib.Project, {
        id: "fort",
        revision: 0,
        name: "Breakwater",
        general: "Coastal fortress",
        cues: { Character: "Waxed canvas and tarnished brass." },
      }),
    };
    lib = {
      ...lib,
      Project: saveBrief(lib.Project, {
        id: "station",
        revision: 0,
        name: "Relay",
        general: "Orbital salvage station",
        cues: { Character: "Patched pressure suit." },
      }),
    };
    // Persona is None (""); switching project must keep it None.
    expect(setActive(lib, "Project", "fort").Persona.active).toBe("");

    // Select a persona, then switch project: persona stays active.
    lib = {
      ...lib,
      Persona: saveBrief(lib.Persona, {
        id: "vet",
        revision: 0,
        name: "The Veteran",
        general: "Restrained",
        cues: { Character: "Weathered face." },
      }),
    };
    const switched = setActive(lib, "Project", "fort");
    expect(switched.Project.active).toBe("fort");
    expect(switched.Persona.active).toBe("vet");

    // Set persona back to None, switch project again: still None.
    const cleared = setActive(switched, "Persona", "");
    expect(setActive(cleared, "Project", "station").Persona.active).toBe("");
  });

  test("generate.direction: exclusions, one-off overrides, deletion and motion validation", () => {
    let lib = emptyLibrary();
    lib = {
      ...lib,
      Project: saveBrief(lib.Project, {
        id: "fort",
        revision: 0,
        name: "Breakwater",
        general: "Coastal fortress",
        cues: { Sound: "Stone reflections.", Motion: "balancing against sea wind" },
      }),
      Persona: saveBrief(lib.Persona, {
        id: "vet",
        revision: 0,
        name: "The Veteran",
        general: "Restrained",
        cues: { Sound: "Muted handling.", Motion: "steady gestures" },
      }),
    };

    const full = resolveDirection(lib, "Sound", "Draw sidearm.", []);
    expect(full.effective).toBe("Draw sidearm.\nStone reflections.\nMuted handling.");
    expect(approved(full).layers).toEqual([
      { layer: "Project", id: "fort", revision: 1 },
      { layer: "Persona", id: "vet", revision: 1 },
    ]);

    const noPersona = resolveDirection(lib, "Sound", "Draw sidearm.", ["Persona"]);
    expect(noPersona.effective).toBe("Draw sidearm.\nStone reflections.");

    const none = resolveDirection(lib, "Sound", "Draw sidearm.", ["Project", "Persona"]);
    expect(none.effective).toBe("Draw sidearm.");

    const overridden = approved({ ...full, override: "Loud rattling draw." });
    expect(overridden.overridden).toBe(true);
    expect(overridden.effective).toBe("Loud rattling draw.");
    expect(overridden.raw).toBe("Draw sidearm.");

    // Motion enforces one sentence.
    const badMotion = resolveDirection(lib, "Motion", "Walk forward.", []);
    expect(directionError({ ...badMotion, effective: "Walk forward. Turn around." })).toMatch(
      /one sentence/,
    );

    // Director prompt sends only medium, raw and layer notes (never display names or IDs).
    const prompt = directorPrompt(full);
    expect(prompt).toContain("Stone reflections.");
    expect(prompt).not.toContain("Breakwater");
    expect(prompt).not.toContain("The Veteran");

    // Deleting a brief clears active and does not reattach by name.
    const removed = removeBrief(lib.Persona, "vet");
    expect(removed.active).toBe("");
    expect(removed.records).toHaveLength(0);
  });
});
