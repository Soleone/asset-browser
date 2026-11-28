# Asset Browser

A local asset search CLI for people and agents. Catalog Unreal packs in one SQLite file, search across them, and use image captions to find meshes whose names tell you nothing. No service or UI is needed to search. Vision analysis is a separate, optional offline indexing step when using a local model.

## Install

Requires Node.js 24 or later. From this checkout:

```sh
npm install -g .
asset-browser --help
```

You can also run `node src/cli.js`. The npm package has no runtime dependencies and is not yet published. The default catalog is `$XDG_DATA_HOME/asset-browser/catalog.sqlite` (falling back to `~/.local/share`). Use `--db <path>` or `ASSET_BROWSER_DB` to select another. Keep the adjacent `catalog.sqlite.previews` directory if you move a closed catalog.

## Index and search

```sh
asset-browser ingest /path/to/pack.json
asset-browser coverage --kind static-mesh
asset-browser search pots --kind static-mesh --limit 30
```

Search emits JSON with exact Unreal paths, source packs, captions, preview paths, and coverage. Use `nextOffset` with `--offset` to read the next page and `--pack` to narrow results. Search includes names, paths, metadata, captions, and tags. The pilot `pots` search includes nearby vessel terms after direct matches. No model runs at query time. Coverage only counts ingested packs; no matches does not rule out assets in packs that were never ingested or meshes with no usable preview.

Each manifest is a **complete snapshot for one pack key**; re-importing that key removes missing rows. Use distinct keys for different packs or partial exports. Preview files are copied into the catalog's content-addressed cache. Keep a separate project for staging packs, and migrate only selected assets into your game.

### Export a pack from Unreal

`asset-browser unreal-exporter` gives the path of the bundled Python adapter for an editor with Unreal MCP. Run its contents using `editor_toolset.toolsets.python_scripting.PythonScriptingTools.execute_python` after `read_me`. Append an awaited call like this as the final line:

```python
await export_catalog('Market Props', '/Game/MarketProps', r'D:\Shared\market.json')
```

The path is on the **Unreal editor host**. For Windows Unreal and a WSL CLI, write to a shared Windows drive, then ingest the corresponding `/mnt/...` path. The exporter reads the Asset Registry and copies **existing saved static-mesh thumbnails**. It does not render new thumbnails, download packs, or modify Unreal assets. Missing thumbnails are counted as gaps; this is the first thing to measure before building a renderer. Other supported types are inventoried by name and registry metadata only.

Other exporters can produce the same manifest directly. For example:

```json
{
  "pack": "Market Props",
  "assets": [
    {
      "path": "/Game/Market/SM_Prop_047.SM_Prop_047",
      "name": "SM_Prop_047",
      "kind": "static-mesh",
      "previews": ["mesh-047-front.png", "mesh-047-top.png"],
      "metadata": { "triangles": 1200 }
    }
  ]
}
```

`previews` and `metadata` are optional. An image path can be absolute or relative to the manifest. PNG, JPEG, and WebP are supported. Import only manifests you trust: ingest reads the image paths they provide.

### Analyze static-mesh previews

