# Asset Browser

Find the right prop in an Unreal asset library by what it looks like, not just what its file is called. Browse previews and searchable captions, inspect exact references, and collect picks for your game or coding agent.

[Try it in your browser](https://asset-browser.soleone.xyz)

![Asset Browser showcase: browsing two sample packs, searching for a jar, and inspecting its 3D preview](docs/media/showcase.webp)

## Try the sample catalog

From this checkout, with Node.js 24+ and pnpm:

```sh
pnpm demo
```

Open [127.0.0.1:4312](http://127.0.0.1:4312/). Browse **Harbor Workshop** and **Old Town Market**, try searching for `brass` or `"flared rim"`, then open a card to orbit the mesh or inspect a texture. Try the kind and pack filters or press `T` to change themes.

The showcase is read-only and uses original sample meshes, textures, hand-written captions and fictional Unreal references. It runs the real browser UI with a bundled catalog instead of the local server. No account, Unreal, Fab library, models or project files are used. Pick lists, import, project actions and model-backed search are available only in the local app.

## Windows desktop app

On Windows x64, run the `-setup.exe` installer from [GitHub Releases](https://github.com/Soleone/asset-browser/releases), or [build it locally](docs/desktop.md#build-locally). Then launch **Asset Browser** from Start. The installer is per-user and includes Node.js, so you do not need Node, pnpm, or a source checkout. Builds from GitHub check for signed updates at launch and offer **Update and Restart**. You can also use **Help → Check for Updates**.

[Generate sound effects](docs/asset-browser-guide.md#generate-sounds) with a local Stable Audio 3 Medium setup, and save the WAVs in custom packs you can play and search in Browse.

The desktop app uses the same Windows settings and SQLite catalog as `asset-browser serve`. Close any other Asset Browser server using that catalog or port before launching it. Nothing is copied or migrated. Unreal, Fab sign-in and optional media and labeling tools are still separate. See [desktop setup and release notes](docs/desktop.md) for paths and build instructions.

## Ask an agent about your assets

**Agent** in the bottom right opens a chat that searches your catalog and sees what you have selected, so you can ask "which of these suits a pirate dock?" and open its suggestions with a click. It runs [Claude Code](https://claude.com/claude-code) or Pi, whichever you have installed and signed in, and what you ask and what it looks up goes to that provider. It can also tag assets, fill pick lists and show its suggestions in the grid. When something is missing, it can propose props, characters, motions or sounds to generate, and only you can start them. That is all it can do: it has no shell and can't touch your files.

## Use your own catalog

```sh
pnpm install
pnpm build
node src/cli.js --help
node src/cli.js ingest /path/to/pack.json --db ./catalog.sqlite
node src/cli.js serve --db ./catalog.sqlite
```

`serve` binds to loopback (port 4317 by default). The CLI also searches the SQLite catalog directly, without the web page. Add `--text-only` for word search, `--kind static-mesh` to narrow results, or `--with-coverage` to see what has actually been indexed.

```sh
node src/cli.js search 'stone doorway' --db ./catalog.sqlite --text-only
node src/cli.js picks tavern --db ./catalog.sqlite
```

Use the browser to star assets in a named pick list. `picks` gives an agent those references in JSON. With an Unreal staging worker configured, `fetch` plans how to bring the chosen assets into a project, then copies them only when asked to apply. It never overwrites existing project files.

The local catalog and preview cache stay on your machine. Semantic search can use a local embedding model; vision labels are off until you name a provider in the settings, which then receives preview images. See the [Asset Browser reference](docs/asset-browser-guide.md) for settings, Unreal export, model setup, and importing your Fab library.

## Motion experiments

[Motion guide](docs/motion.md) covers the local Manny preview, Unreal export and planned workflows. [Generative animation field notes](docs/generative-animation.md) explains how we tested rigging, movement and delivery, including what failed. The preview is separate from the sample catalog. The workspace targets unarmed locomotion. [Directed gestures](docs/generative-animation.md#point-then-stop) are offline experiments. The [Projects and Personas plan](docs/motion.md#projects-and-personas-planned) describes how project briefs and reusable character preferences could guide meshes, sounds and motion.

## Development

```sh
pnpm test
pnpm build
pnpm demo:build  # isolated static site in web/dist-showcase/
```

The [web app](web/README.md) uses Vite+, React, shadcn and the `@soleone` theme kit. See [showcase notes](docs/showcase.md) for what is simulated, sample asset provenance and how to regenerate the media.

## License

[MIT](LICENSE). Bundled work by others is listed in the [third-party notices](THIRD-PARTY-NOTICES.md). AI models have licenses of their own.
