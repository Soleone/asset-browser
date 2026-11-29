# Browse

| Rule            | When                                              | Then                                                                                                                                               |
| --------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browse.empty`  | The search field is empty                         | Every asset is listed, assets with thumbnails first                                                                                                |
| `browse.search` | Words are typed                                   | Results update after a short pause; related matches say "Related" under their name                                                                 |
| `browse.filter` | A kind or pack is chosen                          | Only matching assets are listed                                                                                                                    |
| `browse.url`    | The search, filters or list change                | The address keeps them, so a reload or a shared link opens the same view                                                                           |
| `browse.focus`  | `/` outside a text field                          | The search field gets focus                                                                                                                        |
| `browse.detail` | An asset is clicked                               | A side panel shows its preview, what the AI saw (caption, tags, labeler), every fact the catalog has with its Unreal path, and its text for agents |
| `browse.next`   | ← or → (or the arrow buttons) with the panel open | The panel shows the previous or next asset in the results, loading more at the end                                                                 |
| `browse.more`   | The grid is scrolled near its end                 | The next page of results loads on its own                                                                                                          |
| `browse.links`  | The side panel is open                            | It lists the assets this one uses and the assets that use it; a catalog asset there opens on click                                                 |
| `browse.tag`    | A tag in the side panel is clicked                | The panel closes and the tag becomes the search                                                                                                    |
| `browse.pick`   | Add or Remove is clicked in the panel             | The asset joins or leaves the current pick list, and its card is outlined while in it                                                              |
| `browse.list`   | "New list…" is chosen and a name typed            | That list becomes the current one and is remembered for the next visit                                                                             |
| `browse.picks`  | Only this list is on                              | Only the current list's assets are shown                                                                                                           |
| `browse.view`   | Grid or List is chosen                            | List shows one row per asset with its full name, caption, kind and pack; the choice is remembered                                                  |
| `browse.cues`   | Sound cues is unchecked                           | Sound cues are left out, so each sound shows once; the address keeps it                                                                            |