Use a running [Ollama](https://ollama.com/) server and an installed vision model. For example:

```sh
ollama pull qwen2.5vl:3b
asset-browser analyze --model qwen2.5vl:3b --pack 'Market Props' --limit 50
asset-browser search pots --kind static-mesh
```

`ASSET_BROWSER_MODEL` can set the model and `ASSET_BROWSER_OLLAMA_URL` can point to a different Ollama host (default: `http://127.0.0.1:11434`). Analyze sends preview image bytes to the configured endpoint, so keep it local if those assets should stay on your machine. Captions and tags are inferred, not technical facts. The analyzer skips unchanged work for the same model, reuses identical previews across packs, and saves progress one asset at a time. Run additional batches until `selected` is zero. A mesh with a preview the model deems unusable is counted separately; supply a better preview and ingest again to retry it.

### Use a local OpenAI-compatible vision server

If your vision model is served by a runner such as [Gufo](https://github.com/gufo-org/gufo/blob/main/docs/server.md), pass the full Chat Completions URL and the model ID reported by the server. The server must support image data URLs and JSON-schema output. For Flash-Next Q4, check that the vision projector is loaded; turn thinking off on the server for this short labeling task.

```sh
curl -fsS http://127.0.0.1:8080/v1/models
asset-browser analyze --openai-url http://127.0.0.1:8080/v1/chat/completions \
  --model flash-next-q4 --limit 5
```

Use `ASSET_BROWSER_OPENAI_URL` to persist the endpoint choice for your shell. This mode works with servers that do not require authentication. For an honest model comparison, use separate catalogs populated with the same manifests; the newest analysis replaces the prior label per asset.

### Rotate larger packs through scratch storage

Start with already-local content. For a Fab download, stage one pack in a separate scratch Unreal project, with room for both the download cache and staged copy. Export and check coverage while you still have the pack, since a missing or unusable thumbnail might need a fresh render. Ingest the manifest into a catalog **outside** scratch storage. Once the catalog has what you need, remove only the new scratch copy and, if needed, use the Launcher's **Remove Local Content** for that pack. Analysis reads the copied previews, so it can run after cleanup. The standalone `ingest` and `analyze` commands do not download, render, or remove pack files.

### Resumable Fab queue

`queue-add` imports a JSON array of owned Fab listings. Each entry needs `listingId`, `title`, and the exact `fabUrl`. For an installable Unreal **asset pack**, include its Fab `engineVersion` (e.g. `UE_5.8`) and optionally `estimatedBytes`. Omit `engineVersion` to track the listing without staging it, and supply an optional `reason`. Existing listing IDs are skipped on repeat imports. Use the listing ID with `search --pack` for queued packs; each result includes the title, Fab link, build, and editor version in its metadata.

```sh
asset-browser queue-add owned-packs.json --db catalog.sqlite
asset-browser queue-status --db catalog.sqlite
asset-browser queue-run --db catalog.sqlite \
  --stage-worker /absolute/path/to/local-stage-worker \
  --scratch /mnt/d/workspace/fab-scratch --cache /mnt/c/Users/me/AppData/Local/Temp
```

**Staging adapter required for real downloads:** the queue ships the worker contract below, not a Windows/Fab stage worker or a library-fetch command. The worker must run on a machine with Unreal and an authenticated Fab session. Do not point it at a game project. The queue allocates a separate workspace per pack and checks scratch and cache free space before starting a download. Its default floor is 10 GiB per side, or the pack estimate if larger; if both paths are on one filesystem it reserves space for both copies in the check. Estimates and floors are preflight checks, not a filesystem quota. The queue never removes shared cache files.

**Worker contract:** the trusted executable gets one JSON argument with `listingId`, `title`, `fabUrl`, `engineVersion`, `workspace`, `cacheRoot` and `manifest`. It has the workspace as its working directory. Stage all project files there, verify Fab completed, export with `unreal-exporter` and put the running Unreal version in `unrealVersion`. Preview files must be inside the workspace. Close the scratch editor before atomically publishing `manifest`, then exit zero. A rerun can get the same workspace after interruption; recover or safely finish the previous download instead of blindly starting a second one. A published `manifest` is the handoff that tells the queue it no longer needs the worker for that pack. After verifying retained rows and preview hashes, the queue removes only that workspace. A missing or bad manifest stops staging and keeps the workspace for inspection.

**Vision:** log into Codex with a ChatGPT subscription (`codex login status` should say `Logged in using ChatGPT`). The default is GPT-6 Luna at Medium. It sends only retained thumbnails to Codex, in batches of up to six, with no project files or original mesh names in the prompt. Staging can run while Codex waits for a known usage reset, up to `--backlog` packs with unprocessed thumbnails (default 3). The queue records pauses in SQLite. An unknown reset or other vision error pauses vision until you opt in with `--retry-vision`; `--no-wait` exits the vision lane rather than sleeping for a known reset. Run without `--stage-worker` to process previously retained queue thumbnails without Unreal.

## Development

```sh
npm test
npm pack --dry-run
```

The CLI tests simulate Ollama, OpenAI-compatible responses, Codex usage limits, and an Unreal staging worker. No editor, account, or network is needed. They test the pipeline, not model accuracy, real Fab completion behavior, or the shapes of live Codex quota errors.
