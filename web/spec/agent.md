# Agent

A chat docked on the right, run by Claude Code or Pi with the sign-in it already has on this computer.

| Rule          | When                                               | Then                                                                                                                                                                          |
| ------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent.ask`   | The user sends a message or pastes an image        | The reply streams in, with each lookup shown as a step. Stop ends it. An unsent message survives closing the panel.                                                           |
| `agent.tools` | The agent works                                    | It can only search the catalog and read assets, packs, pick lists and the current selection. It MUST NOT be able to run commands, read or write files, or change the catalog. |
| `agent.chips` | A reply links an asset                             | It shows as a chip that opens the asset's details. A link that names no asset stays plain.                                                                                    |
| `agent.model` | The user picks a model or thinking level           | It applies from the next message. Going from Claude Code to Pi or back starts a new chat. One that isn't installed is listed as not available.                                |
| `agent.chats` | The user opens an earlier chat or restarts the app | The chat is there and can be continued. A reply that was cut off doesn't continue by itself.                                                                                  |

> Why `agent.tools`: names and captions come from downloaded packs, so nothing they say may lead to more than a wrong answer.
