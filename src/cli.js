#!/usr/bin/env node
// The server and the generators load where they run: they take longer to load than most commands take.
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { analyze } from './analyzer.js';
import { addPicks, changeTags, coverage, defaultDb, ingest, kinds, motionSets, openCatalog, pickLists, picks, resolveAssetPaths, search, searchTextFields,
  tagCounts } from './catalog.js';
import { loadEmbedder } from './embeddings.js';
import { addFolder, folders, removeFolder } from './folders.js';
import { customPacks } from './custom-packs.js';
import { collection } from './collection.js';
import { draftCommand, motionCommand } from './draft-cli.js';
import { addProject, applyFetch, fabWorker, fetchChoices, findProject, planFetch, planPackDownload, projectFile, projects, removeProject, setInProject } from './fetch.js';
import { chosenLlms, visionsOf } from './labelers.js';
import { auditMaterials } from './material-audit.js';
import { backfillPlan, runMaterialBackfill } from './material-backfill.js';
import { downloadedPackIds, packInventory, removeKeptCopy, setPackPreference } from './pack-management.js';
import { initQueue, queueStatus, redoStep, runQueue } from './queue.js';
import { projectLabels } from './project-assets.js';
import { usageWindows } from './usage.js';
import { applyToEnvironment, configFile, readConfig, settingFlags } from './settings.js';
import { steps } from './steps.js';

