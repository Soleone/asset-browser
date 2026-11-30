#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from './analyzer.js';
import { addPicks, coverage, defaultDb, embedAssets, ingest, kinds, openCatalog, pickLists, picks, search } from './catalog.js';
import { loadEmbedder } from './embeddings.js';
import { addProject, applyFetch, planFetch, projectFile, projects, removeProject } from './fetch.js';
import { parseVision } from './labelers.js';
import { initQueue, queueAdd, queueRestage, queueStatus, runQueue } from './queue.js';
import { usageWindows } from './usage.js';
import { renderAssets } from './render.js';
import { serve } from './server.js';

const help = `Usage:
  asset-browser ingest <manifest.json> [--db path]
  asset-browser search <words> [--kind kind] [--pack pack] [--skeleton value] [--hide-composites] [--limit 30] [--offset 0] [--db path]
  asset-browser coverage [--kind kind] [--pack pack] [--db path]
  asset-browser analyze [--pack pack] [--model name] [--openai-url url] [--limit 50] [--db path]
  asset-browser embed [--pack pack] [--limit n] [--db path]
  asset-browser render [--pack pack] [--limit n] [--db path]
  asset-browser serve [--port 4317] [--stage-worker path --scratch dir --cache dir] [--db path]
  asset-browser picks [list [--add /Game/path ...] [--pack pack]] [--db path]
  asset-browser projects [add path/Game.uproject | remove name] [--db path]
  asset-browser fetch (--list name | --path /Game/... --pack pack) --project (name | path/Game.uproject)
                      [--apply --stage-worker path --scratch dir --cache dir] [--db path]
  asset-browser config
  asset-browser unreal-exporter
  asset-browser import [--stage-worker path --scratch dir --cache dir] [--vision codex:gpt-6-luna:medium ...] [--min-free-gib 10]
                       [--editors 1] [--db path]
  asset-browser queue-add <inventory.json> [--db path]
  asset-browser queue-restage <listingId...> [--db path]
  asset-browser queue-status [--vision codex:gpt-6-luna:medium ...] [--db path]
  asset-browser queue-run [--stage-worker path --scratch dir --cache dir] [--vision codex:gpt-6-luna:medium ...]
                          [--min-free-gib 10] [--backlog 3] [--no-wait] [--retry-vision] [--editors 1] [--db path]

Search returns word matches first, then assets with a similar meaning once embed has run. Each result's text says
everything known about the asset; --hide-composites leaves out sound cues, blend spaces and montages, which only arrange sounds or clips already listed.
--skeleton lists the meshes and animations on one skeleton, given as the Skeleton value in a result's metadata;
with it, the words are optional.
Fetch plans copying picked assets and the packages they need into a project; it lists packs to download,
files, conflicts and blockers, and changes nothing. --apply downloads each pack with the stage worker, copies
the files into the project's Content without overwriting, and removes the download.
Projects lists the projects fetch can add to by name; the page offers the same list. Serve with --stage-worker,
--scratch and --cache to add assets to a project from the page.
Serve opens a local page to browse thumbnails and pick assets into named lists; picks prints a list for agents.
Picks --add adds assets to a list (made on first use) and prints a link that opens the page showing only that list.
Config prints the settings file, which can hold db, port, stageWorker, scratch, cache and unrealExe (absolute
paths), so commands need no flags for them; flags and ASSET_BROWSER_DB win over it.
Import reads the Fab library (a short editor window), queues packs it hasn't seen, then downloads, exports and
labels until every pack is done. Stop it any time with Ctrl-C and run it again to go on; the editor closes with it, and
a pack that was downloading starts over. The settings file can hold "vision" (the lanes) and "limits" per provider:
"windows", how many 5-hour windows a lane uses per run before it stops (unset: waits for every reset), "reserve",
the percent of the 5-hour and the weekly window left for other apps (the weekly part shrinks as its reset nears), and "parallel", how many batches a lane sends at
once (default 1), e.g. "limits": {"codex": {"windows": 2, "reserve": 10, "parallel": 3}}. "editors" (or --editors)
is how many scratch editors stage packs at once, on MCP ports 8016 and up (default 1). The log is also appended to
<db>.queue.log.
Queue-restage puts imported packs back in line, so queue-run exports them again with the current exporter.
Commands return JSON on stdout. Coverage counts ingested assets; queue-status includes listing-only packs.
Repeat --vision to label in parallel, e.g. --vision codex:gpt-6-luna:medium --vision claude:claude-haiku-5-5:medium.
Render draws models, animations and textured materials from their exported files in a headless browser (Edge on
Windows, else the Chromium in ASSET_BROWSER_CHROME): a picture each, and for animations a sheet of six poses.
Kinds: ${kinds.join(', ')}
Analyze defaults to local Ollama. Use --openai-url or ASSET_BROWSER_OPENAI_URL for a Chat Completions endpoint.`;

