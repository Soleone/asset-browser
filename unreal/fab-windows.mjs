#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import { readBmp } from '../src/media.js';

const engine = process.env.ASSET_BROWSER_UNREAL_EXE;
// The first of ten MCP ports this worker may use; withProject picks one and sets url.
const port = Number(process.env.ASSET_BROWSER_UNREAL_PORT || 8016);
let url;
const pythonToolset = 'editor_toolset.toolsets.python_scripting.PythonScriptingTools';
const exporter = readFileSync(new URL('./export_catalog.py', import.meta.url), 'utf8');
// The exit code that asks the queue to discard this workspace and stage the pack again from scratch.
const startOver = 75;
// Lines starting with "progress: " are shown in the import's log.
const progress = message => console.error(`progress: ${message}`);
// Lines starting with "status: " only replace this pack's line in the import's live status.
const status = message => console.error(`status: ${message}`);
const since = start => `${Math.round((Date.now() - start) / 1000)}s`;
const bytesIn = directory => readdirSync(directory, { recursive: true, withFileTypes: true })
  .reduce((sum, entry) => sum + (entry.isFile() ? statSync(join(entry.parentPath, entry.name)).size : 0), 0);
// Unreal exports most textures as BMPs, over twice the size of a PNG, so each becomes a PNG while the export goes on and
// a big pack's textures don't fill the disk. Level 2 makes PNGs as small as Unreal's own; level 1 was a quarter bigger.
async function pngFromBmp(bmp) {
  const png = bmp.replace(/\.bmp$/, '.png');
  await sharp(...readBmp(readFileSync(bmp))).png({ compressionLevel: 2 }).toFile(`${png}.part`);
  renameSync(`${png}.part`, png);
  rmSync(bmp);
}

// A texture's BMP is complete once its row is in the export's journal.
async function pngsFromJournal(workspace) {
  const journal = join(workspace, 'exported-done.jsonl');
  if (!existsSync(journal)) return;
  for (const line of readFileSync(journal, 'utf8').split('\n')) {
    let entry;
    try { entry = JSON.parse(line); }
    catch { continue; } // the empty last line, or the one being written
    for (const { file } of entry.row.media ?? []) {
      if (file.endsWith('.bmp') && existsSync(join(workspace, file))) await pngFromBmp(join(workspace, file));
    }
  }
}

// Publishes the export's manifest with every texture as a PNG.
async function publish(pending, manifest) {
  const data = JSON.parse(readFileSync(pending, 'utf8'));
  for (const entry of data.assets.flatMap(row => row.media ?? [])) {
    if (!entry.file.endsWith('.bmp')) continue;
    const bmp = join(dirname(pending), entry.file);
    if (existsSync(bmp)) await pngFromBmp(bmp);
    entry.file = entry.file.replace(/\.bmp$/, '.png');
  }
  writeFileSync(`${manifest}.part`, JSON.stringify(data));
  renameSync(`${manifest}.part`, manifest);
  rmSync(pending);
}

