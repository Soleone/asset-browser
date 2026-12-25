import { useCallback, useEffect, useState } from "react";
import {
  type Computer,
  type Setup,
  type SettingChanges,
  changeSettings,
  loadComputer,
  loadSetup,
} from "@/api";

export const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Most changed settings open the server anew. Returns once it is back, or at once when it waits for something running. */
export async function applySettings(changes: SettingChanges, every = 200): Promise<Setup> {
  const changed = await changeSettings(changes);
  if (!changed.reopens) return changed;
  const { startedAt } = changed;
  for (let silent = 0; silent < 100;) {
    await pause(every);
    try {
      const setup = await loadSetup();
      if (setup.startedAt !== startedAt || setup.waiting) return setup;
      silent = 0;
    } catch {
      silent++;
    }
  }
  throw new Error("Supplydrop didn't come back with the new settings. Start it again.");
}

export type Spec = { agent: string; model: string; effort: string };
export function readSpec(spec: string | undefined): Spec | undefined {
  const [, agent, model, effort] = /^(\w+):(.+):(\w+)$/.exec(spec ?? "") ?? [];
  return agent ? { agent, model, effort } : undefined;
}

/** The effort for a model that supports these: the one before, or else medium. */
export const effortOf = (efforts: string[], before: string) =>
  [before, "medium"].find((effort) => efforts.includes(effort)) ?? efforts[0] ?? "medium";

/** What one agent does everything with, keeping how hard it was told to think unless told anew. */
export function agentSettings(
  agent: string,
  small: string,
  smart: string,
  before: Setup["settings"],
  efforts: { small?: string; smart?: string } = {},
) {
  const spec = (model: string, old: string | undefined, effort: string | undefined) => {
    const last = readSpec(old);
    return `${agent}:${model}:${effort ?? (last?.agent === agent ? last.effort : "medium")}`;
  };
  const fast = spec(small, before.llms?.small?.[0] ?? before.vision?.[0], efforts.small);
  return {
    vision: [fast],
    llms: { small: [fast], smart: [spec(smart, before.llms?.smart?.[0], efforts.smart)] },
  };
}

// Looking the computer over takes seconds, so every view shares one look.
let looked: Promise<Computer> | undefined;

/** The settings, and what of this computer can be used. */
export function useSetup() {
  const [setup, setSetup] = useState<Setup>();
  const [computer, setComputer] = useState<Computer>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const look = useCallback(async (again = false) => {
    if (again) {
      looked = undefined;
      setComputer(undefined);
    }
    looked ??= loadComputer();
    try {
      setComputer(await looked);
    } catch (problem) {
      looked = undefined;
      setError((problem as Error).message);
    }
  }, []);
  useEffect(() => {
    loadSetup().then(setSetup, (problem: Error) => setError(problem.message));
    void look();
  }, [look]);
  /** Runs something that can fail, and says whether it worked. */
  const attempt = useCallback(async (action: () => Promise<unknown>) => {
    setError("");
    setSaving(true);
    try {
      await action();
      return true;
    } catch (problem) {
      setError((problem as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  }, []);
  const save = useCallback(
    (changes: SettingChanges) => attempt(async () => setSetup(await applySettings(changes))),
    [attempt],
  );
  return { setup, computer, error, saving, look, attempt, save };
}
export type UseSetup = ReturnType<typeof useSetup>;
