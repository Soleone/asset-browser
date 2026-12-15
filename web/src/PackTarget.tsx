import { useEffect, useState } from "react";
import { type CustomPack, createCustomPack, loadCustomPacks } from "@/api";
import { Input } from "@/components/ui/input";
import { FilterSelect } from "@/FilterSelect";

const NEW_PACK = "new";

/** The custom pack generated assets go to, remembered between visits. resolve() creates a new one if chosen. */
export function usePackTarget(initial?: string) {
  const [packs, setPacks] = useState<CustomPack[] | null>(null);
  const [pack, setPack] = useState(initial ?? localStorage.getItem("generatedPack") ?? "");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    loadCustomPacks(request.signal).then(
      (set) => setPacks(set.packs),
      (problem: Error) => request.signal.aborted || setError(problem.message),
    );
    return () => request.abort();
  }, []);
  const target =
    pack === NEW_PACK || packs?.some((entry) => entry.pack === pack)
      ? pack
      : (packs?.[0]?.pack ?? NEW_PACK);
  const resolve = async () => {
    let id = target;
    if (target === NEW_PACK) {
      const { pack: created } = await createCustomPack(name.trim());
      id = created.pack;
      setPacks((previous) => [...(previous ?? []), created]);
      setName("");
    }
    setPack(id);
    localStorage.setItem("generatedPack", id);
    return id;
  };
  return { packs, target, setPack, name, setName, resolve, error };
}

export function PackField({ choice }: { choice: ReturnType<typeof usePackTarget> }) {
  const { packs, target, setPack, name, setName } = choice;
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <span>Save to</span>
      {packs && packs.length > 0 && (
        <FilterSelect
          label="Custom pack"
          value={target}
          onChange={setPack}
          items={[
            ...packs.map(({ pack, title }) => ({ value: pack, label: title })),
            { value: NEW_PACK, label: "New pack…" },
          ]}
        />
      )}
      {packs && target === NEW_PACK && (
        <Input
          required
          maxLength={64}
          aria-label="New pack name"
          placeholder="New pack name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      )}
    </div>
  );
}