const quote = value => `'${value.replaceAll("'", "''")}'`;
// The worker runs under WSL or on Windows itself, where paths need no translation.
const windows = path => process.platform === 'win32' ? path : execFileSync('wslpath', ['-w', path], { encoding: 'utf8' }).trim();
const powershell = script => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`],
  { encoding: 'utf8', timeout: 50_000 }).trim();

function project(directory) {
  // Unreal warns about project names over 20 characters; the folder name's end (listing id tail and random suffix) is unique.
  const name = `Fab_${basename(directory).replace(/[^a-z0-9_]/gi, '_').slice(-15)}`;
  return { directory, name, file: windows(join(directory, `${name}.uproject`)), log: join(directory, 'Saved', 'Logs', `${name}.log`) };
}

async function poll(run, timeout, message) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await run();
    if (result) return result;
    await sleep(1500);
  }
  throw new Error(message);
}

// Not fetch: its built-in 5 minute wait for response headers cuts off a long media export.
function post(headers, body, timeout) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: 'POST', headers, signal: AbortSignal.timeout(timeout) }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
      response.on('error', reject);
    });
    req.on('error', error => {
      if (error.name === 'AbortError') error.message = `The scratch editor did not answer within ${timeout < 60_000 ? `${timeout / 1000} seconds` : `${timeout / 60_000} minutes`}`;
      reject(error);
    });
    req.end(body);
  });
}

async function connect({ name, file }, pid) {
  let session;
  let id = 0;
  async function request(method, params, timeout = 10_000) {
    const notifications = method.startsWith('notifications/');
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (session) Object.assign(headers, { 'Mcp-Session-Id': session, 'MCP-Protocol-Version': '2025-11-25' });
    const response = await post(headers, JSON.stringify({ jsonrpc: '2.0', ...(notifications ? {} : { id: ++id }), method, params }), timeout);
    if (response.status < 200 || response.status > 299) throw new Error(`Scratch MCP HTTP ${response.status}`);
    if (notifications) return;
    session ??= response.headers['mcp-session-id'];
    const body = JSON.parse(response.text);
    if (body.error || body.result?.isError) throw new Error(body.error?.message ?? body.result.content[0].text);
    return body.result;
  }
  const identity = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {},
    clientInfo: { name: 'asset-browser', version: '0.1' } }, 1500);
  const instance = identity._meta?.['com.epicgames.unrealengine/instance'];
  if (instance?.projectName !== name || instance.processId !== pid || instance.projectFile?.replaceAll('/', '\\').toLowerCase() !== file.toLowerCase() || !session) {
    throw new Error('MCP endpoint does not belong to the queue-owned scratch editor');
  }
  await request('notifications/initialized', {});
  async function call(tool_name, args = {}, timeout) {
    const result = await request('tools/call', { name: 'call_tool', arguments: { toolset_name: pythonToolset, tool_name, arguments: args } }, timeout);
    const data = JSON.parse(result.content[0].text);
    if (!Object.hasOwn(data, 'returnValue')) throw new Error(`Scratch Python failed: ${JSON.stringify(data).slice(0, 500)}`);
    return data.returnValue;
  }
  await call('read_me');
  return async (content, timeout) => {
    const result = await poll(async () => {
      try { return { value: await call('execute_python', { script: { language: 'Python', content } }, timeout) }; }
      catch (error) { if (!error.message.startsWith('Not run: the Unreal Editor is running a slow task')) throw error; }
    }, 120_000, 'Scratch editor remained busy');
    return typeof result.value === 'string' ? JSON.parse(result.value) : result.value;
  };
}

function running({ file }) {
  return Number(powershell(`$f=${quote(file)}; $p=@(Get-CimInstance Win32_Process -Filter "Name='UnrealEditor.exe'" | Where-Object {
    $_.CommandLine -and $_.CommandLine.IndexOf($f,[StringComparison]::OrdinalIgnoreCase) -ge 0 });
    if($p.Count -gt 1){throw 'Multiple editors for one scratch project'}; if($p.Count -eq 1){$p[0].ProcessId}`));
}

// A modal dialog blocks a normal close and left editors open for hours, so a scratch editor that doesn't close is
// stopped: it holds nothing worth saving.
function closeProject(info, pid) {
  if (!pid) return;
  // After a crash the editor's crash reporter waits behind a dialog for someone to send or close it.
  powershell(`Get-CimInstance Win32_Process -Filter "Name='CrashReportClientEditor.exe'" | Where-Object { $_.CommandLine -match '-MONITOR=${pid}\\b' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  if (running(info) !== pid) return;
  powershell(`$p=Get-Process -Id ${pid}; if(-not ($p.CloseMainWindow() -and $p.WaitForExit(35000))){
    Stop-Process -Id ${pid} -Force; if(-not $p.WaitForExit(15000)){throw 'Scratch editor did not exit'}}`);
}