const help = `Usage:
  supplydrop ingest <manifest.json> [--db path]
  supplydrop search <words> [--tag tag ...] [--ai-tag tag ...] [--kind kinds] [--pack packs] [--skeleton value] [--hide-composites]
                       [--min-animations n] [--with-animation words ...] [--include-mannequin]
                       [--pack-scope scope] [--in fields | --text-only] [--limit 30] [--offset 0]
                       [--with-coverage] [--cache path] [--db path | --server port]
  supplydrop packs custom [--db path | --server port]
  supplydrop packs create <name> [--db path | --server port]
  supplydrop generate collection <brief> --kind prop|character|creature --pack <name> [--count n] [--run name] [--server port] [--vision lane ...] [--images model ...] [--mesh-model model] [--quality draft|standard] [--triangles n] [--project name] --auto | --status
  supplydrop generate <prompt> --pack <name> [--duration seconds] [--takes n] [--seed n] [--stereo] [--project name] [--persona name] [--db path | --server port]          a sound
  supplydrop generate motion <one sentence> [--duration 2-6] [--takes 1-4] [--loop] [--pack name] [--project name] [--persona name] [--server port]
                                                                          takes of an animation; with --pack, the best one is saved to it
  supplydrop draft new <description> --kind prop|character|creature [--size meters] [--build wolf|lion|bear|horse|deer|bull|boar|badger|rat|lizard|snake|spider|scorpion|crab|ant|beetle|wasp|dragonfly|moth|bird|bat|wyvern|griffin|pegasus|dragon|raptor|rex|ostrich|triceratops|stegosaurus|sauropod|hydra|centaur|naga|arachne] [--heads 1|2|3|5] [--style text] [--images model | --image file.png | --images openai --reference file.png]
                         [--takes n] [--mesh-model model] [--quality draft|standard] [--triangles n] [--project name] [--persona name] [--auto [--pack name]] [--unchecked] [--server port]
                                                                          a project or persona as named on the Generate page
  supplydrop draft new <look> --skin-of <pack>/<mesh.glb> [--takes n] [--auto [--pack name]] [--server port]
  supplydrop draft list | models | show <id> | run <id> [--step image|cutout|mesh|finish] [--auto [--pack name]] | change <id> <what to change about its picture> [--auto [--pack name]] | fix <id> <what is wrong with its mesh> [--pack name] | part <id> <which part of its picture> [--auto [--pack name]] | cutout <id> <file.png> | head <id> <1 to 8, for the mesh of a character or half-human> | pick <id> <step> <take> | save <id> --pack <name> | delete <id>
  supplydrop draft set <id> [the options of new] [--prompt text] [--glow strength [--glow-colors '#40e0d0,...']] [--underside text] [--match-colors on|off] [--back on|off] [--pivot stands|hangs|wall|door|lid]
                                                                          one asset step by step, as on the Generate page
  supplydrop models [load <model> | unload] [--server port]             which model is loaded, and what waits for one
  supplydrop models list | on|off|install|uninstall|cancel <model> [--server port]   which models Generate offers, installing and uninstalling
  supplydrop models folder | move <folder> | link <folder> | doctor | cancel move [--server port]   where downloaded models are kept
  supplydrop backup <target-dir> [--tier essential|with-masters|full-generated] [--dry-run] [--verify] [--db path]
  supplydrop storage [clean <scratch|orphans|ddc|uv-cache|unused-hf|project-undo|all> | compact <masters|previews|db|all> | archive <saved-drafts|old-masters> --to <dir> [--older-than-days n]] [--apply] [--db path]
  supplydrop master inspect|purge|preview <pack> <file.glb> [--db path | --server port]
  supplydrop master export <pack> <file.glb> --triangles n [--route grid|direct] [--db path | --server port]
  supplydrop generate --status | --stop <job-id> [--server port]
  supplydrop generated delete <pack> <path> [--db path | --server port]
  supplydrop generated motion <motion.glb> --pack <name> --prompt text --seed n [--db path | --server port]   save a generated motion to a pack
  supplydrop packs [pack-id] [--scope scope] [--query title] [--cache path] [--db path | --server port]
  supplydrop packs set <pack-id> <favorite|hidden|keep> <true|false> [--db path | --server port]
  supplydrop packs remove <pack-id> [--scratch path] [--db path | --server port]
  supplydrop packs download <pack-id> [--plan] [--no-pin] [--stage-worker path --scratch path --cache path] [--min-free-gib 10] [--db path | --server port]
  supplydrop coverage [--kind kind] [--pack pack] [--db path]
  supplydrop audit-materials [--pack pack] [--path /Game/... ...] [--db path]
  supplydrop backfill-materials <audit.json> [--pack listingId] [--path /Game/... ...] [--limit packs] [--apply]
                        [--stage-worker path --scratch dir --cache dir] [--min-free-gib 10] [--db path]
  supplydrop analyze [--pack pack] [--model name] [--openai-url url] [--limit 50] [--db path]
  supplydrop serve [--port 4317] [--stage-worker path --scratch dir --cache dir] [--min-free-gib 10] [--db path]
  supplydrop selection [--server port]
  supplydrop tags [--ai] [--db path | --server port]
  supplydrop tag /Game/path ... [--add tag ...] [--remove tag ...] [--pack pack] [--db path | --server port]
  supplydrop labels --project name [--since time] [--db path | --server port]
  supplydrop picks [list [--add /Game/path ...] [--pack pack]] [--db path | --server port]
  supplydrop sets [name] [--project name] [--db path | --server port]
  supplydrop projects [add path/Game.uproject | remove name] [--db path]
  supplydrop folders [add path | remove path] [--db path]
  supplydrop fetch (--list name | --set name | --path /Game/... [--path /Game/... ...] [--pack pack]) --project (name | path/Game.uproject) [--nanite inherit|on|off] [--update <review.token>]
                      [--apply [--stage-worker path --scratch dir --cache dir]] [--db path | --server port]
  supplydrop fetch --status [--server port]
  supplydrop config
  supplydrop unreal-exporter
  supplydrop import [--redo step ... [--pack listingId]] [--no-stage | --stage-worker path --scratch dir --cache dir]
                       [--vision codex:gpt-6-luna:medium ...] [--min-free-gib 10] [--editors 1] [--no-wait] [--retry-vision] [--db path]
  supplydrop status [--vision codex:gpt-6-luna:medium ...] [--db path]

Search returns word matches first, then assets with a similar meaning once import has embedded them. Each result's text says
everything known about the asset; --hide-composites leaves out sound cues, blend spaces and montages, which only arrange sounds or clips already listed.
--skeleton lists assets on the Skeleton value in a result's metadata; use --skeleton mannequin to search the rigs
used by stock mannequin meshes across packs. --skeleton ue5-mannequin or ue4-mannequin lists everything
with that mannequin's bones, whatever its skeleton is called.
--min-animations keeps assets whose skeleton has at least that many clips (blend spaces and montages
not counted), in any pack; --with-animation keeps those whose skeleton has an animation with all those words in its name
or tags, and repeats, e.g. --kind skeletal-mesh --min-animations 20 --with-animation hit --with-animation death.
These animation filters hide stock mannequin meshes unless --include-mannequin is set. Other meshes on the same
rigs still match. Skeletal mesh results include their skeleton's clip count and the animations matching each filter.
Your tags are the ones set by hand, on the page or with tag; AI tags come from labeling, and labeling again never changes yours.
Each result's text and JSON keep them apart (userTags, aiTags). --tag keeps assets that have every given tag of yours, --ai-tag
every given AI tag; both repeat, e.g. --tag premium --tag sci-fi. Words match both kinds of tag.
Tags lists your tags with how many assets have each, most used first, or the AI's with --ai. Tag adds and removes your tags
on the given asset paths; a tag is lowercase with dashes for spaces, so "Sci Fi" is sci-fi.
Labels lists what the user wants assets for in a project, such as "key drop sound", newest first: they label assets on the
page, and you bring each one in and use it for that. inProject names the project's packages an asset is already in; the rest
still have to be added: import an asset's "file" in Unreal when it is a sound or picture, and fetch any other by --path.
--since keeps labels set after a time, such as the newest labeledAt you have handled. A relabeled asset counts as new.
With --tag, --ai-tag, --skeleton, --min-animations or --with-animation, the words are optional. --text-only skips related matches; --with-coverage includes catalog coverage and filtered kind counts.
--server <port> uses the catalog already open in a local serve process and reuses its warmed model for search.
Fetch plans copying picked assets and the packages they need into a project; it lists packs to download,
files, conflicts and blockers, and changes nothing. --apply downloads each pack with the stage worker, copies
the files into the project's Content without overwriting. Each copied pack's "kept" is where the whole staged Fab pack
stays for reuse, under <scratch>/fetch-cache. The project needs none of it. An unpinned copy is deleted after 24 idle hours;
a pinned one stays. Unpinning does not delete it. To free the space now, run packs remove <pack-id> for each copied pack:
it deletes only that kept copy and leaves the catalog, the pin, the project's files and Fab's own download cache alone.
Use fetch, not import, to add to a game project.
A supplydrop.json beside the .uproject with {"packsFolder": "/Game/Packs"} puts every pack under that folder
(/Game/DarkRuins/SM_Wall arrives as /Game/Packs/DarkRuins/SM_Wall): the scratch editor moves the packages before they are copied.
From WSL with a running server:
  supplydrop fetch --server 4317 --project Game --path '/Game/Pack/SM_Crate.SM_Crate' --apply
Sets lists the clips a character plays together, each with its role, such as Idle, Walk left or Open door. --project adds
inProject, the package each clip has in that project, or null while it isn't there. fetch --set adds a whole set; what the
project already has stays, so run it again after changing the set.
Projects lists the projects fetch can add to by name; the page offers the same list. Fetch prefers the configured
server and falls back to the local catalog only if it is not listening. Use --db to choose a local catalog explicitly.
Serve with --stage-worker, --scratch and --cache to apply. Server fetches use a listed project name.
Folders lists the folders of sounds and pictures from outside Fab that import brings in; the page's Import offers the
same list. Each subfolder is a pack. Files are only read: import converts new and changed ones into the catalog's
previews, then captions, labels and embeds them like Fab assets. Remove takes the folder's assets out of the catalog.
Serve opens a local page to browse thumbnails and pick assets into named lists; picks prints a list for agents. Its Import
runs the import with the settings file's lanes and limits, shows its progress and log, and redoes a step.
Selection prints the latest browser selection (pack, path and name) from the running server, without saving a pick list.
It uses the configured port or 4317 unless --server is given.
Picks --add adds assets to a list (made on first use) and prints a link that opens the page showing only that list.
Config prints the settings file, which can hold db, port, stageWorker, scratch, cache, unrealExe, audioModels, generatedSounds, generatePython and meshModels
(absolute paths), so commands need no flags for them; flags and SUPPLYDROP_DB win over it.
Import does every step still missing: it reads the Fab library (a short editor window), brings in the listed folders, queues packs it hasn't seen
or that Fab updated, downloads and exports them, renders models, animations and materials from their exported files in a
headless browser (Edge on Windows, else the Chromium in SUPPLYDROP_CHROME), labels pictures, captions sounds and finds
sounds that sound alike (with the models in the audioModels folder, see audio/README.md) and embeds the text for search
by meaning. Without a stage worker, or with --no-stage, it opens no editor and does the steps for
what the catalog already holds. A step's result is
redone when its input changes; --redo ${['stage', ...Object.keys(steps)].join(', ')} does it again for every asset, or one pack's
with --pack (stage downloads the pack again). --no-wait stops a lane at a usage limit instead of waiting for the reset, and fails a pack when the disk is full instead of waiting for space,
and --retry-vision tries a stopped lane at once. Stop it any time with Ctrl-C and run it again to go on; the editor closes with it, and
a pack that was downloading starts over. The settings file can hold "vision" (the lanes) and "limits" per provider:
"windows", how many 5-hour windows a lane uses per run before it stops (unset: waits for every reset), "reserve",
the percent of the 5-hour and the weekly window left for other apps (the weekly part shrinks as its reset nears), and "parallel", how many batches a lane sends at
once (default 1), e.g. "limits": {"codex": {"windows": 2, "reserve": 10, "parallel": 3}}. "editors" (or --editors)
is how many scratch editors stage packs at once, on MCP ports 8016 and up (default 1). The log is also appended to
<db>.queue.log.
Status counts each pack's state and each step's done, missing, stale and failed assets; it includes listing-only packs.
Commands return JSON on stdout. Coverage counts ingested assets. Audit-materials checks stored 3D material bindings without
changing the catalog; --pack takes an exact pack ID and repeated --path selects exact asset paths.
Search --pack and --kind take a comma-separated list, or one to leave out after a dash, e.g. --pack=-Forest,Market.
Pack scopes: all (excludes hidden), favorites, downloaded, pinned, hidden, including-hidden. Downloaded checks
for files in the configured Fab cache; it does not guarantee offline staging. Search --in takes comma-separated
name, caption, tags, source, meaning. Packs prints JSON with preferences, verified storage and filtered totals.
Labeling sends pictures of your assets to the providers you name with --vision or in the settings file, and is off without any.
Repeat --vision to label in parallel, e.g. --vision codex:gpt-6-luna:medium --vision claude:claude-haiku-5-5:medium.
The settings file can also hold "llms", who plans collections ("smart") and who checks generated assets and estimates sizes
("small"), each a list of provider:model:effort with provider codex, claude or pi, where the next is asked while one can't answer.
Kinds: ${kinds.join(', ')}
Analyze defaults to local Ollama. Use --openai-url or SUPPLYDROP_OPENAI_URL for a Chat Completions endpoint.`;

