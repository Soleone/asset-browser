# Supplydrop

Call in the assets your game needs. Find the right prop in an Unreal asset library by what it looks like, generate meshes, sounds, and motions, collect picks for your game or coding agent, and bring them straight into Unreal.

[Visit the home page](https://supplydrop.soleone.xyz) or [try it in your browser](https://demo.supplydrop.soleone.xyz)

![Supplydrop demo: browsing generated assets, searching for a dragon, and turning it around in 3D](docs/media/showcase.webp)

## Try the demo

From this checkout, with Node.js 24+ and pnpm:

```sh
pnpm demo
```

Open [127.0.0.1:4312](http://127.0.0.1:4312/). Search for `dragon` or `wooden`, hover a card to see it in 3D, and open one to turn it around, switch its animations or see how it was made. Open a clip from **Movement** to play it on any character. Press `T` to change themes.

Everything in the demo was generated with Supplydrop. It runs the real interface with a fixed library, read from the published demo, instead of the local server. It needs no account, Unreal, Fab library or models. **Generate** replays saved runs from a sentence to a finished mesh, and the sidebar browses an invented sample game. Making something new, importing, your own projects, the agent and search by meaning are available only in the local app.

## Windows desktop app

On Windows x64, run the `-setup.exe` installer from [GitHub Releases](https://github.com/Soleone/supplydrop/releases), or [build it locally](docs/desktop.md#build-locally). Then launch **Supplydrop** from Start. The installer is per-user and includes Node.js, so you do not need Node, pnpm, or a source checkout. Builds from GitHub check for signed updates at launch and offer **Update and Restart**. You can also use **Check for updates** at the bottom of Settings.

The first time, it asks whether to bring in assets you have, from your Fab library or any folder, or to make new ones. **Settings** changes everything it asked, later.

## Make new assets

On Windows with an NVIDIA graphics card, choose **Generate**, pick what you want to make and let it download the models. Then describe a prop, a character, a creature, a motion or a sound, and it is made on your computer. Characters come rigged, creatures also animated. **A set** plans several that belong together, such as "everything on a smuggler's table", and makes them one after the other. Props, characters and creatures need 24 GB of video memory. Some parts of these models have no Windows version, so Supplydrop downloads ones we built; you can also [build your own](mesh/windows/README.md), for example when a new version comes out. See [generating props, characters and creatures](docs/supplydrop-guide.md#generate-props-and-characters) and [sounds](docs/supplydrop-guide.md#generate-sounds).

## Settings and data

The desktop app uses the same Windows settings and SQLite catalog as `supplydrop serve`. Close any other Supplydrop server using that catalog or port before launching it. Nothing is copied or migrated. Unreal, Fab sign-in and optional media and labeling tools are still separate. See [desktop setup and release notes](docs/desktop.md) for paths and build instructions.

## Ask an agent about your assets

**Agent** in the bottom right opens a chat that searches your catalog and sees what you have selected, so you can ask "which of these suits a pirate dock?" and open its suggestions with a click. It runs [Claude Code](https://claude.com/claude-code) or Pi, whichever you have installed and signed in, and what you ask and what it looks up goes to that provider. It can also tag assets, fill pick lists and show its suggestions in the grid. When something is missing, it can propose props, characters, creatures, motions or sounds to generate, and only you can start them. That is all it can do: it has no shell and can't touch your files.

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

The local catalog and preview cache stay on your machine. Semantic search can use a local embedding model; vision labels are off until you name a provider in the settings, which then receives preview images. See the [Supplydrop reference](docs/supplydrop-guide.md) for settings, Unreal export, model setup, and importing your Fab library.

## Motion experiments

[Motion guide](docs/motion.md) covers the local Manny preview, Unreal export and planned workflows. [Generative animation field notes](docs/generative-animation.md) explains how we tested rigging, movement and delivery, including what failed. The preview is separate from the sample catalog. The workspace targets unarmed locomotion. [Directed gestures](docs/generative-animation.md#point-then-stop) are offline experiments. The [Projects and Personas plan](docs/motion.md#projects-and-personas-planned) describes how project briefs and reusable character preferences could guide meshes, sounds and motion.

## Development

```sh
pnpm test
pnpm build
pnpm demo:build  # isolated static site in web/dist-showcase/
```

The [web app](web/README.md) uses Vite+, React, shadcn and the `@soleone` theme kit. See [showcase notes](docs/showcase.md) for what the demo leaves out, where its library comes from and how to regenerate the media.

## License

[MIT](LICENSE). Bundled work by others is listed in the [third-party notices](THIRD-PARTY-NOTICES.md). AI models have licenses of their own.
