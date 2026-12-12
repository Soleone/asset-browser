# Mesh generation

| Rule                 | When                                         | Then                                                                                                                                                                                                                                    |
| -------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generate.reference` | The user chooses an existing PNG             | Preview and select it without drawing. Build from the same bytes, with an explicit source or unknown, in the chosen custom pack.                                                                                                        |
| `generate.master`    | The user builds or inspects a generated mesh | Remember whether to retain the winner. Offer bounded exports, explicit experimental direct simplification, disk use and confirmed purge in mesh details. Keep a single preview and active FBX. Missing masters never trigger inference. |

# Sound generation

| Rule                | When                                                      | Then                                                                                                                          |
| ------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `generate.target`   | The user chooses a pack                                   | Only custom packs are offered, including empty ones. Fab and ordinary folder packs are not writable targets.                  |
| `generate.new-pack` | The user submits with a new pack name                     | A custom pack is created and used as the target; duplicate or unsafe names are rejected.                                      |
| `generate.model`    | The user opens Generate or uses its model control         | Opening warms the model if needed. The icon loads or unloads it when idle; a spinner replaces it during loading or unloading. |
| `generate.progress` | Generation is queued, running or stopped                  | The dialog shows its state live. Stop finishes the current preview and skips the rest.                                        |
| `generate.saved`    | The user picks a take                                     | Its WAV and prompt metadata are saved, and it is playable and searchable in Browse.                                           |
| `generate.discard`  | The user closes Generate or starts a new batch            | Unpicked takes are discarded. Picked sounds remain in the pack.                                                               |
| `generate.delete`   | The user confirms deletion of a sound in a custom pack    | The sound and catalog entry are removed, along with generation metadata if present. Other assets and packs are protected.     |
| `generate.again`    | The user chooses Generate more like this in sound details | The dialog uses the sound's original prompt, duration and pack, with no seed selected.                                        |
| `generate.setup`    | The local generation environment is missing               | The dialog shows setup guidance instead of an enabled Generate action. The showcase hides generation.                         |