// The flags someone typed, and the settings for the ones they didn't.
function withSettings(given, config, options) {
  const values = { ...given };
  for (const [key, flag] of Object.entries(settingFlags)) {
    if (options.includes(flag) && values[flag] === undefined && config[key] !== undefined && !(flag === 'db' && process.env.SUPPLYDROP_DB)) {
      values[flag] = flag === 'vision' ? config[key] : String(config[key]);
    }
  }
  if (options.includes('stage-worker') && values.scratch && values.cache) values['stage-worker'] ??= fabWorker;
  return values;
}

// Labeling sends pictures to a provider, so it only runs with the lanes someone chose.

function integer(value, fallback, name, min, max) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error(`--${name} must be an integer from ${min} to ${max}`);
  }
  return Number(value);
}

async function serverJson(port, route, body, tries = 3) {
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/${route}`, { redirect: 'error', signal: AbortSignal.timeout(60_000),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch (error) {
    // A busy computer can drop a reply. Asking again is safe, starting something again is not.
    if (body || tries === 1 || !(error.name === 'TimeoutError' || error.cause?.code === 'ECONNRESET' || error.cause?.code === 'UND_ERR_SOCKET')) throw error;
    return serverJson(port, route, body, tries - 1);
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Server returned ${response.status}`);
  return result;
}

