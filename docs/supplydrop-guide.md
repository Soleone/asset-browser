# Supplydrop reference

A local asset search CLI for people and agents. Catalog Unreal packs in one SQLite file, search across them, and use image captions to find meshes whose names tell you nothing. No service or UI is needed to search. Vision analysis is a separate, optional offline indexing step when using a local model.

## Install

Requires Node.js 24 or later. From this checkout:

```sh
pnpm install
pnpm build       # the web page
pnpm add -g .
supplydrop --help
```

You can also run `node src/cli.js`. Runtime dependencies are [node-llama-cpp](https://node-llama-cpp.withcat.ai/), which runs the semantic search model in-process, and sharp, gltf-transform and meshoptimizer for preview media. Ingesting sounds needs `ffmpeg` with libopus on the `PATH`. The package is not yet published. The default catalog is `$XDG_DATA_HOME/supplydrop/catalog.sqlite` (falling back to `~/.local/share`). Use `--db <path>` or `SUPPLYDROP_DB` to select another. Keep the adjacent `catalog.sqlite.previews` directory if you move a closed catalog.

## Index and search

```sh
supplydrop ingest /path/to/pack.json
supplydrop coverage --kind static-mesh
supplydrop import
supplydrop search pots --kind static-mesh --limit 30
```

Search emits JSON with exact Unreal paths, source packs, captions, and preview paths. Add `--with-coverage` if you also need catalog counts. For repeated searches, `supplydrop search 'stone doorway' --server 4317` uses the catalog and warmed model of a running `supplydrop serve` on that port instead of opening a catalog in each process. Use `--text-only` when related matches are not needed. Use `nextOffset` with `--offset` to read the next page and `--pack` to narrow results. Search includes names, paths, metadata, captions, and tags, matching words by their start (`dinner` finds "Dinnerware"). Assets with images rank first, and a hit in a name, caption or tag beats one only in metadata such as the pack title. Word matches come first (`"match": "direct"`), then assets with a similar meaning (`"related"`), so `jar` also finds pots and `seat` finds a bench. Quote words to match them as an exact phrase, with no related matches: `'"rectangular opening"'` skips assets that only say "rectangular" or "open".

Tags come in two kinds that never mix. AI tags come from labeling and are replaced when an asset is labeled again. Your tags are set by hand, on the page (an asset's panel, or "Tag…" for a selection) or with `supplydrop tag /Game/Path/SM_Chest_Lid.SM_Chest_Lid --add lid --add openable` (`--remove` takes one off), and stay until you remove them. A tag of yours is lowercase with dashes for spaces, so "Sci Fi" is `sci-fi`. `search --tag premium --tag sci-fi` keeps assets that have every one of those tags of yours, `--ai-tag glass` filters on AI tags the same way, and the words become optional. Words match both kinds. Results carry them as `userTags` and `aiTags`, and their text as "Your tags:" and "AI tags:" lines. `supplydrop tags` lists your tags with how many assets have each, most used first; `tags --ai` lists the AI's.

Labels say what an asset is for in one game, such as "Key drop sound". Choose a project in the sidebar, open an asset and type under **Label in <project>** (`L` puts the cursor there), press Enter, and go on with the arrow keys. Labels you used before show as buttons, so the same one goes on five punch sounds with a click each; **Label…** does it for a whole selection. An asset has one label per project. Another project's labels stay visible, and **Use here** takes one over. **Only labeled** lists every asset with a label in any project, and words match labels too.

An agent working on the game reads them and puts each asset to use without asking what it is for:

```sh
supplydrop labels --project Game
supplydrop labels --project Game --since 2026-01-31T18:00:00Z
```

The newest label comes first, each with its `labeledAt` time. `inProject` names the project's packages the asset is already in, read from the project at that moment and in lowercase. To bring in the rest, import `file` in Unreal for a sound or picture, and use `fetch --path` for anything else. `--since` keeps labels set after a time, so passing the newest `labeledAt` handled last time leaves only new and changed ones. With no `--server` or `--db`, it asks the running server, or the local catalog if there is none.

To find characters with enough animations, such as enemies with hit reactions, filter by what their skeleton has: `search --kind skeletal-mesh --min-animations 20 --with-animation hit --with-animation death` keeps meshes whose skeleton has at least 20 clips (blend spaces and montages not counted), from any pack, and for each `--with-animation` an animation with all its words in its name or tags (`hit react` finds `HitReact_Back`). Words are optional with these filters. Stock mannequin meshes are hidden unless you pass `--include-mannequin`; other characters sharing their rigs still appear. Each skeletal mesh result has `animations`: its skeleton's clip count and, per `--with-animation`, the animations that match.

Use `search --kind animation --skeleton mannequin --hide-composites` to browse clips on rigs used by cataloged stock mannequins (UE4 Mannequin and UE5 Manny/Quinn) across packs. To find clips or meshes on one exact rig, pass its `Skeleton` metadata value to `--skeleton` instead. The mannequin search groups stock rigs for discovery; it does not verify that clips can be swapped between them. Separate skeleton assets may need Unreal's Compatible Skeletons setup or IK retargeting.

Related matches need the embed step of `import`, which stores a vector per asset from its name, caption and tags using [EmbeddingGemma](https://huggingface.co/ggml-org/embeddinggemma-300M-GGUF) running locally. The first run downloads the model (about 330 MB) to `~/.node-llama-cpp/models`. Rerun `import` after `ingest` or `analyze`; it only embeds assets whose text changed. Search loads the model only when the catalog has embeddings; nothing leaves your machine. Coverage only counts ingested packs; no matches does not rule out assets in packs that were never ingested or meshes with no usable preview.

The render step of `import` draws each model, animation and textured material from its exported files with the page's own 3D viewer in a headless browser (Edge on Windows, otherwise the Chromium named by `SUPPLYDROP_CHROME`), with no Unreal and no download. Each gets a 512 px picture with a transparent background, and each animation also a sheet of six poses spread over its clip, with how far it travels on the ground. They are added to the asset's `media` as `render` and `poses`. Labels wait for an asset's render, since the render may become the picture to label.

Sounds get two steps of their own, from their audio alone: `similar` stores a [CLAP2](https://huggingface.co/laion/clap2-large-audioxl-s1B) vector to find sounds that sound alike, and `listen` writes an [Audio Flamingo Next](https://huggingface.co/nvidia/audio-flamingo-next-captioner-hf) caption ("A sharp metallic squeak followed by a resonant clank") as the sound's caption, so search finds it by what it sounds like. Both run on an NVIDIA GPU through `audio/worker.py`, in the Python environment `audio/README.md` sets up in the folder the `audioModels` setting names; without it the sound steps wait. Captions take about 1.5 s a sound in bf16 with 19 GiB of video memory free, or 7 s in 8-bit with 10 GiB, so for a long run close games and run `import --no-stage`, which opens no editor.

Each step (stage, render, label, embed, similar, listen) records what it made each result from, so `import` only does what is missing: a step runs again when its input changes (a re-exported model, a new thumbnail, an edited caption) or the step itself improves, and a failed render waits for `--redo`. `supplydrop status` counts, per step, the assets that are done, missing, stale or failed, and `none` where the step doesn't apply. `import --redo render` (or `label`, `embed`, `similar`, `listen`, `stage`) does a step again for every asset, and `--pack <listingId>` limits it to one pack; `--redo stage` downloads and exports the pack again, keeping labels whose thumbnail is unchanged.

Unreal sometimes draws a thumbnail while shaders still compile, so the asset shows in its grey stand-in material. When the render is clearly colored and the thumbnail is a third as colorful or less (or there is no thumbnail), the render goes first in `previews`, so the page and the labelers use it. Animations are labeled from their sheet of poses with their name, length and whether they move or stay in place, so the label describes the motion rather than the character. Either change gives the asset a new label input, so the vision lanes label it again on their next run.

Each manifest is a **complete snapshot for one pack key**; re-importing that key removes missing rows. Use distinct keys for different packs or partial exports. Preview files are copied into the catalog's content-addressed cache. Keep a separate project for staging packs, and migrate only selected assets into your game.

### Generate sounds

On Windows, download **Sounds** from **Generate** or **Models**: accept the model's terms on Hugging Face and paste a token when asked. Elsewhere, [set up Stable Audio 3 Medium](../audio/README.md#sound-generation-spike) by hand on an NVIDIA GPU. Generation runs locally and offline. Keep `ffmpeg` and `ffprobe` on the desktop app's `PATH` so it can build and inspect previews.

Set `audioModels` to the models folder in `supplydrop config`. The app looks for `generate\windows\.venv\Scripts\python.exe` under that folder on Windows and `generate/.venv/bin/python` on Linux. Set `generatePython` to an absolute Python executable path if you keep the environment elsewhere. Restart Supplydrop after setup or after changing these settings. For the Windows setup in the audio guide, the model cache is `generate\windows\hub`; otherwise it uses the `hf` cache in `audioModels` unless `HF_HUB_CACHE` is set.

Choose **Generate**, then **Sound**. Select or name a custom pack, and describe a sound. Choose 0.5 to 30 seconds and one to four takes. Takes are mono, so Unreal can place them in the world; turn on **Stereo** (`--stereo`) for music and ambience. The silence around the sound is cut and its loudest moment brought to the same level in every take, so a take can come out shorter than you asked. The optional seed makes a take repeatable with the same model and environment; with a seed set, later takes increment it by one. **Stop** finishes the current preview and skips the rest. With the audio models set up (see `audioModels`), several takes are compared with your description and the best fit is marked; the CLI gives each a `match` score. Play the takes, then click **Pick** next to **Play** for each one you want to save as a WAV in the selected pack. Leaving Generate or starting a new batch discards anything you haven't picked. **Show in Browse** filters to the pack, or open a saved sound and choose **Generate more like this** to reuse its prompt, duration and pack.

Takes are saved as lossless WAVs with JSON sidecars under `generated/<pack>` beside the catalog. Set `generatedSounds` to an absolute folder to use a different location. Only custom packs are valid targets. Keep the WAVs and sidecars together to retain prompts and seeds if you rebuild the catalog. In sound details, **Delete sound** is available for any sound in a custom pack. Confirm **Delete from disk** to remove the original file, its generation sidecar (if present), and the catalog entry. This leaves the pack, other assets, and ordinary imported folders untouched. The prompt is searchable immediately under **Pack and details**; the normal import can caption and index the sounds for similarity later. Opening **Sound** starts loading the model while you write your prompt, unless another model is loaded. The server releases GPU memory when the time set under the model button is over, when Import starts, or when Supplydrop exits. Do not run a separate captioning or generation process on the same GPU at the same time.

```sh
supplydrop packs create "Jail Foley"
supplydrop packs custom
supplydrop generate "Heavy iron key turns and a steel deadbolt snaps back" --pack "Jail Foley" --duration 1.5 --takes 3 --seed 42
supplydrop generated delete "Jail Foley" heavy-iron-key-turns-and_42.wav
```

The CLI uses the running app by default. Pass `--server <port>` to select one or `--db <path>` to run directly on a catalog that no app is serving. Each command returns JSON. Use `supplydrop generate --status` and `supplydrop generate --stop <job-id>` to inspect or stop server jobs. Powered by Stability AI. See the [model licenses](../audio/README.md#model-licenses) for commercial registration, attribution, and the separate Gemma terms.

### Generate props and characters

On Windows with an NVIDIA GPU with 24 GB of memory, choose **Generate**, pick what you want to make and download it; nothing else has to be installed first. On Linux, or to keep the models in WSL, [set it up by hand](../mesh/README.md) and set `meshModels` to the models folder (a WSL path for the Windows app, which then runs it through `wsl.exe`). A description becomes a game-ready mesh in a custom pack, one step at a time.

Choose **Generate**, then **Prop**, **Character** or **Creature**, describe the asset and press **Create**. It appears beside the form and starts drawing. You can add more meanwhile: one draws online while your GPU builds another, and the rest wait in line. Open an asset to see its steps:

| Step | What you do there |
| --- | --- |
| Picture | Pick one of the pictures, change the description or style and draw more, or switch to another model. **Change this picture** redraws it with one thing changed, like "make the lid flatter". |
| Cutout | Check that nothing is missing. Only this part becomes a mesh. |
| Mesh | Turn it around. Build another take, or try the other mesh model on a difficult shape. |
| Game mesh | Cleaned up, unwrapped and textured, rigged for characters, and rigged and animated for creatures. Change the triangles, size, underside, colors or glow without building the mesh again. Then choose a pack and **Save**, or **Save and add to project** to import it into your Unreal project right after. |

It stops for you after Picture and Mesh. **Go on without stopping**, or **Build it in one go** in the form, goes straight to the game mesh and waits there for you to save it. If the mesh has holes it builds up to three and goes on with the most closed one. Every take is kept: picking an earlier one brings back what was made from it, and only steps without a result run again. Assets wait in the list until you delete them, also after a restart, under `generated.drafts` beside `generated` (about 100 to 200 MB each). Deleting one leaves saved meshes alone.

**Fix something**, on the Game mesh step, is for a finished asset with a flaw, like a tail that ends wrong. A saved one gets there with **Fix or change it** in its details in Browse. Say how it should be, and look at the picture shown there. If the picture is right, another mesh is built from it, and the check also looks for what you wrote. If the picture has the flaw too, only that is changed in it and the mesh is built from the new picture. Either way it is a whole new mesh, so other small things can differ too. The old one stays as a take and in its pack, and **Save** adds the new one beside it.

**Mark a bad spot**, on the Game mesh and Mesh steps, changes only one place and keeps the rest exactly as it is. Click the spot on the mesh, make the mark bigger or smaller, and choose **Remove**, for a lump or a second tail, or **Smooth**, for a bump. What is red is what changes. Removing also takes off what it cuts loose, so for a whole part it is enough to mark where it is attached. It takes well under a minute, and the result is another take on the Mesh step: mark more, or make the game mesh from it. What went wrong only in the game mesh, such as a bad animation, isn't on that mesh and can't be fixed there.

**Have it checked**, in the form, compares the pictures and the game mesh with your description. The small [language model](#language-models) does it, and the form says who that is. Step by step you see what it thinks beside each take, and decide yourself. In one go it picks the picture, has others drawn in other words when none is right (up to three rounds), and has another mesh built when the first one is wrong (up to four). For a prop it then has the back drawn too, since that side is made up otherwise. A picture you picked yourself stays. What still fails is left for you to look at. It judges shape and colors apart: colors that are off show as a note. Turn it off to send nothing online, together with a local picture model and a size you enter yourself.

**Glass** comes by itself: TRELLIS.2 says which parts of a prop are see-through, like the panes of a lantern, and the inside behind them is kept. In Unreal it is a pattern of dots that anti-aliasing blends together, so it works with Nanite, but it doesn't bend light. Props made before December 2026 need a new mesh for it.

**Glow** on the Game mesh step gives parts of the mesh a light of their own, like flames, crystals or lit eyes. The mesh models don't know what glows, so it goes by color: the brightest parts glow first, then you pick which of the mesh's main colors do, and how strongly. The plus adds any other color, for parts too small to be among the main ones, like lit eyes. The check turns it on when something in the picture gives off light. A color that is also on another part makes that glow too. In Unreal the glow is the `GlowStrength` parameter of the mesh's material, where you can still change it.

**Colors of the picture** on the Game mesh step corrects what the mesh models get wrong: they come out darker than the picture and drift to other hues. The mesh is lined up with its picture, and every color moves toward the one it lands on, also on the sides the picture doesn't show. If the two can't be lined up, as with a sword that ended up lying flat, only the overall brightness and strength are corrected. It is on for new assets; turn it off to keep the mesh model's own colors.

**Underside** on the Game mesh step paints what a prop looks like from below. The mesh models only see the picture, usually from above, so a flat lid or sign gets a dull guess there. Describe the surface, like "plain weathered planks", and FLUX.2 klein paints it on your GPU, in the colors of the mesh. It adds under half a minute. Leave it empty for things that already look right from below, such as a stool: parts hidden behind legs keep their old color.

**Creatures** are animals with their own skeleton and animations. **Built like a** picks the closest animal, which sets the body, the teeth and how it moves. Animals with paws (wolf, lion, bear, badger, rat) have 13 animations: idle, walk, trot, run, bite, swipe, pounce, howl, hit, death, eat, headbutt and rear. Those with hooves (horse, deer, bull, boar) gallop, and kick instead of swiping and pouncing. A lizard walks, runs, bites, whips its tail, threatens, eats, gets hit and dies; a snake slithers, dashes, strikes, rears up, eats, gets hit and dies. Spiders, ants and beetles walk, run, bite, threaten, eat, get hit and die on their back with their legs folded; a spider also stabs and leaps, an ant stings and a beetle tosses with its head. A scorpion walks, runs, grabs with its claws, stings over its head, threatens, eats, gets hit and dies. A wasp, which also suits bees and flies, idles, walks, eats and threatens on the ground, takes off, and hovers, flies, bites, stings, gets hit and falls dead in the air, or lands. Its root stays on the ground while it flies, so the game only has to move it. A dragonfly does the same but darts, and grabs its prey out of the air instead of stinging. The wings of wasps and dragonflies are see-through, with darker veins. Birds, bats and wyverns stand on two legs: they idle, walk, eat, bite and threaten on the ground, take off, hover, fly, glide, attack with their talons, get hit and die in the air, and land. A bat also hangs upside down, and a wyvern whips its tail and breathes fire (the flames are up to your game). Griffins, pegasi and dragons do everything the four-legged animals do with their wings folded, and also take off, hover, fly, glide, swoop down to attack and land. Raptors, rexes and ostriches run on two legs, bite, threaten and pounce, stomp or kick. Triceratopses, stegosaurs and sauropods stomp, roar and swing their tails; a triceratops also gores, and a sauropod sweeps with its long neck and eats from the trees. A hydra has the same long neck with fangs. A crab also runs sideways, grabs, slams and raises its claws. A moth flies like a wasp with slower beats, rams and shakes out dust. Centaurs, nagas and arachnes are human from the waist up: they slash, thrust, shoot, throw and cast with empty hands, so your game can put a weapon in them, while the animal below moves like its kind. Pick the build by body and describe the rest: a manticore is built like a dragon, a harpy eagle like a bird. **Heads** gives an animal with a neck two, three or five heads, for a cerberus or a hydra: describe and check the picture with one head, the others are copied from it on the Game mesh step. Each has its own joints and timing. On the Game mesh step you can change the build to another animal with the same body, but not from a wolf to a snake: the picture was drawn for that body. Choose what plays in the corner of the 3D view. In Browse a creature opens as a page with all its animations as cards, like any other character. Feet don't slide when the game moves the creature at the speed saved for each animation under `clips` in the `.glb.json`. If two legs are fused, a leg is missing, wings are not clear of the body or a leg is put together wrong, the Game mesh step says so: build another mesh take. **Add to project** brings its skeleton, every animation and its materials. For the animals with paws or hooves, also those with wings, the skeleton and some of the motion come from the [Khronos Fox](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox) (CC BY 4.0), so credit it when you publish a game with them.

**Longest side** is how long a prop or creature really is, however it lies: the length of a key or plank, not its thickness, and nose to tail for an animal. For a spider or insect it includes the spread legs, and for anything with wings it is usually the wingspan. Leave it empty and the small [language model](#language-models) estimates it from the description and the picture, with everyday sizes to compare to, after the mesh is built. Both are sent to it for that, also when a local model drew the picture. The details of every mesh show its width, depth and height.

**Height** is how tall a character stands, estimated the same way and 1.8 m when that fails. The mesh and its bones are made that tall, so a goblin and an ogre play the same animations in their own size. Characters saved before December 2026 are all as tall as the mannequin; remake their game mesh to change that.

**Used as** says how a game places a prop, which decides where its origin is: the middle of the base for what stands or is held, the top for what hangs, the back for what is on a wall, and the hinge side for doors and lids. It is guessed with the size.

**Skins** are other looks for a mesh you saved: the same key in gold, the same goblin in blue. Open the mesh in Browse, or its Game mesh step in Generate, press **New skin** and describe the look. FLUX.2 klein paints over its picture, then TRELLIS.2 paints the mesh to match, all on your GPU, in two to three minutes. The shape, size and triangles stay. Pick a picture, look at the result and save it like any asset; it becomes a mesh of its own, and the details of each show all the looks to switch between. Sides the picture doesn't show are made up, so paint another take if the back is wrong. If the original glows, check **Glow** on the Game mesh step, since the colors are new. It needs a mesh made by TRELLIS.2 that still has its local master.

**Quality** in the form sets the detail of the mesh model and fills in the triangle budget below it, which you can change; each has its own setting on its step later. **Draft** is quick and rough. **Standard** and **High** use full detail. A prop starts with 5,000, 10,000 or 20,000 triangles, a character with 30,000, 60,000 or 90,000, a creature with 20,000, 40,000 or 60,000. The detailed mesh everything is baked from always has up to a million triangles. From 20,000 triangles a prop's game mesh also follows it more closely, so carved grooves and straps stay clean up close.

To make assets that belong together, choose the project at the top, then **Notes for…** in the same menu. Its notes are added to every description, its **Style** replaces the style in the form, and up to three **Example pictures** of finished assets show how new ones should look. A persona does the same for a character's habits. Both are kept with the catalog, so every browser has them, and so does the CLI: `--project Breakwater --persona "The Veteran"` works for assets, collections (project only) and sounds.

| Model | Draws or builds | Good to know |
| --- | --- | --- |
| OpenAI | Pictures | Used once you choose it, and from then on until you choose another. Sends the description, and for characters and creatures the pose picture, to OpenAI through Codex, signed in to ChatGPT on the machine that runs Supplydrop, and uses that plan's limits. |
| FLUX 3 Klein, HiDream-O1, FLUX.2 klein | Pictures | Run on your GPU and send nothing. The first two need about 20 GB of free GPU memory. |
| TRELLIS.2 | Meshes | The default. |
| Pixal3D | Meshes | Follows the image more closely. |

**Models**, above the list, shows all of them with size and license. Turn off the ones you don't want to see in the form, or download another one: FLUX 3 Klein (26 GB), HiDream-O1 (41 GB) or Pixal3D (27 GB, and up to half an hour of compiling). A download goes on while you use the app, and continues where it stopped after a cancel or restart. For FLUX 3 Klein, accept its license on Hugging Face and run `hf auth login` in WSL first. Removing a model means deleting its [folder](../mesh/README.md#other-models).

**Downloads**, at the bottom of **Models**, shows which folder the model files are in, how big they are and what is free there. **Change folder** moves every downloaded model to another folder, also a Windows one like `D:\models`, and later downloads go there too. Models that were in other folders move along. It can be cancelled and continued, and every model keeps working meanwhile, but nothing can be generated until it is done. Models load several times slower from a Windows drive. Python environments stay in `meshModels`, and FLUX.2 klein stays in the Hugging Face cache it shares with the sound models.

Choose both models in the form; each can be changed on its step later.

**The model button** beside the tabs says which model is loaded and when it unloads. One is loaded at a time, for pictures, meshes, motion and sound together, and it stays for the next job, since loading takes from a few seconds to a few minutes. Open it to see how full the video memory is, unload the model, load another one ahead of time, or choose how long one stays after the last job: not at all, 10 minutes, an hour or always. A job that needs another model always gets it. Only FLUX.2 klein draws beside a loaded mesh model, which waits in system memory (about 20 GB), and leaves again after. Stopping a step of an asset or motion unloads its model.

**Jobs that need the same model run together.** With motions and sounds waiting, all motions run before the sound model loads. **Activity** shows the order, and **Group by model** there turns this off.

From the CLI, with the app running:

```sh
supplydrop draft new "An old wooden treasure chest bound with rusted iron bands" --kind prop
supplydrop draft change <id> 'make the lid flatter'
supplydrop draft change <id> 'make the lid flatter' --auto       # and build the game mesh from it
supplydrop draft fix <id> 'the handle is torn'                   # the picture is right, so only build another mesh
supplydrop draft part <id> 'the lid'          # a new asset, drawn from the same picture so it fits the rest
supplydrop draft new "A gaunt grey wolf" --kind creature --build wolf --size 1.6
supplydrop draft new "A lantern that fits this room" --kind prop --images openai --reference ./room.png   # props only
supplydrop draft new "A lantern that fits this room" --kind prop --images openai --reference ./room.png   # props only
supplydrop draft pick <id> image <take>      # ids are in the JSON each command prints
supplydrop draft run <id>                    # cutout and mesh; again for the game mesh
supplydrop draft head <id> 5                 # puts another of the 8 heads built for a character, centaur, naga or arachne on its mesh
supplydrop draft set <id> --triangles 20000 && supplydrop draft run <id> --step finish
supplydrop draft set <id> --glow 3 && supplydrop draft run <id> --step finish   # the brightest parts; 0 turns it off
supplydrop draft set <id> --glow 3 --glow-colors '#41b4a8,#43cab9'                 # colors from the take's "palette"
supplydrop draft set <id> --underside "plain weathered planks"                    # paints it; "" keeps the mesh model's guess
supplydrop draft set <id> --match-colors off                                       # keeps the mesh model's own colors
supplydrop draft set <id> --back on                                                # draws it from behind too; on by default for characters
supplydrop draft set <id> --size 0.8      # meters of the longest side, or a character's height; "auto" estimates it again
supplydrop draft set <id> --pivot hangs   # or stands, wall, door, lid: where a prop's origin is
supplydrop draft save <id> --pack "Dungeon Props"
supplydrop draft new "polished gold" --skin-of "Dungeon Props/iron-key_1.glb"     # another look for a saved mesh
supplydrop draft new "a wooden stool" --kind prop --style "Bright cartoon" --auto --pack "Dungeon Props"   # --unchecked skips the check
supplydrop draft models                      # what --images and --mesh-model accept
```

For an artist-directed character, copy the pose guide from the [mesh setup](../mesh/README.md): `cp "$MESH_MODELS/mannequin/pose-open.png" ./pose-guide.png`. Only use a reference you may share with the chosen image tool. Outside Browse, ask for a pose edit with Codex image_gen or another tool you trust:

> Match this front-facing A-pose and joint positions. One full-body [character], [distinctive silhouette and materials]. Show both feet and hands, with clear space between limbs and torso. Neutral diffuse light, plain contrasting backdrop, no floor shadow, no text or props. Leave a narrow margin all around.

For props, omit the guide and ask for a single three-quarter view. Reject cropped feet, fused limbs, hidden handles, strong highlights and shapes that disappear at thumbnail size. Save the best take as PNG. In the CLI, use `draft new ... --image ./take.png`.

```sh
supplydrop models                # which model is loaded, and the jobs that wait for theirs
supplydrop models load kimodo    # or: trellis2, pixal3d, flux2, flux3, hidream, audio
supplydrop models unload
supplydrop models list           # every model Generate knows, installed or not
supplydrop models install pixal3d
supplydrop models off hidream    # or: on
supplydrop models folder         # where the downloads are, and their sizes
supplydrop models move /mnt/d/models
```

`--auto` goes through every step without stopping, and with `--pack` it saves the result too. Mesh jobs wait for sound generation and import to finish, and the other way around, since all of them need the GPU.

Check the saved `.glb.json` for `imageOrigin`, `imageSeed` (if known), selected reconstruction seed, requested and actual triangle counts and warnings in `delivery`. An unknown image model is null. Older packs may lack these fields. Check the mesh in motion and from behind before accepting it; the automatic checks cannot certify anatomy or catch all holes.

Each mesh is saved in the pack as a GLB for Browse, an FBX for Unreal, its Blender render, the reference image and a JSON sidecar with the prompt, models, seed pick and, for characters, the rig fit. Props are static meshes; characters are skeletal meshes.

#### Change the delivery without regenerating

Every saved mesh keeps the inputs it was made from. In asset details choose **Check local master** to see the total disk use, change the target, or permanently remove the master and cached exports. The GLB and preview stay lightweight. Only the active FBX and its delivery receipt change, not any existing Unreal import.

```sh
supplydrop master inspect "Dungeon Props" chest_1.glb
supplydrop master export "Dungeon Props" chest_1.glb --triangles 75000 --route direct
supplydrop master export "Dungeon Props" chest_1.glb --triangles 5000
# Irreversible: keep only the currently active delivery and portable pack files.
supplydrop master purge "Dungeon Props" chest_1.glb
```

Use the exact GLB name. Props allow 5,000 to 75,000 triangles at 2K, characters 30,000 to 120,000 at 4K, creatures 20,000 to 120,000 at 2K. Try 45,000, 60,000 or 90,000 for characters. `grid` is the default route; `direct` bypasses the voxel rebuild and refit and can tear thin surfaces. Review the actual triangle count, warnings, silhouette and motion before use. Selecting the original grid target restores the exact first FBX. A cached recipe reuses its bytes; a new recipe runs simplification, Blender and character checks, never an AI model. GPU simplification alone is not bit reproducible. If an export was interrupted, inspect the master to recover before fetching.

Back up the sibling `generated.masters` directory alongside `generated` (for a configured root, append `.masters`). IDs travel in `.glb.json`, so renaming a pack within that root and rescanning keeps its master. Moving to another root requires moving the matching ID directory too. Purge before deleting a pack by hand; removing it from the catalog does not erase files. Old packs, copies without masters and purged builds still fetch their active FBX. Missing masters are never recreated automatically.

#### Import into Unreal

Normal fetch never replaces an existing generated folder. Do not delete one to change quality: placed actors and material overrides may depend on its paths. All of them use one material, `Generated/M_Generated`, which the first import makes. Change it, and every generated asset in the project changes. For master-backed imports, Unreal records the master ID, FBX checksum, material slot, rig paths, Nanite state and package checksums in `Saved/Supplydrop/Imports` inside the project. This local receipt is not a backup. Clearing `Saved` loses the baseline, not the imported assets.

**Update in Unreal (Windows UE 5.9, including WSL):** Back up or commit the project. Set `SUPPLYDROP_UNREAL_EXE` to `UnrealEditor.exe` (its `/mnt` path in WSL) before starting the configured server or CLI. Close the target project and keep it closed until the job finishes. Export the desired quality, then choose **Add to project** on one generated mesh. For an unchanged matching import, review the destination and triangle count, confirm the project is closed and choose **Update in Unreal**. An edited package, missing receipt, changed rig or different master blocks replacement. For characters, the configured skeleton and post-process assets must share a dedicated directory below `/Game/<pack>` containing their dependencies (up to 1 GiB). Older imports without matching receipts are not eligible.

```sh
supplydrop fetch --server 4317 --project Trial --pack "Dungeon Props" --path chest_1.glb
# Inspect the plan. The normal add is blocked. Only after approval, use its review.token:
supplydrop fetch --server 4317 --project Trial --pack "Dungeon Props" --path chest_1.glb --update TOKEN --apply
```

Two headless editor runs build and reload the replacement in a private scratch project. The update keeps the path of the mesh and its material instance, the slot and the Nanite setting. It replaces the mesh, instance and textures, not scene files. An import from before the shared material moves to it, and the result lists the packages that are gone. It does not check visual quality. Reopen the project and inspect the result. To undo a quality change, restore the cached earlier FBX and approve another update. A failed swap rolls back. After a process interruption, leave the project closed, keep `Saved` intact and use **Recover update** (or the recovery plan’s token) before trying again. Never run two tools against the same project simultaneously.

`fetch` imports generated meshes and motions through the project's own editor, so open the project in Unreal first. For generated props only, use `--nanite on` or `--nanite off`, or the corresponding Add dialog choice. The default `inherit` leaves Unreal's decision alone. This never toggles character Nanite or changes project settings. Each mesh gets a fresh folder under `Generated/<pack>`, under the project's `packsFolder` when it has one, and its materials are two-sided. Fetch activity and CLI results report the imported Nanite setting, not a project-wide preference. If Unreal reports invalid bind poses, check the time-zero fallback in the editor Output Log and inspect the running animation before accepting the character. Log detection is best effort; a custom or buffered editor log can hide warnings. For characters, set the skeleton and post-process Anim Blueprint in the project's `supplydrop.json`:

```json
{ "characterSkeleton": "/Game/Characters/Mannequins/Meshes/SK_Mannequin", "characterPostProcess": "/Game/Characters/Mannequins/Rigs/ABP_Manny_PostProcess" }
```

In **Packs**, choose **Generated**, **Folders** or **Fab** to narrow the menu without losing selections. Use **Select all** (or **Select all Generated** / **Select all listed** when narrowed) to check or uncheck every pack shown. Open a character to see every clip that fits it, from any visible pack: click one to play it right there, and use the up and down keys to go on. Open a clip to see every character that fits it as a row of pictures, and click one to move the clip to it. Clips and characters fit when they share a skeleton, or when both have the bones of Epic's UE4 or UE5 mannequin, as every generated humanoid does. One made for the other mannequin is marked UE4, UE5 or **Close match**: the body moves right, but check hands and weapon grips. This is a Browse preview, not Unreal retargeting.

New character builds use the rigged FBX for their catalog preview and keep the pose the character was fitted in. For an older retained character, select **Prepare animation preview** or run `supplydrop master preview <pack> <file.glb> --server 4318`. This requires the WSL Blender setup and a verified FBX. It refreshes the catalog model only; the original GLB, FBX and Unreal assets stay unchanged.

To animate a character, open the **Motion** tab on the Generate page. Describe one motion in one sentence, choose how long it is and how many takes you want. The takes play side by side on Manny; save the ones you like to a custom pack. Each says so when it clearly misses the description. Takes stay in the list until you delete them. This needs Kimodo, see [motion/README.md](../motion/README.md).

From the CLI, with the server running. It saves the take without warnings, and the others stay on the Generate page:

```sh
supplydrop generate motion "A person draws a sword with the right hand" --duration 3 --pack "Guard"   # --loop, --project and --persona too
```

To save a motion made elsewhere, choose a custom pack and give its GLB, description and seed:

```sh
supplydrop generated motion ./take.glb --pack "Guard" --prompt "Take two steps forward and look over the right shoulder" --seed 83
```

It becomes an animation in that pack, plays on Manny or any character with his bones in Browse, and appears in the list of clips on those characters. The file must be on the UE5 Manny skeleton. Only the skeleton and the motion are kept, not the body in the file.

To add a saved motion to a game, set `characterSkeleton` in the project's `supplydrop.json` as above, open the project in Unreal and choose **Add to project** (or use `supplydrop fetch`). It becomes one animation in its own folder under `Generated/<pack>`. A motion that travels moves the character when the game uses root motion (a montage, or **Root Motion from Everything** in the Anim Blueprint) and stays in place when it doesn't. The skeleton has to be UE5 Manny's: Supplydrop compares every bone on every frame in the editor, and imports nothing when one is out of place. This needs the Blender in `meshModels`. Tested with Unreal 5.9.

To make several assets that belong together, choose **A set** above the form, describe it and press **Plan the set**. The smart [language model](#language-models) writes a list for you to correct; nothing is made until you press **Make**. Each asset is then drawn, built, checked and saved to the pack on its own, also after a restart. What failed is under **Failed**, where one button tries all of it again. A set has no parts that fit each other, like a chest and its lid: use a collection for those.

For an unattended collection, keep the updated Browse server open on the GPU machine. Run the updated CLI in WSL on that same machine. The smart [language model](#language-models) plans the designs and the small one checks the results, so the brief goes to the first, and the pictures and renders to the second. `--vision` picks another model for both. Pictures come from the model that drew last on this server. If that is OpenAI, local FLUX.2 klein takes over once Codex reaches its limit. Repeat `--images` to name your own order of models, like `--images flux3 --images flux2`, and pick the mesh model with `--mesh-model`; `supplydrop models list` has the ids. `--images local` is FLUX.2 klein and never draws with OpenAI. Do not run a second catalog writer.

```sh
supplydrop generate collection 'Ten distinct medieval dungeon keys, one per faction, 15 cm tall' --kind prop --pack 'Dungeon Keys' --count 10 --server 4318 --auto
```

Use one kind per collection. The brief can also be a specific list. `--count` enforces the number of designs (1–50). The server creates the pack if needed. Every design is an asset on the Generate page, with all its steps, and only reaches the pack once it passes two checks: each picture must show exactly what was asked for (the right part, the right number of legs or hooks, open or closed), and the game mesh must match its picture, without holes or loose pieces. Parts of one prop, like a chest and its lid, are drawn from the same picture of the whole, so they fit. A design that gives off light also gets a glow: Claude picks which of the mesh's colors are on the glowing parts. A lid or another prop whose flat underside shows in the game gets it painted. If no picture passes, it is drawn again in other words, up to three rounds. If a mesh fails, another is built from the same picture, then from the next good one, up to four. A design that never passes is left on the Generate page with the reason at each take, where you can change it, go on from any step or save it anyway. No automatic Unreal import.

The collection report's `usage` array records completed vision turns by stage (`plan`, `picture`, `glow` or `mesh`) and item. Cached input tokens are part of input tokens, not extra tokens. These counts exclude drawing with OpenAI, Factory, unrelated sessions and local GPU work; they are not subscription percentages.

The CLI must stay running. It works on three designs at a time, so one can be drawn or checked while the GPU builds another; the number in front of each progress line is the design's. It writes its report under `collections` beside its config; each item names its `draft`, for `supplydrop draft show <id>`. Replace `--auto` with `--status` for the saved report. Rerun with the same arguments on the same machine to resume interruptions; do not run multiple coordinators. The model, `--quality` and `--triangles` options apply to designs not started yet and can change when you resume. A disconnected server job can finish in the meantime. `--run another-name` intentionally starts a new collection. Exit status is nonzero if any item is unresolved.

To generate a batch overnight with [factory](https://github.com/Soleone/factory) on the GPU machine, queue the
`asset-batch` blueprint (a workwork blueprint of the user's, with Kind, Assets, Pack and Style as parameters). It needs
no repo: on the factory page use Add work → Blueprints → **Run on…** → **No project**, or
`factory add --blueprint asset-batch --machine --parameters '{"Assets": ["..."]}'`.

### See how a mesh was made

The details of a generated mesh show its description, models, seeds and triangle counts. If it was made step by step or by a collection, they also show every picture that was drawn and what the check said, and **Fix or change it** goes to the Generate page, where any step can be redone. Deleting an asset there removes its steps, not the saved mesh.

### Audit 3D material coverage

```sh
supplydrop audit-materials > material-audit.json
supplydrop audit-materials --pack <listingId> --path '/Game/Pack/SM_Prop.SM_Prop'
```

This reads the catalog and stored GLB headers, not Unreal. The report counts meshes per pack as covered, partial, uncovered, without a model or unreadable. Findings name the affected bindings, such as a missing bake, missing catalog material, ambiguous material name, an engine material or a slot without color media. Specifying exact paths includes findings for those meshes even when covered. Counts under `reasons` count meshes, not primitives, and can overlap. Covered means a color source is present, not that the pixels match Unreal. Intentionally grey materials and FX meshes colored by a component or particle-system override need visual review, not blanket re-export.

### Backfill existing mesh previews

```sh
supplydrop audit-materials > material-audit.json
supplydrop backfill-materials material-audit.json                         # read-only plan
supplydrop backfill-materials material-audit.json --limit 2 --apply       # two packs, not two meshes
supplydrop backfill-materials material-audit.json --apply                 # all remaining eligible packs
```

Use the updated `unreal/fab-windows.mjs` worker and the usual `stageWorker`, `scratch`, `cache`, and `unrealExe` settings. Use Windows Node on a Windows catalog. The backfill takes the import's scratch-editor lock and works only from the supplied report: it does not sync Fab or start normal imports or labeling. It still needs to install each selected pack in scratch, but exports only the selected meshes, baking on the mesh (`USE_MESH_DATA`). It does not change the default exporter used for new imports.

Start in a separate catalog with an exact `--pack` or repeated `--path` to select known examples. To opt in a covered or manual-review mesh, request it explicitly in both the audit and the backfill via `--path`. Engine-material references, meshes without a model in the audit, and non-Fab sources are not automatically queued. A bake must supply color evidence for every primitive before it replaces the old model. This protects existing partial coverage, but is not proof of visual fidelity. Compare browser renders with Unreal's thumbnails before expanding the batch. FX overrides and Unreal-only shading may still need manual review.

The command changes model previews by `(pack, path)` and preserves asset rows, thumbnails, labels, and the dependency graph. It marks renders for patched meshes and same-pack animations on their skeletons for the next normal import (`supplydrop import --no-stage` if no downloads are wanted). It reports successes and failures as JSON. Keep the same report and rerun to resume after interruption; already-applied meshes are skipped and failures keep their previous models. If a failed pack keeps taking a slot in a limited batch, use `--pack` to continue with another pack. An ordinary full restage replaces the model from the ordinary exporter, so rerun the backfill if the gap returns. Never ingest a targeted export as a complete pack manifest.

### Settings

The cog beside the theme picker opens **Settings**: who describes your assets, Unreal and the folders for Fab, what to generate, and where everything is kept. Changes take effect right away, or once what is running is done. With an empty catalog, the page starts with these questions instead.

They are kept in the settings file, which also holds a few the page doesn't show and which you can edit by hand. Restart Supplydrop after that.

`supplydrop config` prints where the settings file is (`~/.config/supplydrop/config.json`, or under `$XDG_CONFIG_HOME`) and what it holds. Put the values you would otherwise type on every run there, as absolute paths:

```json
{
  "db": "/mnt/d/workspace/supplydrop/catalog.sqlite",
  "port": 4318,
  "stageWorker": "/path/to/supplydrop/unreal/fab-windows.mjs",
  "scratch": "/mnt/d/workspace/supplydrop/scratch",
  "cache": "/mnt/d/workspace/supplydrop/cache",
  "unrealExe": "/mnt/d/path/to/UnrealEditor.exe",
  "audioModels": "/mnt/d/path/to/audio-models",
  "vision": ["codex:gpt-6-luna:medium", "claude:claude-haiku-5-5:medium"],
  "limits": { "codex": { "windows": 2, "reserve": 10 }, "claude": { "windows": 2 } },
  "llms": {
    "smart": ["claude:claude-sonnet-5-5:medium", "codex:gpt-6.2-sol:medium"],
    "small": ["claude:claude-haiku-5-5:medium", "codex:gpt-6-luna:medium"]
  }
}
```

`vision` lists the labeling lanes. `limits` sets, per provider, how many 5-hour usage windows a lane may use in one run (`windows`; 1 stops at the first limit, unset waits for every reset) and the percent of each window left for other apps on the same account (`reserve`), read from the usage Codex reports, and for Claude from the numbers behind Claude Code's `/usage`. The reserve covers the weekly window too, scaled by the time left in the week (10 with half the week left keeps 5%), so the quota of a week about to reset is used; a lane held by it stops for the run, since that reset is days away. `parallel` (default 1) is how many batches a lane sends at once: a lane mostly waits on the model's reply, so 3 labels about three times as fast until the quota runs out. Every command then uses them, so `supplydrop serve` alone opens the page ready to add assets to projects, and `import` stages with that worker. A flag still wins for one run, and `SUPPLYDROP_DB` wins over `db`.

Claude Code has no command for its usage, so the app asks Anthropic with the sign-in Claude Code keeps in `~/.claude/.credentials.json`, and only when a `vision` lane uses Claude. Only Claude Code renews that sign-in: if the ring shows `?`, open Claude Code once.

Quota reads are shared within each `supplydrop` process and refreshed on demand per provider, after 60 seconds for Codex and 5 minutes for Claude, plus 0–10 seconds of random delay. On HTTP 429, the app waits for `Retry-After` (at least 60 seconds), or backs off from 10 minutes to an hour if the header is missing, invalid or `0`, then adds a random 5–15 seconds. During the cooldown, the last successful quota reading is used if available. The usage rings fade once a reading is over 7 minutes old and show `?` after 30 minutes; the tooltip keeps the old numbers.

#### Language models

Generating asks for a model by role, and `llms` says who fills it. The agent chosen in **Settings** fills both, and nobody does until one is chosen or listed under `vision`. These are the defaults of the agents in `vision`:

| Role | What it does | Without it |
| --- | --- | --- |
| `smart` | Plans a collection or a set from its description | No collections or sets |
| `small` | Checks pictures and game meshes, estimates sizes, finds the colors that glow | Pick and check yourself, enter sizes, choose the colors that glow |

Each is a list of `provider:model:effort`, the first choice first. The next one is asked while the one before isn't installed, isn't signed in or is at its usage limit or out of credit; any other failure shows as it is. `codex` uses your ChatGPT plan and `claude` your Claude plan. `pi` reaches every provider Pi is signed in to, with the name from `pi --list-models`, like `pi:openrouter/particle-ai/particle-1:free:low`; it can cost money per use, and a `small` model has to see images. Restart Supplydrop after a change.

Meshes, cutouts, motion and sound never use a language model, and neither do pictures drawn on this machine. Labels of imported packs use `vision`, whose lanes work side by side. The assistant panel, and suggestions from a project's notes, let you choose in the app.

### Browse and pick in a web page

```sh
supplydrop serve --db /path/to/catalog.sqlite   # http://127.0.0.1:4317/
supplydrop picks tavern --db /path/to/catalog.sqlite
```

`serve` opens a local page (bound to 127.0.0.1) showing a themed thumbnail grid (press `T` for themes) with search, kind and pack filters. An empty search lists everything, meshes with images first, so packs without captions can still be browsed by eye. Click an asset to see its caption, AI tags, your tags, exact Unreal path and Fab link, and add it to a named pick list. `picks <list>` prints that list in the same JSON shape as `search`, so you can tell an agent "use the assets in my tavern list". `picks` alone lists the lists.

For a temporary selection in Grid or List, drag a box from a gap or margin. For a range, click the checkbox in the first asset's corner, then Shift-click the last. Ctrl/Cmd-click also adds or removes individual assets. Use **Copy references** or Ctrl+C / Cmd+C to copy one path and pack key per line. You can also drag any selected card into a prompt that accepts text drops. None of this changes your pick lists.

An agent can run `supplydrop selection` to read the latest selection as JSON (`pack`, `path`, `name`). It uses the configured port or 4317; pass `--server <port>` for a different running server. The server keeps the most recent update from any tab in memory. Opening or reloading the browser page starts with an empty selection.

### Manage packs and inspect storage

Open **Packs → Manage packs** to star, hide, or pin a pack. Favorites are independent of asset pick lists. Hidden packs are excluded from normal search, but remain in the **Hidden** view and can be unhidden. A pin keeps the original staged Content past the normal 24-hour idle limit. Setting a pin does not start a download or stop Fab's own cache eviction. Unpinning restores the 24-hour idle limit; it is not an immediate delete. Use **Remove kept copy** to free the staged files now. The confirmation shows the measured `Content` size, and the pack stays pinned if it was pinned before. Removal does not change the Fab cache, Launcher Vault, catalog data, or files already copied into a project. It refuses to run while the scratch editor is in use. **Search these packs** uses the current view (and, if entered, the pack-name filter) for asset browsing.

```sh
supplydrop packs --scope downloaded --server 4317
supplydrop packs --query 'old town' --server 4317
supplydrop packs '<pack-id>' --server 4317
supplydrop packs set '<pack-id>' favorite true --server 4317
supplydrop packs set '<pack-id>' hidden false --server 4317
supplydrop packs set '<pack-id>' keep true --server 4317
supplydrop packs remove '<pack-id>' --server 4317
supplydrop packs download '<pack-id>' --plan --server 4317
supplydrop packs download '<pack-id>' --server 4317
supplydrop search 'crate' --pack-scope favorites --kind static-mesh --in name,caption --server 4317
```

To see what kinds of assets are in a pack, select it in Browse and open **Kinds**. The counts honor pack, pack scope, tags, skeleton, and other non-kind filters; they ignore search words, meaning matches, and selected kinds so you can compare kinds before choosing one. `supplydrop search --pack '<pack-id>' --with-coverage --server 4317` reports the same counts in `kindCounts` (omitted kinds have zero matches), separate from the existing catalog coverage report.

`packs --scope` and `search --pack-scope` accept `all`, `favorites`, `downloaded`, `pinned`, `hidden`, and `including-hidden`. `search --in` takes `name`, `caption`, `tags`, `source`, and `meaning` as a comma-separated list; `--text-only` still selects all non-semantic fields. A scope composes with `--pack` and `--kind`. For a direct CLI run without a server, use the same `--db` and configured cache (or `--cache`) as the app.

The inventory recognizes non-empty ZIP files in Fab's listing-ID cache folders. It measures those folders separately from the app's referenced thumbnails and preview media. A cached pack is not a guarantee of offline staging; other cache formats, locations, or unreadable files can be unknown. List totals count shared referenced previews once, exclude unreferenced files and the shared database, and report the number of fully measured packs. The Windows app can open verified folders in Explorer. The inventory itself never deletes files. The separate `packs remove` command reports `freedBytes` (the kept `Content` file sizes) and whether the pack is still `pinned`.

Choose **Download for later** on an indexed Fab pack to install into a scratch project and keep the resulting Unreal files without choosing a game project. The confirmation shows the estimated download (or unknown), destination, and free space on the destination drive. It pins by default; uncheck **Keep past the 24-hour idle limit** or pass CLI `--no-pin` to let the idle limit apply. The CLI accepts `--plan` to check the destination and estimate without staging, or direct `--db` with the stage worker, scratch and cache settings. `serve` and direct downloads accept `--min-free-gib` (default 10). Downloads share Fetch activity and its Stop control. They may wait for imports or earlier fetch jobs. **Ready to fetch** means a kept copy is available; the Fab cache alone is not proof. The Launcher Vault is not used until a compatible Unreal download and its revision can be verified.

### Fetch picked assets into a project

Use `fetch --apply` to copy an asset into a game project. The `import` command builds the asset catalog; it does not add assets to your game.

From WSL, if `supplydrop serve` already has the catalog open, use the server instead of opening the database yourself:

```sh
supplydrop fetch --server 4317 --project Game --path '/Game/Pack/SM_Crate.SM_Crate' --apply
```

Use the project name registered on the server. Leave off `--apply` to preview the copy first.

```sh
supplydrop projects add /mnt/d/path/to/Game/Game.uproject
supplydrop fetch --list tavern --project Game
supplydrop fetch --path /Game/Pack/SM_Crate.SM_Crate --path /Game/Pack/SM_Bench.SM_Bench --project Game
```

`projects add` takes a `.uproject` file or its folder, as a WSL or Windows path, and lists it under its name; `projects` prints the list and `projects remove <name>` takes one off. `--project` takes a listed name or any `.uproject` path. The page has the same list in its sidebar, and adds an asset or a pick list to the chosen project after showing the plan, when `serve` gets the same `--stage-worker`, `--scratch` and `--cache` as `--apply`. One add runs at a time, and the page shows its progress.

Choose a project in the page's sidebar to mark the assets it already has with a folder, and click **Whole project** below it to browse just those, with the usual search, filters and previews. The project's `Content` is read when you choose it. Pack assets are found by path, generated meshes by their import folder, and sounds from folders by the MD5 of the file Unreal imported, whatever they were renamed to. A pack asset moved or renamed inside the project isn't recognized, nor is a sound edited before import. The page says how many of the project's files aren't in the catalog.

The sidebar also lists the project's groups, and a row above the results narrows a group to one part of it. **Places** answers what is in an area: choose the area, then a place in it. **Inventory** answers what the game has: choose Enemies, Items, Weapons or Things, then one of them, or for items a kind such as Key. A choice none of whose entries is in an area is marked "not placed". Each shows the catalog assets its packages lead to, and leaves out textures and materials until you choose them under Kinds.

This comes from the game as saved, so nothing is kept up by hand. A project without these names has no such groups:

- Areas and places are outliner folders named `area.<name>/<place>` in a level with one file per actor. An area also has the items and weapons its actors name by id, such as the `item.cell-key` of a lock or pickup, and what those ids lead to in `data/world.json`, such as a crate's loot table or an enemy's weapon and loot. Loot a whole area gives isn't included.
- Enemies, items and weapons are data assets named `DA_<Name>` directly in an `NPCs`, `Items` or `Weapons` folder. Items are grouped by their `kind` in `data/world.json`, such as **Key**; an item without one is listed by its own name.
- Things are the game's own C++ actor classes: those placed in the `things` and `dressing` folders of a place (`area.<name>/<place>/things`), and those with a Blueprint named `BP_<Name>` directly in a `World` folder, placed or not. A `DA_<Class>Kit` in that folder adds what the class can be set to, such as every light source preset.

An animation retargeted inside the project shows its original from the pack.

Below **Whole project**, **Used elsewhere** has what the game uses outside those groups, such as the player's hands or the sky, and **Not used** what nothing of the game leads to: not its own content, a level's placed actors, its C++ code or its settings. A pack's demo content using an asset doesn't count. Treat Not used as candidates and check the references in Unreal before deleting: code that puts a path together from parts, and changes you haven't saved, aren't seen. An asset's panel lists the groups it is in, and choosing one browses that group.

**Remove from the project** is on the cards and panel of assets the project has, and on a selection. Close the project in Unreal first. The dialog lists every file that would leave: the asset's own, and pack files such as materials and textures that nothing else uses then. An asset something still names stays: another package, a placed actor, or a file in `Source`, `Config`, `data` or `scripts`. In a selection the rest can still go. With one asset selected, **Select all** selects everything the project view lists, such as all of Not used. If only files of packs use it, such as a demo Blueprint, tick the box to take those along. Nothing is deleted: the files move to `Saved/SupplydropRemoved` in the project, and **Undo** moves them back. After you leave the page, move them back into `Content` by hand; delete that folder when you no longer need it. Paths a program puts together from parts aren't seen here either.

`fetch` (including `--apply`) uses the running server on the configured `port` by default. Use `--server 4317` to name another server, or `--db` to explicitly choose a local catalog. If no server is listening on the configured port, the CLI says it is using the local catalog on stderr. A rejected server request never retries locally. Use a listed project name with the server. With `--apply`, the CLI waits for earlier page or CLI fetches, prints progress to stderr, and returns the result as JSON on stdout. `picks` uses the running server only when given `--server`.

Repeat `--path` to fetch several assets without a pick list. Each path is resolved independently, so one fetch can span several packs. If a path is shared by multiple packs, fetch lists the candidates. Use `--pack <pack>` to resolve all the paths in one pack, or use a pick list to mix and match ambiguous paths from different packs.

After a successful Fab fetch, Supplydrop keeps the original staged pack under `scratch/fetch-cache/`. Later fetches skip Fab and the staging editor if the needed packages and sidecars match the retained or indexed dependency graph. Each successful reuse resets the 24-hour idle limit. Unpinned copies are cleaned up when the server starts, roughly every 15 minutes while it runs (when the scratch editor lock is free), or on the next applied fetch. Pins do not expire. Relocation still opens an editor, working on a scratch copy rather than rewriting the cached files. Manage packs shows **Kept for fetch** separately from the Fab cache; both count toward **Downloaded**. A newer build detected by import, or reindexing the pack, invalidates the cached copy. Use the same configured scratch path for direct CLI pack commands as for `serve`.

**Cleaning up after a fetch.** The project only needs the files copied into it. Each entry in the result's `copied` list has `kept`, the path of the whole staged pack (often several GB), or null when nothing was kept. To free it at once, run `supplydrop packs remove <pack-id>` for each copied pack (or **Remove kept copy** in Manage packs). That deletes only the kept copy: the pack stays in the catalog, a pin stays set, and the project's files are untouched. Turning a pin off does not delete anything; it only lets the 24-hour idle limit apply again. Fab's own download cache (`--cache`) is separate and Supplydrop never deletes it.

`fetch --set "Town guard"` adds a [motion set](motion.md#motion-sets), the clips a character plays together. Unlike other fetches it isn't blocked by clips or skeletons the project already has: those stay, and only the rest is added. `supplydrop sets [name]` lists sets with the role of each clip, and `--project` adds the package it has in that project.

`fetch` plans getting assets into an Unreal project. It works out every package the picks need from the stored dependency graph, then lists the packs to download, each required closure's size, and the Fab download estimate when known (`downloadBytes`). If Fab didn't supply a size, the estimate is null and `indexedPackBytes` reports the sizes of known package files, not the compressed download. The plan also lists conflicts with files already in the project or with the same package from two packs. It also lists blockers: packs exported without a dependency graph, packs that are not queued Fab listings, and projects on an older engine than the pack. It changes nothing.

Add `--apply --stage-worker <worker> --scratch <dir> --cache <dir>` (the same worker and directories as `import`) to do it. Each pack is downloaded into a new scratch workspace, the scratch editor scans its registry and reads only the picked assets' live dependency closure, without exporting previews, and its package files (`.uasset`, `.uexp`, `.ubulk` and so on) are copied into the project's `Content` folder at the same paths. Nothing in the project is ever replaced, and the workspace is removed afterwards.

To keep every fetched pack under one folder instead of at the top of `Content`, put a `supplydrop.json` beside the project's `.uproject`:

```json
{ "packsFolder": "/Game/Packs" }
```

Then `/Game/DarkRuins/SM_Wall` arrives as `/Game/Packs/DarkRuins/SM_Wall`. The plan lists each package's new path (`to`) and checks conflicts there. Package files store the paths of the packages they use, so a plain copy to another folder would break them: after staging, the worker opens the scratch editor again and moves the picked packages there, which rewrites those paths, and fetch copies the moved files. Two fetches from one pack land in the same folder. You can leave a Windows Unreal Editor open. After copying, fetch asks the project's MCP Python tools to rescan the copied folders. If MCP is unavailable or the rescan fails, fetch still reports the copy as successful and tells you to restart the editor to see the files. If the clips came with their own copy of `characterSkeleton`, fetch also adds that copy to its compatible skeletons and saves it, the one file of the project it changes; `linked` in the result names the copies. The result lists the copied packs and assets.

Open **Activity** beside **Import** to see everything being generated, added to a project or downloaded, what comes next and the last results. Choose a fetch there to see live CLI and browser fetches, their current phase, queued jobs and recent results. The expandable progress log shows details; cache growth and its rate are estimates, not direct network measurements. Run `supplydrop fetch --status` (optionally `--server <port>`) for the same jobs in JSON. **Stop** interrupts the active scratch operation, closes the bundled Windows worker’s editor and keeps the workspace. Once copying or rescanning starts, let it finish. Editor startup, download, dependency reading and relocation each have their own time limit; a stall names the failed phase and leaves the workspace. Copying checks its deadline between files, so a timeout can leave some files in the project. A rescan timeout is a warning, not a failed copy. Ctrl-C or SIGTERM stops a direct fetch, or the active fetch when sent to `serve`; interrupting a CLI that is only following a server job leaves it running. A busy scratch lock reports the PID and command holding it.

### Export a pack from Unreal

`supplydrop unreal-exporter` gives the path of the bundled Python adapter for an editor with Unreal MCP. Run its contents using `editor_toolset.toolsets.python_scripting.PythonScriptingTools.execute_python` after `read_me`. Append an awaited call like this as the final line:

```python
await export_catalog('Market Props', '/Game/MarketProps', r'D:\Shared\market.json')
```

The path is on the **Unreal editor host**. For Windows Unreal and a WSL CLI, write to a shared Windows drive, then ingest the corresponding `/mnt/...` path. The exporter reads the Asset Registry and copies the editor thumbnail of every supported asset except sounds, whose thumbnail is a generic icon. Materials show on a preview shape, textures as themselves. It also records facts (size in cm, LODs, material slots and their texture maps, texture format, sound length), every package's hard `/Game` dependencies, and exports full previews next to the manifest: meshes and animations as `.glb`, textures as BMP (8-bit ones; others as PNG) and sounds as WAV (the glTF Exporter plugin must be enabled). It does not download packs or modify Unreal assets. Missing thumbnails are counted as gaps.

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

`previews` and `metadata` are optional. An optional top-level `packages` map gives each package's hard dependencies and file size (`"/Game/Market/SM_Prop_047": { "uses": ["/Game/Market/MI_Wood"], "bytes": 51200 }`). Search then also finds an asset by the names of what it uses (a mesh by its mossy material), and the page shows what each asset uses and what uses it. An optional `media` list per asset holds full previews as `{ "role": "model" | "animation" | "texture" | "audio", "file": "..." }`. Ingest converts them for the page: models and animations get meshopt compression and lose embedded images (the page binds each material's `textureMaps` from the catalog, following `parent` materials), textures become WebP at most 1024 px with color kept under transparent pixels, sounds become Opus. The side panel shows models in 3D, plays animations on a mesh of the pack that shares their `Skeleton` (or on any other mesh that fits it), and shows materials on a sphere, textures by channel and sounds as a waveform. The results go into the previews directory, and `status` reports `mediaBytes` per pack. An image path can be absolute or relative to the manifest. PNG, JPEG, and WebP are supported, and BMP for `texture` media. Import only manifests you trust: ingest reads the image paths they provide.

### Analyze static-mesh previews

Use a running [Ollama](https://ollama.com/) server and an installed vision model. For example:

```sh
ollama pull qwen2.5vl:3b
supplydrop analyze --model qwen2.5vl:3b --pack 'Market Props' --limit 50
supplydrop search pots --kind static-mesh
```

`SUPPLYDROP_MODEL` can set the model and `SUPPLYDROP_OLLAMA_URL` can point to a different Ollama host (default: `http://127.0.0.1:11434`). Analyze sends preview image bytes to the configured endpoint, so keep it local if those assets should stay on your machine. Captions and tags are inferred, not technical facts. The analyzer skips unchanged work for the same model, reuses identical previews across packs, and saves progress one asset at a time. Run additional batches until `selected` is zero. A mesh with a preview the model deems unusable is counted separately; supply a better preview and ingest again to retry it.

### Use a local OpenAI-compatible vision server

If your vision model is served by a runner such as [Gufo](https://github.com/gufo-org/gufo/blob/main/docs/server.md), pass the full Chat Completions URL and the model ID reported by the server. The server must support image data URLs and JSON-schema output. For Flash-Next Q4, check that the vision projector is loaded; turn thinking off on the server for this short labeling task.

```sh
curl -fsS http://127.0.0.1:8080/v1/models
supplydrop analyze --openai-url http://127.0.0.1:8080/v1/chat/completions \
  --model flash-next-q4 --limit 5
```

Use `SUPPLYDROP_OPENAI_URL` to persist the endpoint choice for your shell. This mode works with servers that do not require authentication. For an honest model comparison, use separate catalogs populated with the same manifests; the newest analysis replaces the prior label per asset.

### Rotate larger packs through scratch storage

Start with already-local content. For a Fab download, stage one pack in a separate scratch Unreal project, with room for both the download cache and staged copy. Export and check coverage while you still have the pack, since a missing or unusable thumbnail might need a fresh render. Ingest the manifest into a catalog **outside** scratch storage. Once the catalog has what you need, remove only the new scratch copy and, if needed, use the Launcher's **Remove Local Content** for that pack. Analysis reads the copied previews, so it can run after cleanup. The standalone `ingest` and `analyze` commands do not download, render, or remove pack files.

### Import the whole Fab library

```sh
supplydrop import   # sync the library, then download, export, render, label and embed until done
supplydrop status   # progress: summary, steps, lane pauses, every pack
```

`import` reads the signed-in Fab library (a short editor window), queues every pack it hasn't seen, and puts imported packs whose Fab build changed back in line to be exported again. Then it works the queue with the settings above: one pack at a time in a scratch editor that opens and closes per pack, while renders are drawn and the lanes label. Downloads never wait for labels. Stop it with Ctrl-C whenever you need the machine: the editor closes too, finished packs and labels are kept, and the next `import` goes on, starting over only the pack that was downloading; a pack stopped while exporting goes on from the last asset it finished. A pack that fails is skipped for the rest of the run and retried on the next; three failures in a row stop the downloads. While an import runs, adding to a project from the page waits for it to stop, since both need the scratch editor. Browsing works throughout. `"editors": 3` in the settings (or `--editors 3`) stages three packs at once, each in its own scratch editor on MCP ports 8016 and up, so three windows come and go. The log, also appended to `<db>.queue.log`, shows each pack's editor start, download size and speed, export time, and every 10 minutes how many assets were labeled and how full each provider's windows are. In a terminal, a live block under the log shows what each editor is doing (starting, downloading with the GB so far, exporting, importing), packs left with an estimate of the time to go, the labeling pace, and each lane's batches, waits and quota.

In the page's Import dialog, live progress shows each editor's phase and counts when a total is known, along with render, audio, embedding and vision activity. The catalog report is a snapshot: select **Load details** for totals, per-pack status and redo controls, and **Refresh details** when you need current totals. A saved staging checkpoint does not mean an editor is still running. The log records time spent in Unreal's registry scan, animation prep, asset export and thumbnail retrieval, and in catalog conversion, writing and verification.

For a diagnostic run, set `SUPPLYDROP_PROFILE_IMPORT=1` before launching `serve` or `import`. The Windows Fab worker logs package lookup time, asset load/metadata/media/journal time by kind, and the five slowest assets from that export attempt. A stopped export keeps completed asset timings (`profileMs`) in its scratch `exported-done.jsonl`; a resumed run reports new work separately. `serve` logs server event-loop delay, active time, and thread CPU time to stderr every ten seconds. `/api/search` returns `Server-Timing` for catalog work and JSON response preparation. Compare those durations with client round-trip time and event-loop delay: the header does not measure time waiting for Node to handle the request or for the client to receive it.

### Run on Windows

From WSL, every catalog query and preview write crosses to the Windows drive and is about 50 times slower, so a long import runs faster with Windows Node (24 or newer). Sync the repository (for example with `win-sync` to `D:\src\wsl\supplydrop`), then in that folder on Windows run `pnpm install`, `pnpm build` and `pnpm add -g .` (pnpm 11 has no global `pnpm link`). The settings file is `%USERPROFILE%\.config\supplydrop\config.json`, with Windows paths. The same catalog works from both sides: queue workspaces and project files that one side stored are read as the other's paths (`/mnt/d/x` is `D:\x`). Run it from one side at a time, the page included, since SQLite can't share its lock between WSL and Windows. The labeling CLIs must be signed in on Windows, and `ffmpeg` must be on the path for sounds. The Codex and Claude installers put real `.exe` files on the path; Node can't start an npm `.cmd` shim, so with an npm install point `SUPPLYDROP_CODEX` (or `SUPPLYDROP_CLAUDE`) at its `.exe` instead.

### Resumable Fab queue

The worker's inventory lists owned Fab listings with `listingId`, `title`, the exact `fabUrl`, and for an installable Unreal **asset pack** its Fab `engineVersion` (e.g. `UE_5.8`) and optionally `estimatedBytes`. A listing without `engineVersion` is tracked as listing-only with a `reason`. A pack is listed, then staging, then imported once its workspace is removed. Existing listing IDs are skipped on repeat imports unless their engineVersion changed, which exports an imported pack again. Use the listing ID with `search --pack` for queued packs; each result includes the title, Fab link, build, and editor version in its metadata.

The included Windows Fab adapter runs from WSL or Windows and launches the installed Windows editor. It requires a signed-in Fab session and Unreal with the Fab, Model Context Protocol, All Toolsets, and Python Script plugins. It uses a separate editor on port 8016 (`SUPPLYDROP_UNREAL_PORT` to override) and checks the project path and PID before sending it commands. Use dedicated scratch and cache directories, never a game project or the Launcher vault.

```sh
worker="$(dirname "$(supplydrop unreal-exporter | jq -r .script)")/fab-windows.mjs"
export SUPPLYDROP_UNREAL_EXE='/mnt/d/path/to/UnrealEditor.exe'
base=/mnt/d/workspace/supplydrop
mkdir -p "$base"
supplydrop import --db "$base/catalog.sqlite" \
  --stage-worker "$worker" --scratch "$base/scratch" --cache "$base/cache"
supplydrop status --db "$base/catalog.sqlite"
```

The adapter pages through the signed-in library without downloading anything during `inventory`. Add listing IDs after the two directories to emit only those owned listings; one whose Fab details can't be read stays listing-only with the reason, because staging needs them. NoAI packs are staged like any other; the worker records Fab's flag as `fabNoAI` in each asset's metadata. It writes a project-specific Fab cache setting (and uses the private cache for the scratch editor's Windows temp files), and uses the editor's Fab workflow and asset registry to export. The queue checks free space before starting a download: 10 GiB per side by default, or the pack estimate if larger. When both paths are on one filesystem, it checks for both copies there. This is a preflight check, not a filesystem quota. The queue never removes shared cache files. If an in-progress download loses its scratch editor and there is no completed export, the worker exits with code 75 and the queue stages the pack again in a fresh workspace.

The Windows Fab adapter defaults its scratch editors to DirectX 12 and Shader Model 6 so Unreal can use Nanite on supported hardware. This applies on editor startup, including when redoing a pack's stage. It does not refresh previews already in the catalog or change the settings of the game project receiving the assets.

**Worker contract:** the trusted executable gets one JSON argument with `listingId`, `title`, `fabUrl`, `engineVersion`, `workspace`, `cacheRoot` and `manifest`. It has the workspace as its working directory. Stage all project files there, verify Fab completed, export with `unreal-exporter` and put the running Unreal version in `unrealVersion`. Preview files must be inside the workspace. Optionally set a boolean `fabNoAI` next to `unrealVersion`. Close the scratch editor before atomically publishing `manifest`, then exit zero. A rerun can get the same workspace after interruption; recover or safely finish the previous download instead of blindly starting a second one. A published `manifest` is the handoff that tells the queue it no longer needs the worker for that pack. After verifying retained rows and preview hashes, the queue removes only that workspace. A missing or bad manifest stops staging and keeps the workspace for inspection. Fetch adds `purpose: "fetch"` and `picked` (Unreal object paths) to that request. For this purpose the worker can return just `{ "packages": { "<package path>": { "uses": [], "bytes": 0 } } }` for the picked packages and their hard `/Game` dependencies. Older workers can still return the full import manifest. A fetch worker can report `status: downloading` and `status: reading dependencies` on stderr to switch the live phase and its deadline. A legacy worker that reports `status: scanning Unreal asset registry` gets a longer export deadline; a silent custom worker keeps the old two-hour staging limit.

**Vision:** the queue labels retained thumbnails through subscription CLIs, in batches of up to six, with no project files or original asset names in the prompt. The prompt says what kind each thumbnail is (a 3D model, a material on a preview shape, a texture and so on). Textures Unreal stores as linear data (normal, mask, roughness and similar maps) skip vision: they get a plain label such as "A normal map." from their texture settings, under the analyzer `local:channel-map`. Labeling is off until you name a lane with `--vision` or under `vision` in the settings. For Codex with GPT-6 Luna at Medium, use `codex:gpt-6-luna:medium` and log in with a ChatGPT subscription (`codex login status` should say `Logged in using ChatGPT`). To add Claude Haiku 5.5 from a Claude subscription (`claude auth status` should show `"authMethod": "claude.ai"`), list both providers. Each gets its own lane, and they share the backlog:

```sh
supplydrop import --vision codex:gpt-6-luna:medium --vision claude:claude-haiku-5-5:medium --db "$base/catalog.sqlite"
```

Claude runs headless in safe, restricted mode with only the Read tool, in a directory holding just the batch. An asset counts as analyzed once any configured provider labeled it, and its `analyzer` records which one did. `status` takes the same `--vision` flags and shows per-provider counts and pauses. Each provider pauses on its own usage limit while the other keeps going. Staging goes on while vision waits for a usage reset. The queue records pauses in SQLite. An unknown reset stops that lane for the run; another error is retried after 10 minutes, and the third in a row stops the lane. The next run tries a stopped lane again; `--retry-vision` also skips a known reset's wait, and `--no-wait` exits a lane rather than sleeping for one. Run without `--stage-worker` to do the steps for retained packs without Unreal.

## Development

```sh
pnpm test
pnpm build
pnpm pack --dry-run
```

The page is a kit `web` app in [web/](../web/README.md) (Vite+, React, shadcn and the `@soleone` theme kit); `serve` only exposes a JSON API to it.

The CLI tests simulate Ollama, OpenAI-compatible responses, Codex and Claude usage limits, the embedding model, and an Unreal staging worker. No editor, account, model download or network is needed. They test the pipeline, not model accuracy, real Fab completion behavior, or the shapes of live quota errors.
