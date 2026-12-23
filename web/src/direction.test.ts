import { describe, expect, test } from "vite-plus/test";
import type { Projects } from "@/api";
import {
  approved,
  directionError,
  directorPrompt,
  emptyLibrary,
  projectBriefs,
  removeBrief,
  resolveDirection,
  saveBrief,
} from "@/direction";

describe("generate.direction", () => {
  test("generate.direction: a listed project without notes changes nothing until it has some", () => {
    const game = { name: "SoulsLoop", file: "/games/SoulsLoop.uproject", engine: "5.9" };
    const directed = (projects: Projects["projects"]) =>
      resolveDirection(
        { ...emptyLibrary(), Project: projectBriefs(projects, "SoulsLoop") },
        "Prop",
        "A lantern",
        [],
      );
    expect(directed([game]).effective).toBe("A lantern");

    const brief = { revision: 2, general: "Drowned ruins", cues: { Sound: "Dripping stone" } };
    const noted = directed([{ ...game, brief }]);
    expect(noted.effective).toBe("A lantern\nGame: Drowned ruins");
    expect(approved(noted).layers).toEqual([{ layer: "Project", id: "SoulsLoop", revision: 2 }]);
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
    expect(full.effective).toBe(
      "Draw sidearm.\nGame: Stone reflections.\nCharacter: Muted handling.",
    );
    expect(approved(full).layers).toEqual([
      { layer: "Project", id: "fort", revision: 1 },
      { layer: "Persona", id: "vet", revision: 1 },
    ]);

    const noPersona = resolveDirection(lib, "Sound", "Draw sidearm.", ["Persona"]);
    expect(noPersona.effective).toBe("Draw sidearm.\nGame: Stone reflections.");

    const none = resolveDirection(lib, "Sound", "Draw sidearm.", ["Project", "Persona"]);
    expect(none.effective).toBe("Draw sidearm.");

    const overridden = approved({ ...full, override: "Loud rattling draw." });
    expect(overridden.overridden).toBe(true);
    expect(overridden.effective).toBe("Loud rattling draw.");
    expect(overridden.raw).toBe("Draw sidearm.");

    // Motion enforces one sentence, so its notes carry no labels.
    expect(resolveDirection(lib, "Motion", "Walk forward.", []).effective).toBe(
      "Walk forward, balancing against sea wind, steady gestures",
    );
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
