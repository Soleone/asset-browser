# Preview

| Rule                | When                                          | Then                                                                                                                                                            |
| ------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preview.model`     | A mesh with a model is opened                 | The panel shows it in 3D with the textures its materials use; dragging turns it and scrolling zooms                                                             |
| `preview.wireframe` | Wireframe is on                               | The model shows its triangles                                                                                                                                   |
| `preview.scale`     | Person for scale is on                        | A 1.8 m figure stands on the same floor next to the model, and the view fits both                                                                               |
| `preview.animation` | An animation is opened                        | It loops on the first mesh in its pack that shares its skeleton, or on its bare skeleton when none does; "Shown on" picks another, remembered for that skeleton |
| `preview.material`  | A material is opened                          | A sphere shows it with its textures, including those set on parent materials; without any, its thumbnail                                                        |
| `preview.texture`   | A texture is opened                           | A click toggles fit and actual pixels; R, G, B and A show one channel in gray; Tile repeats it 3 × 3                                                            |
| `preview.sound`     | A sound is opened                             | Its waveform shows with Play; clicking the waveform plays from that point                                                                                       |
| `preview.cue`       | A sound cue is opened or hovered              | It plays the first sound wave it uses                                                                                                                           |
| `preview.hover`     | The pointer rests on a sound card in the grid | The sound plays until the pointer leaves, once the page has had a first click                                                                                   |
| `preview.load`      | A 3D preview first opens                      | Only then does the 3D viewer's code load, so the grid stays light                                                                                               |
| `preview.step`      | Stepping to the previous or next asset        | The last model stays until the next has loaded, and the neighbours load ahead so the swap is quick                                                              |

> Why `preview.texture` shows color without alpha: packed masks (ORM) use alpha for data, and multiplying by it would hide their channels.
