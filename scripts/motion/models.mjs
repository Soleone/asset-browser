import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { imageModels, meshModels } from "../../src/generation-models.js";

// Read the existing Models switches without initializing the production model library.
export function localModels(
  catalog = "/mnt/d/workspace/asset-browser-live/catalog.sqlite",
  root = join(homedir(), ".local/share/asset-gen"),
) {
  // WSL cannot safely lock the Windows catalog. Never use an immutable snapshot with pending WAL changes.
  if (statSync(`${catalog}-wal`, { throwIfNoEntry: false })?.size)
    throw Error("Model settings have pending changes. Refresh after the catalog closes.");
  const db = new DatabaseSync(`file:${catalog}?mode=ro&immutable=1`, { readOnly: true });
  try {
    const hidden = new Set(
      db
        .prepare("SELECT id FROM hidden_models")
        .all()
        .map((row) => row.id),
    );
    function available(models, ids) {
      return ids.flatMap((id) => {
        const { folder, label, note } = models[id];
        const path = join(root, folder);
        if (
          hidden.has(id) ||
          existsSync(join(path, ".installing")) ||
          !existsSync(join(path, id === "flux2" ? ".venv" : "env", "bin/python"))
        )
          return [];
        return [{ value: id, label, note }];
      });
    }
    return {
      image: [
        ...available(imageModels, ["flux2", "hidream"]),
        ...(hidden.has("openai")
          ? []
          : [
              { value: "openai", label: "GPT Image · ChatGPT plan", note: imageModels.openai.note },
            ]),
      ],
      mesh: available(meshModels, ["trellis2", "pixal3d"]),
    };
  } finally {
    db.close();
  }
}

export function withModels(job, request, models = localModels()) {
  function choose(type) {
    const id = request[`${type}Model`];
    if (!models[type].some((m) => m.value === id))
      throw Error(`Choose an active ${type} model. Refresh to check Settings.`);
    return id;
  }
  if (job.medium !== "Mesh") job.imageModel = choose("image");
  if (job.medium === "Mesh" || job.buildMesh) job.meshModel = choose("mesh");
  return job;
}