async function serverPicture(port, draft, take) {
  const response = await fetch(`http://127.0.0.1:${port}/api/drafts/${draft}/${take}/picture`, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Server returned ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function fetchServerAvailable(port) {
  const response = await fetch(`http://127.0.0.1:${port}/api/fetch`, { redirect: 'error', signal: AbortSignal.timeout(5_000) })
    .catch(error => {
      if (error.cause?.code === 'ECONNREFUSED') return null;
      throw new Error(`Could not check Supplydrop on port ${port}`, { cause: error });
    });
  if (!response) return false;
  if (!response.ok || !Object.hasOwn(await response.json(), 'job')) throw new Error(`Expected Supplydrop on port ${port}`);
  return true;
}

function phaseLine(phase, since) {
  const labels = { queued: 'Queued', starting: 'Starting editor', downloading: 'Downloading with Fab', dependencies: 'Reading dependencies',
    exporting: 'Exporting with legacy worker', moving: `Moving into ${phase.folder}`, copying: `Copying ${phase.files} files`,
    retaining: 'Saving the kept copy', rescanning: 'Rescanning editor', importing: `Importing ${phase.files} generated assets`, done: 'Done' };
  console.error(`[+${Math.floor((phase.startedAt - since) / 1000)}s] ${phase.title ? `${phase.title}: ` : ''}${labels[phase.name]}`);
}

async function fetchOnServer(port, target, apply, endpoint = 'fetch') {
  if (!apply) return serverJson(port, `${endpoint}/plan`, target);
  if (target.update !== undefined && (await serverJson(port, `${endpoint}/plan`, target)).update !== target.update) {
    throw new Error('The server did not confirm this update. Restart with an update-aware server.');
  }
  let { job } = await serverJson(port, endpoint, { ...target, source: 'cli' });
  const route = `fetch?id=${job.id}`;
  let printed = 0;
  let phases = 0;
  while (true) {
    while (phases < (job.phases?.length ?? 0)) phaseLine(job.phases[phases++], job.phases[0].startedAt);
    while (printed < job.progress.length) console.error(job.progress[printed++]);
    if (job.state === 'done') return job.result;
    if (job.state === 'failed' || job.state === 'stopped') throw new Error(job.error);
    await sleep(500);
    ({ job } = await serverJson(port, route));
  }
}

async function generateOnServer(port, input) {
  let { job } = await serverJson(port, 'generate', input);
  let last;
  while (!job.endedAt) {
    if (job.progress !== last) console.error(last = job.progress);
    await sleep(500);
    ({ jobs: [job] } = await serverJson(port, `generate?id=${job.id}`));
    if (!job) throw new Error('Generation job no longer available');
  }
  return generationResult(job);
}

async function masterOnServer(port, input) {
  let { job } = await serverJson(port, 'meshes', input);
  let last;
  while (!job.endedAt) {
    if (job.progress !== last) console.error(last = job.progress);
    await sleep(2000);
    ({ jobs: [job] } = await serverJson(port, `meshes?id=${job.id}`));
    if (!job) throw new Error('Mesh job no longer available');
  }
  return job.state === 'done' ? { results: job.results } : { results: job.results, error: job.error ?? job.progress, stopped: job.state === 'stopped' };
}

function generationResult(job) {
  if (job.state !== 'done') {
    process.exitCode = 1;
    return { results: job.results, error: job.error ?? job.progress };
  }
  return { results: job.results };
}

function namedSets(sets, name) {
  if (name && !sets.some(set => set.name === name)) throw new Error(`Unknown set ${name}`);
  return { sets: name ? sets.filter(set => set.name === name) : sets };
}

async function picksOnServer(port, list, { add, pack }) {
  if (add && !list) throw new Error('picks --add needs a list name');
  const added = add ? (await serverJson(port, 'picks', { list, paths: add, pack })).added : undefined;
  const { lists, results } = await serverJson(port, `picks?${new URLSearchParams({ format: 'cli', ...(list && { list }) })}`);
  const url = add ? `http://127.0.0.1:${port}/?${new URLSearchParams({ list, only: '1' })}` : undefined;
  return list ? { list, added, url, results } : { lists };
}

async function main([command, ...args]) {
  if (!command || command === '--help' || command === 'help' || args.includes('--help')) {
    console.log(help);
    return;
  }
  if (command === 'generate' && args[0] === 'collection' && args[1] && !args[1].startsWith('--')) {
    const file = configFile();
    const { port = 4317, vision, llms } = readConfig(file);
    const state = await collection(args.slice(1), join(file, '..', 'collections'), port, serverJson, serverPicture, { llms: chosenLlms({ vision, llms }) });
    console.log(JSON.stringify(state, null, 2));
    if (!args.includes('--status') && state.items.some(item => !item.done)) process.exitCode = 1;
    return;
  }
  if (command === 'generate' && args[0] === 'motion' && args[1] && !args[1].startsWith('--')) {
    console.log(JSON.stringify(await motionCommand(args.slice(1), readConfig(configFile()).port ?? 4317, serverJson), null, 2));
    return;
  }
  if (command === 'draft') {
    console.log(JSON.stringify(await draftCommand(args, readConfig(configFile()).port ?? 4317, serverJson), null, 2));
    return;
  }
  const commandOptions = new Map([
    ['ingest', []], ['search', ['tag', 'ai-tag', 'kind', 'pack', 'skeleton', 'min-animations', 'with-animation', 'include-mannequin', 'hide-composites', 'limit', 'offset', 'text-only', 'in', 'pack-scope', 'cache', 'scratch', 'with-coverage', 'server']],
    ['packs', ['scope', 'query', 'cache', 'scratch', 'server', 'stage-worker', 'min-free-gib', 'plan', 'no-pin']],
    ['coverage', ['kind', 'pack']], ['audit-materials', ['pack', 'path']], ['analyze', ['pack', 'model', 'openai-url', 'limit']], ['unreal-exporter', []],
    ['serve', ['port', 'stage-worker', 'scratch', 'cache', 'min-free-gib']], ['picks', ['add', 'pack', 'server']], ['tags', ['ai', 'server']], ['labels', ['project', 'since', 'server']], ['tag', ['add', 'remove', 'pack', 'server']], ['selection', ['server']], ['sets', ['project', 'server']], ['projects', []], ['folders', []], ['fetch', ['list', 'set', 'path', 'pack', 'project', 'nanite', 'update', 'apply', 'stage-worker', 'scratch', 'cache', 'server', 'status']],
    ['generate', ['pack', 'duration', 'takes', 'seed', 'stereo', 'project', 'persona', 'server', 'status', 'stop']], ['generated', ['server', 'pack', 'prompt', 'seed']],
    ['master', ['triangles', 'route', 'server']], ['models', ['server']],
    ['backup', ['tier', 'dry-run', 'verify']],
    ['storage', ['apply', 'to', 'older-than-days', 'scratch', 'cache']],
    ['status', ['vision']], ['config', []],
    ['backfill-materials', ['pack', 'path', 'limit', 'apply', 'stage-worker', 'scratch', 'cache', 'min-free-gib']],
    ['import', ['redo', 'pack', 'stage-worker', 'scratch', 'cache', 'vision', 'min-free-gib', 'editors', 'no-stage', 'no-wait', 'retry-vision']],
  ]);
  if (!commandOptions.has(command)) throw new Error(`Unknown command: ${command}. See --help.`);
  const options = [...commandOptions.get(command)];
  if (!['unreal-exporter', 'selection'].includes(command)) options.push('db');
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: Object.fromEntries(options.map(name => [name, { type: ['ai', 'no-stage', 'no-wait', 'retry-vision', 'apply', 'include-mannequin', 'hide-composites', 'text-only', 'with-coverage', 'status', 'plan', 'no-pin', 'stereo', 'dry-run', 'verify'].includes(name) ? 'boolean' : 'string',
      multiple: ['vision', 'add', 'remove', 'redo', 'with-animation', 'path', 'tag', 'ai-tag'].includes(name) }])) });
  if (values.server !== undefined && values.db !== undefined) throw new Error('Use --server or --db, not both');
  if (['ingest', 'backfill-materials', 'backup'].includes(command) ? positionals.length !== 1 : command === 'search' ? !positionals.length && !values.tag && !values['ai-tag'] && !values.skeleton && !values['min-animations'] && !values['with-animation'] && !values.pack && !values.kind && !values['pack-scope']
    : command === 'packs' ? (positionals[0] === 'set' ? positionals.length !== 4 || !['true', 'false'].includes(positionals[3])
      : ['remove', 'download', 'create'].includes(positionals[0]) ? positionals.length !== 2 : positionals.length > 1)
    : command === 'generate' ? (values.status || values.stop !== undefined
      ? positionals.length > 0 || (values.status && values.stop !== undefined) || Object.keys(values).some(key => !['status', 'stop', 'server'].includes(key))
      : positionals.length !== 1 || !values.pack)
    : command === 'master' ? positionals.length !== 3 || !['inspect', 'purge', 'export', 'preview'].includes(positionals[0])
      || (positionals[0] === 'export' ? !values.triangles : values.triangles !== undefined || values.route !== undefined)
    : command === 'models' ? positionals.length > 0 && !(positionals.length === 1 && ['list', 'folder', 'unload', 'doctor'].includes(positionals[0]))
      && !(positionals.length === 2 && ['on', 'off', 'install', 'uninstall', 'cancel', 'move', 'link', 'load'].includes(positionals[0]))
    : command === 'storage' ? positionals.length > 0 && !(positionals.length === 2 && ['clean', 'compact', 'archive'].includes(positionals[0]))
      || (positionals[0] === 'archive' && !values.to)
    : command === 'generated' ? (positionals[0] === 'motion' ? positionals.length !== 2 || !values.pack || !values.prompt || !values.seed
      : positionals.length !== 3 || positionals[0] !== 'delete')
    : command === 'tag' ? !positionals.length || (!values.add && !values.remove)
    : command === 'projects' || command === 'folders' ? ![0, 2].includes(positionals.length) || (positionals.length && !['add', 'remove'].includes(positionals[0]))
    : command !== 'tag' && positionals.length > (['picks', 'sets'].includes(command) ? 1 : 0)) {
    throw new Error(`Invalid arguments for ${command}. See --help.`);
  }
  const { project, list, path, pack, set } = values;
  if (values.in !== undefined && values['text-only']) throw new Error('Use --in or --text-only, not both');
  const fields = values.in?.split(',') ?? (values['text-only'] ? searchTextFields : undefined);
  const packScope = values['pack-scope'];
  const packAction = command === 'packs' && ['custom', 'create'].includes(positionals[0]) ? positionals[0] : null;
  const generationStatus = command === 'generate' && (values.status || values.stop !== undefined);
  const masterInput = command === 'master' && { action: positionals[0], pack: positionals[1], path: positionals[2], route: values.route,
    triangles: integer(values.triangles, undefined, 'triangles', 5000, 120000) };
  const generationInput = command === 'generate' && !generationStatus && { pack, prompt: positionals[0], project, persona: values.persona,
    duration: values.duration === undefined ? 3 : Number(values.duration),
    takes: integer(values.takes, 1, 'takes', 1, 4), stereo: values.stereo, seed: integer(values.seed, undefined, 'seed', 0, 2 ** 32 - 1) };
  const motion = command === 'generated' && positionals[0] === 'motion' && { pack, prompt: values.prompt,
    seed: integer(values.seed, null, 'seed', 0, 2 ** 32 - 1), data: readFileSync(positionals[1]).toString('base64') };
  const generatedAsset = command === 'generated' && !motion && { pack: positionals[1], path: positionals[2] };
  const packChange = command === 'packs' && positionals[0] === 'set'
    ? { pack: positionals[1], key: positionals[2], value: positionals[3] === 'true' } : null;
  const packRemoval = command === 'packs' && positionals[0] === 'remove' ? { pack: positionals[1] } : null;
  const packDownload = command === 'packs' && positionals[0] === 'download' ? { pack: positionals[1], keep: !values['no-pin'] } : null;
  const inventoryFilters = command === 'packs' && !packChange && !packRemoval && !packDownload
    ? { scope: values.scope ?? (positionals[0] ? 'including-hidden' : 'all'), q: values.query ?? '', ...(positionals[0] && { pack: positionals[0] }) } : null;
  if (command === 'labels' && !project) throw new Error('labels needs --project');
  if (command === 'fetch' && !project && !values.status) throw new Error('fetch needs --project or --status');
  if (command === 'fetch' && values.status && Object.keys(values).some(key => !['status', 'server'].includes(key))) throw new Error('fetch --status only accepts --server');
  const config = readConfig(configFile());
  if (command === 'config') {
    console.log(JSON.stringify({ file: configFile(), settings: config }, null, 2));
    return;
  }
  if (command === 'fetch' && values.status) {
    const port = integer(values.server ?? String(config.port ?? 4317), null, 'server', 1, 65535);
    const result = await serverJson(port, 'fetch?recent=1');
    if (!Array.isArray(result.jobs)) throw new Error('This server does not support fetch --status');
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'models') {
    const port = integer(values.server ?? String(config.port ?? 4317), null, 'server', 1, 65535);
    const [action, name] = positionals;
    if (action === 'link' || action === 'doctor') {
      if (values.server !== undefined) {
        console.log(JSON.stringify(await serverJson(port, `models/${action}`, action === 'link' ? { folder: name } : undefined), null, 2));
        return;
      }
      const root = config.meshModels || process.env.SUPPLYDROP_MESH_MODELS;
      if (!root) throw new Error('Set meshModels in config.json or pass --server <port>');
      const [{ modelHost }, { execFile }, { promisify }] = await Promise.all([import('./model-host.js'), import('node:child_process'), import('node:util')]);
      const host = modelHost(root);
      await host.prepare();
      const script = fileURLToPath(new URL('../mesh/model_files.py', import.meta.url));
      const [cmd, argv, env] = host.python(script, action === 'link' ? ['link', name] : ['doctor'], { MESH_MODELS: root });
      try {
        const { stdout } = await promisify(execFile)(cmd, argv, { env, windowsHide: true });
        console.log(JSON.stringify(JSON.parse(stdout), null, 2));
      } catch (error) {
        const message = String(error.stderr || error.message).trim().split(/[\r\n]+/).at(-1);
        throw new Error(message || `models ${action} failed`);
      }
      return;
    }
    if (action === 'move') {
      await serverJson(port, 'models', { action, id: name });
      let move;
      for (let last; (move = (await serverJson(port, 'drafts')).move).progress; await sleep(1000)) {
        if (move.progress !== last) console.error(last = move.progress);
      }
      if (move.error) throw new Error(move.error);
    }
    if (action === 'move' || action === 'folder') {
      console.log(JSON.stringify(await serverJson(port, 'models'), null, 2));
      return;
    }
    if (action && !['load', 'unload'].includes(action)) {
      let models = action === 'list' ? (await serverJson(port, 'drafts')).models : (await serverJson(port, 'models', { action, id: name })).models;
      const named = () => Object.values(models).flat().find(({ id }) => id === name);
      for (let last; action === 'install' && named().progress; await sleep(1000), models = (await serverJson(port, 'drafts')).models) {
        if (named().progress !== last) console.error(last = named().progress);
      }
      if (action === 'install' && !named().installed) process.exitCode = 1;
      console.log(JSON.stringify(name ? named() : models, null, 2));
      return;
    }
    if (action) await serverJson(port, 'models/loaded', action === 'load' ? { load: name } : { unload: true });
    console.log(JSON.stringify(await serverJson(port, 'models/loaded'), null, 2));
    return;
  }
  if (generationStatus) {
    const port = integer(values.server ?? String(config.port ?? 4317), null, 'server', 1, 65535);
    const stop = id => serverJson(port, 'generate/stop', { id }).catch(() => serverJson(port, 'meshes/stop', { id }));
    const result = values.status ? { ...await serverJson(port, 'generate'), meshes: (await serverJson(port, 'meshes')).jobs } : await stop(values.stop);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if ((['fetch', 'labels', 'sets', 'generate', 'generated', 'master'].includes(command) || packAction) && values.server === undefined && values.db === undefined) {
    const port = integer(String(config.port ?? 4317), null, 'server', 1, 65535);
    if (await fetchServerAvailable(port)) values.server = String(port);
    else console.error(`No Supplydrop server on port ${port}; using the local catalog.`);
  }
  applyToEnvironment(config);
  const given = { ...values };
  Object.assign(values, withSettings(given, config, options));
  if (command === 'unreal-exporter') {
    console.log(JSON.stringify({ script: fileURLToPath(new URL('../unreal/export_catalog.py', import.meta.url)) }));
    return;
  }
  if (command === 'selection') {
    const port = integer(values.server ?? String(config.port ?? 4317), null, 'server', 1, 65535);
    const response = await fetch(`http://127.0.0.1:${port}/api/selection`, { redirect: 'error', signal: AbortSignal.timeout(5_000) })
      .catch(() => { throw new Error(`Cannot reach Supplydrop on port ${port}. Start supplydrop serve or pass --server <port>.`); });
    if (!response.ok) throw new Error(`Selection server returned ${response.status}`);
    console.log(JSON.stringify(await response.json(), null, 2));
    return;
  }
  const unknownKind = values.kind?.replace(/^-/, '').split(',').find(kind => !kinds.includes(kind));
  if (unknownKind) throw new Error(`Unknown kind: ${unknownKind}`);
  const limit = integer(values.limit, command === 'analyze' ? 50 : 30, 'limit', 1, 1000);
  const offset = integer(values.offset, 0, 'offset', 0, Number.MAX_SAFE_INTEGER);
  const minAnimations = integer(values['min-animations'], null, 'min-animations', 1, Number.MAX_SAFE_INTEGER);
  const withAnimation = values['with-animation'] ?? [];
  const includeMannequin = values['include-mannequin'];
  if (values.server !== undefined) {
    const port = integer(values.server, null, 'server', 1, 65535);
    if (generationInput || generatedAsset || masterInput || motion) {
      const result = masterInput ? await masterOnServer(port, masterInput) : generationInput ? await generateOnServer(port, generationInput)
        : motion ? await serverJson(port, 'generated/motion', motion) : await serverJson(port, 'generated/delete', generatedAsset);
      if (result.error) process.exitCode = 1;
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (command === 'packs') {
      const result = packAction ? await serverJson(port, 'custom-packs', packAction === 'create' ? { name: positionals[1] } : undefined)
        : packChange ? await serverJson(port, 'packs/preferences', packChange)
        : packDownload ? await fetchOnServer(port, packDownload, !values.plan, 'packs/download')
        : packRemoval ? await serverJson(port, 'packs/remove', packRemoval)
          : await serverJson(port, `packs/inventory?${new URLSearchParams(inventoryFilters)}`);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (command === 'sets') {
      const { sets } = await serverJson(port, `motion-sets?${new URLSearchParams(project && { project })}`);
      console.log(JSON.stringify(namedSets(sets, positionals[0]), null, 2));
      return;
    }
    if (command === 'fetch' || command === 'picks') {
      const result = command === 'fetch' ? await fetchOnServer(port, { project, list, path, pack, set, nanite: values.nanite, update: values.update }, values.apply) : await picksOnServer(port, positionals[0], values);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (command === 'tags') {
      const { tags } = await serverJson(port, `tags?${new URLSearchParams(values.ai ? { ai: '1' } : {})}`);
      console.log(JSON.stringify({ tags }, null, 2));
      return;
    }
    if (command === 'labels') {
      const { labels } = await serverJson(port, `labels?${new URLSearchParams({ project, ...(values.since && { since: values.since }) })}`);
      console.log(JSON.stringify({ labels }, null, 2));
      return;
    }
    if (command === 'tag') {
      const { results } = await serverJson(port, 'tags?format=cli', { paths: positionals, pack, add: values.add, remove: values.remove });
      console.log(JSON.stringify({ results }, null, 2));
      return;
    }
    const params = new URLSearchParams({ q: positionals.join(' '), limit: String(limit), offset: String(offset), format: 'cli' });
    for (const name of ['kind', 'pack', 'skeleton']) if (values[name] !== undefined) params.set(name, values[name]);
    if (values['hide-composites']) params.set('composites', 'hidden');
    if (minAnimations !== null) params.set('minAnimations', String(minAnimations));
    for (const phrase of withAnimation) params.append('withAnimation', phrase);
    for (const tag of values.tag ?? []) params.append('tag', tag);
    for (const tag of values['ai-tag'] ?? []) params.append('aiTag', tag);
    if (includeMannequin) params.set('includeMannequin', '1');
    if (fields) params.set('in', fields.join(','));
    if (packScope) params.set('packScope', packScope);
    if (values['with-coverage']) params.set('coverage', '1');
    const response = await fetch(`http://127.0.0.1:${port}/api/search?${params}`, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? `Search server returned ${response.status}`);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const model = values.model || process.env.SUPPLYDROP_MODEL;
  if (command === 'analyze' && !model) throw new Error('Set --model or SUPPLYDROP_MODEL to a served vision model');
  const file = resolve(values.db ?? defaultDb());
  const previews = `${file}.previews`;
  const db = openCatalog(file, { readOnly: command === 'audit-materials' || (command === 'backfill-materials' && !values.apply) || (command === 'backup' && values.verify) });
  const sounds = customPacks(db, file, config.generatedSounds);
  if (command === 'serve') {
    initQueue(db);
    const { serve } = await import('./server.js');
    const embedder = await loadEmbedder();
    const minFreeGib = integer(values['min-free-gib'], 10, 'min-free-gib', 1, 100_000);
    const open = (config, values, port) => {
      const { 'stage-worker': stageWorker, scratch, cache } = values;
      const stage = stageWorker && scratch && cache;
      if (!stage && (stageWorker || scratch || cache)) {
        console.error(`supplydrop: Unreal steps are off, because these are not set: ${['stage-worker', 'scratch', 'cache'].filter(name => !values[name]).join(', ')}`);
      }
      const fetching = stage && { worker: resolve(stageWorker), scratch: resolve(scratch), cache: resolve(cache), catalog: file, minFreeGib, meshModels: config.meshModels };
      // What import from the page runs with: the settings file's, as import without flags would.
      const importing = { file, visions: visionsOf(config.vision), limits: config.limits, editors: config.editors ?? 1, minFreeGib,
        executablePath: process.env.SUPPLYDROP_CHROME, stage: stage && { stageWorker, scratchRoot: scratch, cacheRoot: cache } };
      return serve(db, previews, port, embedder, fetching, importing, { ...config, llms: chosenLlms(config), file }, reopenWhenIdle);
    };
    const close = async server => {
      server.close();
      server.stopAgent();
      await Promise.all([server.imports.stop(), server.stopFetch(), server.stopGeneration()]);
    };
    let server = await open(config, values, integer(values.port, 4317, 'port', 0, 65535)).catch(error => {
      if (error.code !== 'EADDRINUSE') throw error;
      throw new Error(`Port ${error.port} is taken. If Supplydrop is already running, open http://127.0.0.1:${error.port}/. If not, set another port in ${configFile()}`);
    });
    const { port } = server.address();
    console.log(JSON.stringify({ url: `http://127.0.0.1:${port}/` }));
    let stopping = false;
    let reopening;
    // Settings changed on the page take effect by opening the server anew, once nothing is running.
    function reopenWhenIdle() {
      reopening ??= (async () => {
        do await sleep(200); while (server.busy() && !stopping);
        if (stopping) return;
        reopening = undefined;
        const config = readConfig(configFile());
        const closed = new Promise(done => server.once('close', done));
        await close(server);
        server.closeAllConnections();
        await closed;
        applyToEnvironment(config);
        server = await open(config, withSettings(given, config, options), port);
      })().catch(error => {
        console.error(`supplydrop: could not apply the settings: ${error.message}`);
        process.exit(1);
      });
    }
    const stop = () => {
      if (stopping) return;
      stopping = true;
      void Promise.all([close(server), server.stopInstalling()]).finally(() => {
        db.close();
        process.exit();
      });
    };
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
    // The desktop parent closes its pipe even if Windows cannot deliver a signal.
    if (process.env.SUPPLYDROP_DESKTOP === '1') process.stdin.on('end', stop).resume();
    return;
  }
  try {
    let result;
    if (packAction) result = packAction === 'create' ? { pack: sounds.create(positionals[1]) } : { packs: sounds.list() };
    if (generatedAsset) result = sounds.delete(generatedAsset);
    if (motion) result = await (await import('./motion.js')).saveMotion(db, previews, sounds, motion);
    if (masterInput) {
      const { meshJobs } = await import('./mesh-generate.js');
      const meshes = meshJobs(db, previews, sounds, config);
      let job;
      const interrupt = () => { if (job && !job.endedAt && job.state !== 'stopping') meshes.stop(job.id); };
      process.once('SIGINT', interrupt).once('SIGTERM', interrupt);
      const progress = setInterval(() => { if (job?.progress !== progress.last) console.error(progress.last = job?.progress); }, 2000);
      try {
        job = meshes.master(masterInput);
        await meshes.wait();
        result = generationResult(job);
      } finally {
        clearInterval(progress);
        process.off('SIGINT', interrupt).off('SIGTERM', interrupt);
        await meshes.shutdown();
      }
    }
    if (generationInput) {
      const { generationJobs } = await import('./generate.js');
      const { briefStore } = await import('./briefs.js');
      const generation = generationJobs(db, previews, sounds, config);
      let job;
      const interrupt = () => { if (job && !job.endedAt && job.state !== 'stopping') generation.stop(job.id); };
      process.once('SIGINT', interrupt).once('SIGTERM', interrupt);
      try {
        job = generation.enqueue(generationInput, { direction: briefStore(db, sounds.briefRoot).direct('Sound', generationInput.prompt, generationInput) });
        await generation.wait();
        result = generationResult(job);
      } finally {
        process.off('SIGINT', interrupt).off('SIGTERM', interrupt);
        await generation.shutdown();
      }
    }
    if (command === 'backfill-materials') {
      const report = JSON.parse(readFileSync(positionals[0], 'utf8'));
      const { jobs, ...details } = backfillPlan(db, report, { pack, paths: path, limit: values.limit ? limit : Infinity });
      result = { ...details, queued: jobs.map(({ listing, targets }) => ({ pack: listing.id, title: listing.title,
        paths: [...targets.keys()].filter(key => !targets.get(key).done) })) };
      if (values.apply && jobs.length) {
        const stop = new AbortController();
        const interrupt = () => stop.abort(new Error('Backfill interrupted; rerun the same command to resume'));
        process.once('SIGINT', interrupt);
        process.once('SIGTERM', interrupt);
        try {
          Object.assign(result, await runMaterialBackfill(db, file, jobs, { signal: stop.signal,
            stageWorker: values['stage-worker'], scratchRoot: values.scratch, cacheRoot: values.cache,
            minFreeGib: integer(values['min-free-gib'], 10, 'min-free-gib', 1, 100_000), log: message => console.error(message) }));
          if (result.failed.length) process.exitCode = 1;
        } finally {
          process.off('SIGINT', interrupt);
          process.off('SIGTERM', interrupt);
        }
      }
    }
    if (command === 'status' || command === 'import') {
      initQueue(db);
      const visions = visionsOf(values.vision);
      if (command === 'status') result = queueStatus(db, visions.map(vision => vision.analyzer), (await loadEmbedder()).id);
      if (command === 'import') {
        sounds.registerExisting();
        const stages = !values['no-stage'] && (values['stage-worker'] || values.scratch || values.cache);
        if (stages && !(values['stage-worker'] && values.scratch && values.cache)) throw new Error('import needs all of stageWorker, scratch and cache');
        if (values.pack && !values.redo) throw new Error('--pack picks what --redo does again');
        const redone = Object.fromEntries([...new Set(values.redo)].map(step => [step, redoStep(db, step, values.pack ?? null)]));
        const stop = new AbortController();
        const interrupt = () => stop.abort(new Error('Queue interrupted; persisted work can be resumed'));
        process.once('SIGINT', interrupt);
        process.once('SIGTERM', interrupt);
        try {
          result = await runQueue(db, file, { visions, signal: stop.signal, limits: config.limits, usage: usageWindows(), sync: Boolean(stages),
            editors: integer(values.editors, 1, 'editors', 1, 6),
            ...(stages && { stageWorker: values['stage-worker'], scratchRoot: values.scratch, cacheRoot: values.cache }),
            minFreeGib: integer(values['min-free-gib'], 10, 'min-free-gib', 1, 100_000),
            noWait: values['no-wait'], retryVision: values['retry-vision'], executablePath: process.env.SUPPLYDROP_CHROME });
          result = { ...result, ...queueStatus(db, visions.map(vision => vision.analyzer), (await loadEmbedder()).id) };
          if (values.redo) result = { redone, ...result };
          if (result.summary.failed) process.exitCode = 1;
        } finally {
          process.off('SIGINT', interrupt);
          process.off('SIGTERM', interrupt);
        }
      }
    }
    if (command === 'fetch' || packDownload) {
      const configured = values['stage-worker'] && values.scratch && values.cache;
      const scratch = configured && resolve(values.scratch);
      const plan = packDownload ? planPackDownload(db, packDownload, configured && { scratch })
        : planFetch(db, fetchChoices(db, { list, path, pack, set }, previews), projectFile(db, project), values.nanite, values.update, { keepExisting: set !== undefined });
      result = plan.download ?? plan;
      if (packDownload ? !values.plan : values.apply) {
        if (!configured) throw new Error('fetch --apply needs --stage-worker, --scratch and --cache');
        const stop = new AbortController();
        const interrupt = () => stop.abort(new Error('Fetch interrupted'));
        process.once('SIGINT', interrupt).once('SIGTERM', interrupt);
        try {
          const startedAt = Date.now();
          let last;
          result = await applyFetch(plan, { db, worker: resolve(values['stage-worker']), scratch,
            cache: resolve(values.cache), catalog: file, meshModels: config.meshModels, signal: stop.signal, onProgress: line => console.error(line),
            minFreeGib: integer(values['min-free-gib'], 10, 'min-free-gib', 1, 100_000),
            onPhase: (name, details) => {
              if (last?.name === name && last?.pack === details?.pack) return;
              last = { name, ...details };
              phaseLine({ ...last, startedAt: Date.now() }, startedAt);
            } });
          phaseLine({ name: 'done', startedAt: Date.now() }, startedAt);
        } finally {
          process.off('SIGINT', interrupt).off('SIGTERM', interrupt);
        }
      }
    }
    if (command === 'backup') {
      const { runBackup, verifyBackup } = await import('./backup.js');
      result = values.verify
        ? verifyBackup(positionals[0])
        : runBackup(db, file, config, { tier: values.tier ?? 'with-masters', target: positionals[0], dryRun: Boolean(values['dry-run']) });
      if (values.verify && !result.ok) process.exitCode = 1;
    }
    if (command === 'storage') {
      const { archiveGenerated, cleanStorage, compactStorage, storageSummary } = await import('./storage.js');
      const effective = { ...config, ...(values.scratch && { scratch: resolve(values.scratch) }), ...(values.cache && { cache: resolve(values.cache) }) };
      const [sub, target] = positionals;
      if (!sub) result = await storageSummary(db, file, effective);
      else if (sub === 'clean') result = await cleanStorage(db, file, effective, { target, dryRun: !values.apply });
      else if (sub === 'compact') result = await compactStorage(db, file, effective, { target, dryRun: !values.apply });
      else if (sub === 'archive') {
        result = await archiveGenerated(file, effective, {
          target,
          archiveDir: values.to,
          olderThanDays: integer(values['older-than-days'], 0, 'older-than-days', 0, 10000),
          dryRun: !values.apply,
        });
      }
    }
    if (command === 'ingest') result = await ingest(db, resolve(positionals[0]), previews);
    if (command === 'picks') {
      const [list] = positionals;
      if (values.add && !list) throw new Error('picks --add needs a list name');
      const added = values.add ? addPicks(db, list, values.add, values.pack) : undefined;
      const url = values.add ? `http://127.0.0.1:${config.port ?? 4317}/?${new URLSearchParams({ list, only: '1' })}` : undefined;
      result = list ? { list, added, url, results: picks(db, list, previews) } : { lists: pickLists(db) };
    }
    if (command === 'projects') {
      const [action, value] = positionals;
      result = { projects: action === 'add' ? addProject(db, value) : action === 'remove' ? removeProject(db, value) : projects(db) };
    }
    if (command === 'sets') {
      const sets = motionSets(db);
      result = namedSets(project ? sets.map(each => setInProject(db, each, projectFile(db, project))) : sets, positionals[0]);
    }
    if (command === 'folders') {
      const [action, value] = positionals;
      result = { folders: action === 'add' ? addFolder(db, value) : action === 'remove' ? removeFolder(db, value) : folders(db) };
    }
    if (command === 'tags') result = { tags: tagCounts(db, { ai: values.ai }) };
    if (command === 'labels') result = { labels: await projectLabels(db, findProject(db, project), values.since) };
    if (command === 'tag') {
      result = { results: changeTags(db, resolveAssetPaths(db, positionals, pack), { add: values.add, remove: values.remove }, previews) };
    }
    const scratchRoot = values.scratch && resolve(values.scratch);
    if (command === 'packs' && !packDownload && !packAction) result = packChange ? setPackPreference(db, packChange)
      : packRemoval ? await removeKeptCopy(db, packRemoval, scratchRoot)
        : await packInventory(db, previews, values.cache && resolve(values.cache), { ...inventoryFilters, scratchRoot });
    if (command === 'coverage') result = { packs: coverage(db, values) };
    if (command === 'audit-materials') result = auditMaterials(db, previews, { pack, paths: path });
    if (command === 'search') {
      result = await search(db, positionals.join(' '), { ...values, tags: values.tag, aiTags: values['ai-tag'], composites: !values['hide-composites'], minAnimations, withAnimation,
        includeMannequin, fields, packScope, downloaded: packScope === 'downloaded' ? await downloadedPackIds(db, values.cache && resolve(values.cache), scratchRoot) : undefined,
        withKindCounts: values['with-coverage'], limit, offset }, previews, await loadEmbedder());
      if (values['with-coverage']) result.coverage = coverage(db, values);
    }
    if (command === 'analyze') {
      const openaiUrl = values['openai-url'] || process.env.SUPPLYDROP_OPENAI_URL;
      const protocol = openaiUrl ? 'openai' : 'ollama';
      const endpoint = openaiUrl ? new URL(openaiUrl) : new URL('/api/chat', process.env.SUPPLYDROP_OLLAMA_URL || 'http://127.0.0.1:11434');
      if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('Vision endpoint must use HTTP or HTTPS');
      result = await analyze(db, previews, { pack: values.pack, model, endpoint, protocol, limit });
    }
    console.log(JSON.stringify(result, null, 2));
  } finally {
    db.close();
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(`supplydrop: ${error.message}${error.cause?.message ? ` (${error.cause.message})` : ''}`);
  process.exitCode = 1;
}