// Settings that would otherwise be typed on every run, by the flag each one fills in.
const configFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'asset-browser', 'config.json');
const settingFlags = { db: 'db', port: 'port', stageWorker: 'stage-worker', scratch: 'scratch', cache: 'cache', unrealExe: null,
  vision: 'vision', limits: null, editors: 'editors' };

function readConfig(file) {
  if (!existsSync(file)) return {};
  const config = JSON.parse(readFileSync(file, 'utf8'));
  for (const [key, value] of Object.entries(config)) {
    if (!(key in settingFlags)) throw new Error(`Unknown setting ${key} in ${file}`);
    if (key === 'vision') {
      if (!Array.isArray(value) || !value.length) throw new Error(`vision in ${file} must list lanes like "codex:gpt-6-luna:medium"`);
      value.forEach(parseVision);
    } else if (key === 'limits') {
      for (const [provider, { windows, reserve, parallel, ...rest }] of Object.entries(value)) {
        if (!['codex', 'claude'].includes(provider) || Object.keys(rest).length
          || (windows !== undefined && !(Number.isInteger(windows) && windows >= 1))
          || (reserve !== undefined && !(Number.isInteger(reserve) && reserve >= 0 && reserve < 100))
          || (parallel !== undefined && !(Number.isInteger(parallel) && parallel >= 1 && parallel <= 8))) {
          throw new Error(`limits in ${file} take codex and claude, each with windows (1 or more), reserve (a percent from 0 to 99) and parallel (1 to 8)`);
        }
      }
    } else if (key === 'editors') {
      if (!(Number.isInteger(value) && value >= 1 && value <= 6)) throw new Error(`editors in ${file} must be an integer from 1 to 6`);
    } else if (key !== 'port' && !isAbsolute(value)) throw new Error(`${key} in ${file} must be an absolute path`);
  }
  return config;
}

function integer(value, fallback, name, min, max) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error(`--${name} must be an integer from ${min} to ${max}`);
  }
  return Number(value);
}

