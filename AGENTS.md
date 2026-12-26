# Supplydrop generative quality

For assigned `supplydrop-quality` work, use the `continuity` skill with `${DATA:-$HOME/data}/plans/supplydrop-quality`. Read `PROJECT.md` and only the assigned stream's `PLAN.md` and `STATE.md`. For “next” use the selection rule in `PROJECT.md`. Claim before writing, checkpoint evidence and the next action before stopping, and release your claim at handoff. Keep Motion, attachments and release assignments separate.

# Supplydrop Motion handoffs

Only for assigned Motion roadmap work, including recovery after compaction: use the `continuity` skill if available. The local plan root is `${DATA:-$HOME/data}/plans/supplydrop-motion`. Read `PROJECT.md` and only the assigned `streams/<slug>/PLAN.md` and `STATE.md` before acting. If the stream is unclear, see `INDEX.md` and confirm the assignment. If files are missing, ask for the handoff rather than guessing permissions.

Verify checkout, current limits and ownership before writes. Preserve historical evidence. Checkpoint decisions, verification, failures and next step in the assigned STATE before stopping. Don't resume other plans, expired schedules or personal trackers. For web work also read `web/AGENTS.md`.

# Public release

For work on making the app ready for other people, use the `continuity` skill with `${DATA:-$HOME/data}/plans/supplydrop-release`: read `PROJECT.md` and the assigned `streams/<slug>/PLAN.md` and `STATE.md` first.

# GPU and Unreal

Several agents share one GPU. Start anything that loads a model or renders in Unreal with `gpu run`, which waits for its
turn, and don't ask first. Read `gpu --help` before the first time.

# Tests

`pnpm check` runs the Node, Python and web tests at the same time and fails if any of them does. Use it instead of running them one after another. For web changes also run `vp check` in `web/`.
