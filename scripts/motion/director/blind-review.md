# Reviewing matched direction without the labels

This is a text exercise. No output here authorizes or runs a generator. Judge what the instructions ask for, not whether a model could deliver them.

## Reader

Use only `groups.json`. Each group has three versions of one request. Two share a world, two share a person. The letters are local to each group, so **A in one group does not necessarily go with A in another**.

1. For each group separately, pick the pair that sounds like the same person. Then pick the pair that sounds like the same world. Give one concrete clue for each, or mark it unclear. Do not force a choice because there are three options.
2. Match each knife to one draw sound and each pointing performance to one beckoning performance. Use the person and the setting together. Record where the match depends only on repeated words rather than material, movement or behavior.
3. Check the sentry descriptions against the two sets. What did the person keep across worlds? Did a change of actor come across as a different habit rather than just different equipment? Note contradictions or missing information separately.

Record these observations before looking at the mapping. Matching the intended pairs does not mean the direction was convincing. Hearing the same word twice is not the same as recognizing a character.

## Facilitator

Run `node scripts/motion/director/blind.mjs <new-local-directory> < saved-responses.json` from the repository root. Use only authorized synthetic examples. Preserve the full [assessment](description-protocol.md), including boundary failures. If assessment reports problems the shuffle stops; do not drop bad rows or rewrite the source to make it pass. Indistinguishable answers are deliberately retained. The order is random; keep the original pair of files together for replay, not a new shuffle.

Keep `key.json` separate from the reader. `home` and `away` share a person; `home` and `new` share a world. Equal suffixes across groups mean the same combination. The packet contains the exact effective text, not the input records, control proposals, case IDs or score. It does not redact clues or sensitive words embedded in that text. Keep both files local. File modes on Windows mounts may not enforce privacy. The exercise hides the intended mapping, not the provenance of already familiar examples, and cannot establish generated quality.
