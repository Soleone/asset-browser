# Import

| Rule                   | When                                           | Then                                                                              |
| ---------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------- |
| `import.live-progress` | The Import dialog opens or a run changes state | The dialog follows the run and its log. Catalog details load only when requested. |
| `import.fab-stopped`   | Every Fab editor stops after repeated failures | Progress says Fab downloads stopped. Other steps can continue.                    |
