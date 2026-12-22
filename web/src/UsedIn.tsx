import { useEffect, useState } from "react";
import { type Asset, type ProjectGroup, loadAssetGroups } from "@/api";
import { Badge } from "@/components/ui/badge";

// An asset placed all over keeps its list short until asked.
const SHOWN = 6;

/** Which areas, enemies, items and so on of a project one asset is in, as of the project's last scan. */
export function UsedIn({
  asset,
  project,
  groups,
  onGroup,
}: {
  asset: Asset;
  project: string;
  groups: ProjectGroup[];
  onGroup: (id: string) => void;
}) {
  const [ids, setIds] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let current = true;
    void loadAssetGroups(project, asset).then((found) => current && setIds(found.groups));
    return () => {
      current = false;
    };
  }, [asset, project, groups]);
  // A place already says its area, an item that it is one.
  const found = groups.filter(
    ({ id }) => ids.includes(id) && !ids.some((other) => other.startsWith(`${id}/`)),
  );
  if (!found.length) return null;
  return (
    <section className="flex flex-col gap-2 rounded-lg border p-3">
      <h3 className="text-xs font-medium text-muted-foreground">In {project}</h3>
      <div className="flex flex-wrap gap-1.5">
        {(all ? found : found.slice(0, SHOWN)).map((group) => (
          <Badge
            key={group.id}
            variant="outline"
            render={<button type="button" onClick={() => onGroup(group.id)} />}
          >
            {group.name}
          </Badge>
        ))}
        {found.length > SHOWN && !all && (
          <button
            type="button"
            className="text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setAll(true)}
          >
            +{found.length - SHOWN} more
          </button>
        )}
      </div>
    </section>
  );
}
