# Showcase

| Rule                 | When                                          | Then                                                                                                                                                                |
| -------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `showcase.first-run` | The static showcase build opens               | The real browser opens on two fictional packs of original sample meshes and textures, and the header identifies it as a read-only showcase with hand-written labels |
| `showcase.search`    | A visitor searches or filters the catalog     | The grid searches the chosen text fields by word prefix or quoted phrase and filters by kind and pack; model-backed search is not offered                           |
| `showcase.inspect`   | A sample asset is opened from the grid or URL | The panel shows the supplied preview, caption, tags, facts and fictional reference; bundled models and textures open in the real viewers                            |
| `showcase.isolated`  | The static showcase runs                      | Browsing never contacts a local service; pick lists, import, project actions and CLI selection sync are not offered                                                 |
