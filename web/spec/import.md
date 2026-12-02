# Import

| Rule                   | When                                           | Then                                                                                                                                                                                 |
| ---------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `import.live-progress` | The Import dialog opens or a run changes state | The dialog follows the run and its log. Catalog details load only when requested.                                                                                                    |
| `import.fab-stopped`   | Every Fab editor stops after repeated failures | Progress says Fab downloads stopped. Other steps can continue.                                                                                                                       |
| `import.queue`         | The Import dialog opens or a pack moves on     | Fab packs show in the order import takes them, each in one phase: working, waiting, interrupted, to retry, left out, imported or not importable, with why it waits and what it kept. |
| `import.pack-actions`  | A Fab pack isn't imported and no editor has it | It offers only what applies: put it first (retrying one that failed or was left out), leave it out, or delete the download it kept.                                                  |
