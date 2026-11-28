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

Start with already-local content. For a Fab download, stage one pack in a separate scratch Unreal project, with room for both the download cache and staged copy. Export and check coverage while you still have the pack, since a missing or unusable thumbnail might need a fresh render. Ingest the manifest into a catalog **outside** scratch storage. Once the catalog has what you need, remove only the new scratch copy and, if needed, use the Launcher's **Remove Local Content** for that pack. Analysis reads the copied previews, so it can run after cleanup. The CLI does not download, render, or delete staged packs automatically.

## Development

```sh
npm test
npm pack --dry-run
```

The CLI tests simulate Ollama and OpenAI-compatible responses; they test the pipeline, not model accuracy. The next milestone is to measure real-model recall on hand-labeled meshes from several packs and use the misses to decide what needs a second camera angle or fresh thumbnails.
