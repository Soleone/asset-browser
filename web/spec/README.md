# Supplydrop web page specification

The page `supplydrop serve` opens: a thumbnail grid over a local asset catalog, for finding Unreal assets by eye and collecting them into pick lists that agents can read.

This spec says what the app does. It doesn't say how it is built, what is proven where, or why every decision was made; that lives in docs/.

## Reading a rule

Behavior is written as rules in tables:

| Rule         | When                              | Then                   |
| ------------ | --------------------------------- | ---------------------- |
| `theme.open` | `T` anywhere outside a text field | The theme picker opens |

- **Rule** is a stable slug, `area.behavior`. Tests start their title with it (`test("theme.open: ...")`), so `rg theme.open` finds the rule, the test and usually the code.
- **When** is the situation or input. **Then** is the observable result, in plain present tense.
- **MUST** appears only where a rule could be misread as optional.
- A `> Why:` line follows a rule only when the reason isn't obvious.

Rules live in one file per area, listed here. This README only explains the format; `kit check` reads the area files, and fails without rules, on a duplicate or unknown slug, and when there are tests but none cite a rule.

## Areas

| Area                        | Covers                                        |
| --------------------------- | --------------------------------------------- |
| [Browse](browse.md)         | Searching, filtering, details and pick lists  |
| [Preview](preview.md)       | 3D, texture and sound previews in the panel   |
| [Animations](animations.md) | A character's page, categories and sets       |
| [Import](import.md)         | Live progress and catalog details             |
| [Generate](generate.md)     | Local sound generation and custom packs       |
| [Agent](agent.md)           | The chat that looks through the catalog       |
| [Settings](settings.md)     | First launch, and what differs per computer   |
| [Theme](theme.md)           | Picking a theme                               |
| [Showcase](showcase.md)     | Public sample catalog without a local service |

## Glossary

| Term | Meaning |
| ---- | ------- |
