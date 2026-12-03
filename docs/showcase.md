# Asset Browser showcase

## Run and build

With Node.js 24+ and pnpm, run `pnpm demo` and open `http://127.0.0.1:4312/`. `pnpm demo:build` writes the static site to `web/dist-showcase/`. Serve that directory at the root of a static host. Do not deploy the checkout or run `asset-browser serve` on a public host.

The static build uses the real browser grid, list, filters, detail panel, theme picker and viewers. Its catalog client reads a fixed set of bundled records and supports word-prefix and exact-phrase search. It does not call the local API, read local paths or use accounts, models, Unreal, or Fab. It does not ship a SQLite catalog. Pick lists, CLI selection sync, Unreal import, project operations, semantic search, and the other asset kinds are not part of this sample. Copied `/Game/Showcase/…` references are fictional examples, not Unreal packages. The person-for-scale tool uses the viewer's existing capsule fallback, not an Epic asset.

`pnpm build` builds the regular local page in `web/dist/`, separately. It continues to use the local catalog API and does not bundle the sample files.

## Sample asset provenance

Harbor Workshop and Old Town Market are fictional packs. All descriptions and pack records were written for the sample. Every mesh is original procedural geometry, the thumbnail is rendered from that geometry, and the two texture swatches are original procedural patterns. None were exported from an actual library, editor, Marketplace/Fab download, or other project. The generated sample WebP and GLB files in `web/src/showcase/assets/` are dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). This dedication is for these generated sample assets, not the application source.

To regenerate the assets, install both workspaces with `pnpm install` and `pnpm --dir web install --frozen-lockfile`, then run:

```sh
node docs/media/generate-showcase.mjs
pnpm --dir web exec vp fmt src/showcase/assets/catalog.json
```

With Chrome for `agent-browser`, FFmpeg, curl and Python 3 available, `showcase capture .` builds the sample, serves it on loopback port 4312, and captures the browse → search → inspect flow in a fresh browser session. Stop any running `pnpm demo` first. Run `showcase check . --verbose` to verify the manifest, README and loop.

## Published showcase

The [public demo](https://asset-browser.soleone.xyz) is a static build. The [public source](https://github.com/Soleone/asset-browser) starts from a reviewed snapshot rather than the private development history. The application source is not covered by the sample assets' CC0 dedication.

Maintainers can rebuild and deploy just the static files:

```sh
pnpm demo:build
vercel deploy web/dist-showcase --prod --scope soleones-projects --project asset-browser-demo --yes
```

Verify the production site in a fresh browser and run `showcase check . --verbose` against the public checkout. Keep local catalog data, private development notes, and asset-library contents out of public builds and source updates.
