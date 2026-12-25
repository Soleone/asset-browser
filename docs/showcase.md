# Supplydrop showcase

## Run and build

With Node.js 24+ and pnpm, run `pnpm demo` and open `http://127.0.0.1:4312/`. `pnpm demo:build` writes the static page to `web/dist-showcase/`. Do not deploy the checkout or run `supplydrop serve` on a public host.

The page is the real app with its requests answered in the browser from a fixed library: the grid, search, filters, lists, detail panel, clips on characters, theme picker and viewers, a sample game in the sidebar, and Generate. It does not call the local API, read local paths or use accounts, models, Unreal or Fab. Generate makes nothing: it replays finished runs a step at a time, and says so. Import, adding to a project, tags, the agent, settings and search by meaning are not part of it. The person-for-scale tool uses the viewer's capsule, not an Epic asset.

`pnpm build` builds the regular local page in `web/dist/`, separately.

## The library

Everything in it was generated with Supplydrop: props, characters, creatures, clips and sounds. No Fab, Marketplace or Epic asset is in it. Creatures whose skeleton builds on the Khronos Fox name its authors in their panel, and that credit has to stay ([notices](../THIRD-PARTY-NOTICES.md)).

It is about 96 MB, so it is not in this repository. The published demo serves it at `/library/`, and a local demo reads it from there. Set `DEMO_LIBRARY` to the address of a server that has a `library` folder to use another one.

Maintainers write it from the catalogs the assets were generated into, which are only read:

```sh
node scripts/export-showcase.mjs "$DATA/apps/supplydrop-demo/library" live=<catalog.sqlite> batch=<catalog.sqlite> beasts=<catalog.sqlite>
```

[showcase-picks.json](../scripts/showcase-picks.json) chooses the assets, the runs Generate replays (from `generated.drafts` beside their catalog), and the sample game's places, inventory and labels. The export makes their textures smaller and leaves out paths, ids and anything else about the machine. Start with an empty folder, and keep the result with the page under 100 MB, the most the host takes in one deployment.

With Chrome for `agent-browser`, FFmpeg and curl available, `showcase capture .` builds the demo, serves it on loopback port 4312, and records browsing, searching and inspecting in a fresh browser session. Stop any running `pnpm demo` first. Run `showcase check . --verbose` to verify the manifest, README and loop.

## Published demo

The [public demo](https://demo.supplydrop.soleone.xyz) is a static build with the library copied into it:

```sh
pnpm demo:build
cp -r "$DATA/apps/supplydrop-demo/library" web/dist-showcase/
vercel deploy web/dist-showcase --prod --scope soleones-projects --project asset-browser-demo --yes
```

Verify the production site in a fresh browser and run `showcase check . --verbose` against the public checkout. Keep local catalog data, private development notes, and other makers' assets out of public builds and source updates.
