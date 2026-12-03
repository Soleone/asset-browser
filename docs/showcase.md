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

## Publish only with owner approval

There is no Git remote, public source repository, or assigned live URL for this checkout. The static demo can be published separately without making the source public. For a portfolio entry with a working source link, first review what will be public (including Git history if pushing it), decide the application's source license separately from the demo media, and explicitly approve making the source public. If it stays private, omit `repo` and do not create a public repository or link to private source.

After that approval, choose a GitHub owner/name, run `gh repo create "$REPO" --public --source . --remote origin` with `REPO` set to that name, and set `repo` in `showcase.json` to the resulting public GitHub URL. This adds the **Get the local app** source link to the next static build. If using an existing approved public repo instead, run `git remote add origin "$REPO_URL"` with its clone URL.

Deploy only the built files, using the intended Vercel scope and project:

```sh
pnpm demo:build
(cd web/dist-showcase && vercel deploy --prod --scope soleones-projects --project asset-browser-demo --create-if-missing --yes)
```

Use the actual public production URL, or attach an approved hostname with `vercel domains add "$DEMO_HOST" asset-browser-demo --scope soleones-projects`. Check that it loads in a fresh browser without Vercel Authentication or any sign-in. After verifying it, set `live` in `showcase.json` and link the same URL under the README pitch. If publishing the source, commit and push those fields and set the GitHub homepage to the verified URL (`LIVE_URL`):

```sh
git add README.md showcase.json
git commit -m 'docs: link the published Asset Browser showcase'
git push -u origin main
gh repo edit "$REPO" --homepage "$LIVE_URL"
showcase check . --verbose
```

After source/hosting decisions, add the local checkout to the portfolio registry if still absent (`showcase add . --id local:asset-browser --priority high`). In the portfolio checkout run `pnpm showcase`, review and commit `public/showcase/`, and use `pnpm deploy` to publish that site. None of these publication steps is part of the local showcase.