async function main([command, ...args]) {
  if (!command || command === '--help' || command === 'help' || args.includes('--help')) {
    console.log(help);
    return;
  }
  const commandOptions = new Map([
    ['ingest', []], ['search', ['kind', 'pack', 'skeleton', 'hide-composites', 'limit', 'offset']],
    ['coverage', ['kind', 'pack']], ['analyze', ['pack', 'model', 'openai-url', 'limit']], ['embed', ['pack', 'limit']], ['render', ['pack', 'limit']], ['unreal-exporter', []],
    ['serve', ['port', 'stage-worker', 'scratch', 'cache']], ['picks', ['add', 'pack']], ['projects', []], ['fetch', ['list', 'path', 'pack', 'project', 'apply', 'stage-worker', 'scratch', 'cache']],
    ['queue-add', []], ['queue-restage', []], ['queue-status', ['vision']], ['config', []],
    ['queue-run', ['stage-worker', 'scratch', 'cache', 'vision', 'min-free-gib', 'backlog', 'no-wait', 'retry-vision', 'editors']],
    ['import', ['stage-worker', 'scratch', 'cache', 'vision', 'min-free-gib', 'editors']],
  ]);
  if (!commandOptions.has(command)) throw new Error(`Unknown command: ${command}. See --help.`);
  const options = command === 'unreal-exporter' ? [] : ['db', ...commandOptions.get(command)];
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: Object.fromEntries(options.map(name => [name, { type: ['no-wait', 'retry-vision', 'apply', 'hide-composites'].includes(name) ? 'boolean' : 'string',
      multiple: ['vision', 'add'].includes(name) }])) });
  if (['ingest', 'queue-add'].includes(command) ? positionals.length !== 1 : ['search', 'queue-restage'].includes(command) ? !positionals.length && !values.skeleton
    : command === 'projects' ? ![0, 2].includes(positionals.length) || (positionals.length && !['add', 'remove'].includes(positionals[0]))
    : positionals.length > (command === 'picks' ? 1 : 0)) {
    throw new Error(`Invalid arguments for ${command}. See --help.`);
  }
  const config = readConfig(configFile());
  if (command === 'config') {
    console.log(JSON.stringify({ file: configFile(), settings: config }, null, 2));
    return;
  }
  if (config.unrealExe) process.env.ASSET_BROWSER_UNREAL_EXE ??= config.unrealExe;
  for (const [key, flag] of Object.entries(settingFlags)) {
    if (options.includes(flag) && values[flag] === undefined && config[key] !== undefined && !(flag === 'db' && process.env.ASSET_BROWSER_DB)) {
      values[flag] = flag === 'vision' ? config[key] : String(config[key]);
    }
  }
  if (command === 'unreal-exporter') {
    console.log(JSON.stringify({ script: fileURLToPath(new URL('../unreal/export_catalog.py', import.meta.url)) }));
    return;
  }
  if (values.kind && !kinds.includes(values.kind)) throw new Error(`Unknown kind: ${values.kind}`);
  const limit = ['embed', 'render'].includes(command) ? integer(values.limit, -1, 'limit', 1, Number.MAX_SAFE_INTEGER)
    : integer(values.limit, command === 'analyze' ? 50 : 30, 'limit', 1, 1000);
  const offset = integer(values.offset, 0, 'offset', 0, Number.MAX_SAFE_INTEGER);
  const model = values.model || process.env.ASSET_BROWSER_MODEL;
  if (command === 'analyze' && !model) throw new Error('Set --model or ASSET_BROWSER_MODEL to a served vision model');
  const file = resolve(values.db ?? defaultDb());
  const previews = `${file}.previews`;
  const db = openCatalog(file);
  if (command === 'serve') {
    const stage = values['stage-worker'] || values.scratch || values.cache;
    if (stage && !(values['stage-worker'] && values.scratch && values.cache)) throw new Error('serve needs all of --stage-worker, --scratch and --cache');
    const fetching = stage && { worker: resolve(values['stage-worker']), scratch: resolve(values.scratch), cache: resolve(values.cache), catalog: file };
    const server = await serve(db, previews, integer(values.port, 4317, 'port', 0, 65535), await loadEmbedder(), fetching);
    console.log(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/` }));
    return;
  }
  try {
    let result;
    if (command.startsWith('queue-') || command === 'import') {
      initQueue(db);
      const visions = [...new Set(values.vision ?? ['codex:gpt-6-luna:medium'])].map(parseVision);
      if (command === 'queue-add') result = queueAdd(db, JSON.parse(readFileSync(positionals[0], 'utf8')));
      if (command === 'queue-restage') result = queueRestage(db, positionals);
      if (command === 'queue-status') result = queueStatus(db, visions.map(vision => vision.analyzer));
      if (command === 'import') {
        if (!values['stage-worker'] || !values.scratch || !values.cache) throw new Error('import needs stageWorker, scratch and cache in the settings file or as flags');
        // Staging never waits for labels here: downloads go on while a lane waits for its reset or has used its windows.
        values.backlog = String(Number.MAX_SAFE_INTEGER);
      }
      if (command === 'queue-run' || command === 'import') {
        const stop = new AbortController();
        const interrupt = () => stop.abort(new Error('Queue interrupted; persisted work can be resumed'));
        process.once('SIGINT', interrupt);
        process.once('SIGTERM', interrupt);
        try {
          result = await runQueue(db, file, { visions, signal: stop.signal, limits: config.limits, usage: usageWindows(), sync: command === 'import',
            editors: integer(values.editors, 1, 'editors', 1, 6),
            stageWorker: values['stage-worker'], scratchRoot: values.scratch, cacheRoot: values.cache,
            minFreeGib: integer(values['min-free-gib'], 10, 'min-free-gib', 1, 100_000),
            backlog: integer(values.backlog, 3, 'backlog', 1, Number.MAX_SAFE_INTEGER), noWait: values['no-wait'], retryVision: values['retry-vision'] });
          if (result.summary.failed) process.exitCode = 1;
        } finally {
          process.off('SIGINT', interrupt);
          process.off('SIGTERM', interrupt);
        }
      }
    }
    if (command === 'fetch') {
      if (!values.project || Boolean(values.list) === Boolean(values.path) || Boolean(values.path) !== Boolean(values.pack)) {
        throw new Error('fetch needs --project and either --list or --path with --pack');
      }
      const chosen = values.list ? picks(db, values.list, previews) : [{ pack: values.pack, path: values.path }];
      if (!chosen.length) throw new Error(`No picks in list ${values.list}`);
      result = planFetch(db, chosen, projectFile(db, values.project));
      if (values.apply) {
        if (!values['stage-worker'] || !values.scratch || !values.cache) throw new Error('fetch --apply needs --stage-worker, --scratch and --cache');
        result = await applyFetch(result, { worker: resolve(values['stage-worker']), scratch: resolve(values.scratch), cache: resolve(values.cache), catalog: file });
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
    if (command === 'coverage') result = { packs: coverage(db, values) };
    if (command === 'search') result = { ...await search(db, positionals.join(' '), { ...values, composites: !values['hide-composites'], limit, offset }, previews, await loadEmbedder()), coverage: coverage(db, values) };
    if (command === 'render') result = await renderAssets(db, previews, { pack: values.pack, limit,
      executablePath: process.env.ASSET_BROWSER_CHROME, log: line => console.error(line) });
    if (command === 'embed') result = await embedAssets(db, await loadEmbedder(), { pack: values.pack, limit });
    if (command === 'analyze') {
      const openaiUrl = values['openai-url'] || process.env.ASSET_BROWSER_OPENAI_URL;
      const protocol = openaiUrl ? 'openai' : 'ollama';
      const endpoint = openaiUrl ? new URL(openaiUrl) : new URL('/api/chat', process.env.ASSET_BROWSER_OLLAMA_URL || 'http://127.0.0.1:11434');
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
  console.error(`asset-browser: ${error.message}${error.cause?.message ? ` (${error.cause.message})` : ''}`);
  process.exitCode = 1;
}