// An open editor keeps the port on its command line. A new one takes the first free port of the ten, since Windows can
// keep a just-closed editor's port busy for minutes and the new editor then never answers. After a few short packs in a
// row all ten can be busy for a while, so it waits for one rather than fail the pack (three failures stop all downloads).
async function editorPort(pid) {
  if (pid) return Number(powershell(`(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`).match(/-ModelContextProtocolPort=(\d+)/)[1]);
  return poll(() => Number(powershell(`$busy=@(Get-NetTCPConnection -LocalPort (${port}..${port + 9}) -ErrorAction SilentlyContinue | ForEach-Object LocalPort);
    ${port}..${port + 9} | Where-Object { $busy -notcontains $_ } | Select-Object -First 1`)), 15 * 60_000,
    `MCP ports ${port} to ${port + 9} stayed in use for 15 minutes`);
}

async function withProject(info, cache, run) {
  const { directory, name, file } = info;
  mkdirSync(join(directory, 'Config'), { recursive: true });
  mkdirSync(join(directory, 'Content'), { recursive: true });
  const projectFile = join(directory, `${name}.uproject`);
  const config = join(directory, 'Config', 'DefaultEditorPerProjectUserSettings.ini');
  const cacheWin = windows(cache);
  if (!existsSync(projectFile)) writeFileSync(projectFile, JSON.stringify({ FileVersion: 3,
    Plugins: ['Fab', 'ModelContextProtocol', 'AllToolsets', 'PythonScriptPlugin', 'GLTFExporter'].map(Name => ({ Name, Enabled: true })) }), { flag: 'wx' });
  if (!existsSync(config)) writeFileSync(config, `[/Script/Fab.FabSettings]\nCacheDirectoryPath=(Path="${cacheWin.replaceAll('\\', '/')}")\n`, { flag: 'wx' });
  // A material bake waits for the material's editor shaders, most of them for static lighting and debug view modes that
  // a bake never draws. Without them DOCKS' materials baked 15% faster into the same pixels.
  const engineConfig = join(directory, 'Config', 'DefaultEngine.ini');
  // Unreal reads r.ForceDebugViewModes both as a console variable and from the platform's renderer settings.
  if (!existsSync(engineConfig)) writeFileSync(engineConfig, '[/Script/Engine.RendererSettings]\nr.AllowStaticLighting=False\n'
    + 'r.ForceDebugViewModes=2\n\n[SystemSettings]\nr.ForceDebugViewModes=2\n', { flag: 'wx' });
  // Keep the Windows defaults separate so resumed workspaces pick them up without rewriting DefaultEngine.ini.
  const windowsConfig = join(directory, 'Config', 'Windows', 'WindowsEngine.ini');
  if (!existsSync(windowsConfig)) {
    mkdirSync(dirname(windowsConfig), { recursive: true });
    writeFileSync(windowsConfig, '[/Script/WindowsTargetPlatform.WindowsTargetSettings]\n'
      + 'DefaultGraphicsRHI=DefaultGraphicsRHI_DX12\n+D3D12TargetedShaderFormats=PCD3D_SM6\n', { flag: 'wx' });
  }
  status('starting the editor');
  const started = Date.now();
  const crashes = join(directory, 'Saved', 'Crashes');
  const crashCount = () => existsSync(crashes) ? readdirSync(crashes).length : 0;
  const crashesBefore = crashCount();
  let pid = running(info);
  const editor = await editorPort(pid);
  url = `http://127.0.0.1:${editor}/mcp`;
  // -NoTextureStreaming: baking a material whose textures are still streaming in crashes the editor (an IsValid assert).
  if (!pid) {
    pid = Number(powershell(`$env:TMP=${quote(cacheWin)}; $env:TEMP=$env:TMP;
      $p=Start-Process -FilePath ${quote(windows(engine))} -ArgumentList @(${quote(`"${file}"`)},'-ModelContextProtocolPort=${editor}',
      '-nosplash','-NoSourceControl','-NoLiveCoding','-NoSound','-NoRestoreOpenAssetTabs','-NoTextureStreaming') -PassThru; $p.Id`));
    if (!pid) throw new Error('Unreal Editor did not return a Windows PID');
  }
  // Stopping the import closes the editor too, so no window or download stays behind; a later run starts that pack again.
  const stop = () => { try { closeProject(info, pid); } finally { process.exit(130); } };
  process.once('SIGINT', stop).once('SIGTERM', stop);
  try {
    const python = await poll(async () => {
      try { return await connect(info, pid); }
      catch (error) {
        if (['TypeError', 'TimeoutError', 'AbortError'].includes(error.name) || ['ECONNREFUSED', 'ECONNRESET'].includes(error.code) || error.message.startsWith('Not run: the Unreal Editor is running a slow task')
          || error.message.startsWith(`Toolset '${pythonToolset}' not found`)) return;
        throw error;
      }
    }, 120_000, `Scratch editor did not become ready: ${info.log}`);
    progress(`editor ready in ${since(started)}`);
    const result = await run(python);
    closeProject(info, pid);
    return result;
  } catch (error) {
    try { closeProject(info, pid); } catch { console.error(`Scratch editor PID ${pid} did not close; workspace kept`); }
    // The queue leaves such a pack out until it is redone, since it would most likely crash the editor again.
    if (crashCount() > crashesBefore) throw new Error(`Unreal crashed on this pack; its crash report is in ${windows(crashes)}`);
    throw error;
  } finally {
    process.off('SIGINT', stop).off('SIGTERM', stop);
  }
}

const unpack = `import json
import unreal
import asyncio
def unpack(value):
    if isinstance(value, str): return unpack(json.loads(value))
    if isinstance(value, dict) and 'returnValue' in value: return unpack(value['returnValue'])
    return value
`;

async function owned(python) {
  const rows = [];
  let cursor = null;
  const seen = new Set();
  do {
    const result = await python(`${unpack}
args = dict(count=50)
${cursor ? `args['cursor'] = ${JSON.stringify(cursor)}` : ''}
r = unpack(await call_tool('FabToolset.FabToolset.SearchFabMyLibrary', **args))
{'rows': [{k: row.get(k) for k in ('listingId','title','fabUrl','installOptions','notInstallableReason')} for row in r['results']], 'next': r.get('nextCursor')}
`, 45_000);
    rows.push(...result.rows);
    cursor = result.next;
    if (seen.has(cursor)) throw new Error('Fab library repeated a pagination cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return [...new Map(rows.map(row => [row.listingId, row])).values()];
}

function optionsFor(rows, version) {
  const [major, minor] = version.match(/\d+\.\d+/)[0].split('.').map(Number);
  return rows.map(({ listingId, title, fabUrl, installOptions, notInstallableReason }) => {
    const options = (installOptions ?? []).filter(option => {
      const match = /^UE_(\d+)\.(\d+)$/.exec(option.engineVersion);
      return option.assetFormat === 'unreal-engine' && option.distributionMethod === 'asset_pack'
        && match && Number(match[1]) === major && Number(match[2]) <= minor;
    }).sort((a, b) => b.engineVersion.localeCompare(a.engineVersion, undefined, { numeric: true }));
    return { listingId, title, fabUrl: fabUrl || `https://www.fab.com/listings/${listingId}`,
      ...(options.length ? options[0] : { reason: notInstallableReason || 'No compatible Unreal asset pack' }) };
  });
}

async function noAi(python, listingId) {
  const detail = await python(`${unpack}
r = unpack(await call_tool('FabToolset.FabToolset.GetFabListingDetails', listingId=${JSON.stringify(listingId)}))
{'aiTrainingForbidden': r.get('aiTrainingForbidden')}
`, 45_000);
  if (typeof detail.aiTrainingForbidden !== 'boolean') throw new Error(`Could not verify the NoAI flag for ${listingId}`);
  return detail.aiTrainingForbidden;
}

async function stage({ listingId, title, engineVersion, workspace, cacheRoot, manifest }) {
  if (!/^[0-9a-f-]{36}$/.test(listingId) || !/^UE_\d+\.\d+$/.test(engineVersion) || workspace !== process.cwd()
    || manifest !== join(workspace, 'manifest.json')) throw new Error('Expected a queue-owned workspace');
  const info = project(workspace);
  const pending = join(workspace, 'exported.json');
  const marker = join(workspace, 'install-request.json');
  const done = join(workspace, 'download-complete');
  const complete = `Fab workflow completed for asset ${listingId}`;
  const completed = () => {
    if (existsSync(done)) return true;
    if (!existsSync(info.log) || !readFileSync(info.log, 'utf8').includes(complete)) return false;
    writeFileSync(done, '', { flag: 'wx' });
    return true;
  };
  if (existsSync(pending)) {
    closeProject(info, running(info));
    const data = JSON.parse(readFileSync(pending, 'utf8'));
    if (data.unrealVersion && data.assets?.length) { await publish(pending, manifest); return; }
  }
  const inFlight = existsSync(marker);
  const stageFinished = inFlight && completed();
  if (inFlight && !stageFinished && !running(info)) {
    console.error('fab-windows: the previous Fab install did not finish and its editor is gone; the pack starts over in a new workspace');
    process.exit(startOver);
  }
  await withProject(info, cacheRoot, async python => {
    if (!inFlight) {
      const option = { assetFormat: 'unreal-engine', distributionMethod: 'asset_pack', engineVersion };
      // The marker keeps the NoAI flag for a resumed install; the flag is pack metadata only.
      writeFileSync(marker, JSON.stringify({ ...option, fabNoAI: await noAi(python, listingId) }), { flag: 'wx' });
      const installed = await python(`${unpack}
unpack(await call_tool('FabToolset.FabToolset.InstallFabListing', listingId=${JSON.stringify(listingId)}, title=${JSON.stringify(title)}, **json.loads(${JSON.stringify(JSON.stringify(option))})))
`, 45_000);
      if (installed.status !== 'handed-to-editor') throw new Error(`Fab did not start the install: ${JSON.stringify(installed).slice(0, 350)}`);
    }
    const { fabNoAI } = JSON.parse(readFileSync(marker, 'utf8'));
    if (!stageFinished) {
      const started = Date.now();
      let shown = 0;
      await poll(() => {
        if (completed()) return true;
        if (Date.now() - shown > 10_000) {
          shown = Date.now();
          const gb = bytesIn(join(workspace, 'Content')) / 1e9;
          status(gb ? `downloading, ${gb.toFixed(1)} GB so far` : 'downloading');
        }
        if (!running(info)) throw new Error('Scratch editor exited before Fab completed');
        return false;
      }, 90 * 60_000, `Fab did not complete installation; check ${info.log}`);
      const mb = bytesIn(join(workspace, 'Content')) / 1e6;
      progress(`downloaded ${(mb / 1000).toFixed(1)} GB in ${since(started)} (${Math.round(mb / ((Date.now() - started) / 1000))} MB/s)`);
    }
    status('scanning Unreal asset registry');
    // Large packs build meshes for longer than 20 minutes, more so while other editors share the GPU.
    const exportStarted = Date.now();
    if (!statSync(join(workspace, 'Content')).isDirectory()) throw new Error('Missing staged Content directory');
    const statusFile = join(workspace, 'exported-progress.json');
    rmSync(statusFile, { force: true });
    let lastStatus;
    let converting;
    const showProgress = setInterval(() => {
      // publish converts what this misses and reports a conversion that fails.
      converting ??= pngsFromJournal(workspace).catch(() => {}).finally(() => { converting = null; });
      let next;
      try { next = JSON.parse(readFileSync(statusFile, 'utf8')); }
      catch { return; } // The file may not exist yet or may be in the middle of a write.
      const { phase, finished, total } = next;
      const text = total ? `${phase}, ${finished} of ${total}` : phase;
      if (text !== lastStatus) { lastStatus = text; status(text); }
    }, 2000);
    const exported = await python(`${unpack}
${exporter}
registry = unreal.AssetRegistryHelpers.get_asset_registry()
scan_started = monotonic()
registry.scan_paths_synchronous(['/Game'], force_rescan=True)
scan_seconds = round(monotonic() - scan_started)
path = ${JSON.stringify(windows(pending))}
result = await export_catalog(${JSON.stringify(listingId)}, '/Game', path, report_progress=True,
                              profile=${process.env.ASSET_BROWSER_PROFILE_IMPORT === '1' ? 'True' : 'False'})
result['seconds']['registry scan'] = scan_seconds
p = Path(path)
data = json.loads(p.read_text(encoding='utf-8'))
data['unrealVersion'] = unreal.SystemLibrary.get_engine_version()
data['fabNoAI'] = json.loads(${JSON.stringify(JSON.stringify(fabNoAI))})
tmp = p.with_suffix('.complete')
tmp.write_text(json.dumps(data), encoding='utf-8')
tmp.replace(p)
result
`, 90 * 60_000).finally(() => { clearInterval(showProgress); return converting; });
    const phases = Object.entries(exported.seconds).map(([phase, seconds]) => `${phase} ${seconds}s`);
    progress(`exported ${exported.assets} assets and ${exported.withPreviews} previews in ${since(exportStarted)} (${phases.join(', ')})`);
    if (exported.profile) progress(`export profile ${JSON.stringify({ title, ...exported.profile })}`);
  });
  await publish(pending, manifest);
}

async function main(args) {
  if (!engine || !isAbsolute(engine) || !existsSync(engine) || !Number.isInteger(port) || port < 1024 || port > 65526 || (port <= 8000 && port + 9 >= 8000)) {
    throw new Error('Set ASSET_BROWSER_UNREAL_EXE to Windows UnrealEditor.exe (its /mnt path under WSL); use a dedicated scratch MCP port (default 8016)');
  }
  if (args[0] !== 'inventory') {
    // A crash can come from Unreal still building data it then has cached, and a big pack can outlast the export's
    // 90 minutes, so a fresh editor gets one more try. The download is kept and the export goes on where it stopped.
    try { return await stage(JSON.parse(args[0])); }
    catch (error) {
      const crashed = error.message.startsWith('Unreal crashed');
      if (!crashed && !error.message.endsWith('did not answer within 90 minutes')) throw error;
      progress(`${crashed ? 'Unreal crashed' : 'the export took over 90 minutes'}, so it goes on in a new editor`);
      status(`retrying export, ${crashed ? 'Unreal crashed' : 'previous editor timed out'}`);
      return stage(JSON.parse(args[0]));
    }
  }
  const [, scratch, cache, ...ids] = args;
  if (!scratch || !cache) throw new Error('Usage: fab-windows.mjs inventory <scratch-directory> <private-cache-directory> [listing-id ...]');
  mkdirSync(scratch, { recursive: true });
  mkdirSync(cache, { recursive: true });
  const directory = mkdtempSync(join(resolve(scratch), 'inventory-'));
  const inventory = await withProject(project(directory), resolve(cache), async python => {
    const version = await python(`${unpack}\n{'version': unreal.SystemLibrary.get_engine_version()}`);
    const rows = optionsFor(await owned(python), version.version);
    if (!ids.length) return rows;
    const selected = [];
    for (const id of ids) {
      const pack = rows.find(row => row.listingId === id);
      if (!pack) throw new Error(`Not in the owned Fab library: ${id}`);
      if (!pack.engineVersion) { selected.push(pack); continue; }
      // Staging reads these details and stops on failure, so keep an unreadable listing out of the queue with its reason.
      try { await noAi(python, id); selected.push(pack); }
      catch (error) {
        if (!/Not found/i.test(error.message)) throw error;
        selected.push({ listingId: id, title: pack.title, fabUrl: pack.fabUrl, reason: `Fab listing details unavailable: ${error.message.slice(0, 300)}` });
      }
    }
    return selected;
  });
  rmSync(directory, { recursive: true, force: true });
  console.log(JSON.stringify(inventory, null, 2));
}

try { await main(process.argv.slice(2)); }
catch (error) { console.error(`fab-windows: ${error.message}`); process.exitCode = 1; }
