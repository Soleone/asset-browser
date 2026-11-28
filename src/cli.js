#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from './analyzer.js';
import { coverage, defaultDb, ingest, kinds, openCatalog, search } from './catalog.js';

const help = `Usage:
  asset-browser ingest <manifest.json> [--db path]
  asset-browser search <words> [--kind kind] [--pack pack] [--limit 30] [--offset 0] [--db path]
  asset-browser coverage [--kind kind] [--pack pack] [--db path]
  asset-browser analyze [--pack pack] [--model name] [--limit 50] [--db path]
  asset-browser unreal-exporter

Commands return JSON on stdout. Coverage counts only ingested packs.
Kinds: ${kinds.join(', ')}
Analyze uses ASSET_BROWSER_MODEL and a local Ollama server by default.`;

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
    ['ingest', []], ['search', ['kind', 'pack', 'limit', 'offset']],
    ['coverage', ['kind', 'pack']], ['analyze', ['pack', 'model', 'limit']], ['unreal-exporter', []],
  ]);
  if (!commandOptions.has(command)) throw new Error(`Unknown command: ${command}. See --help.`);
  const options = command === 'unreal-exporter' ? [] : ['db', ...commandOptions.get(command)];
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: Object.fromEntries(options.map(name => [name, { type: 'string' }])) });
  if (command === 'ingest' ? positionals.length !== 1 : command === 'search' ? !positionals.length : positionals.length > 0) {
    throw new Error(`Invalid arguments for ${command}. See --help.`);
  }
  if (command === 'unreal-exporter') {
    console.log(JSON.stringify({ script: fileURLToPath(new URL('../unreal/export_catalog.py', import.meta.url)) }));
    return;
  }
  if (values.kind && !kinds.includes(values.kind)) throw new Error(`Unknown kind: ${values.kind}`);
  const limit = integer(values.limit, command === 'analyze' ? 50 : 30, 'limit', 1, 1000);
  const offset = integer(values.offset, 0, 'offset', 0, Number.MAX_SAFE_INTEGER);
  const model = values.model || process.env.ASSET_BROWSER_MODEL;
  if (command === 'analyze' && !model) throw new Error('Set --model or ASSET_BROWSER_MODEL to an installed Ollama vision model');
  const file = resolve(values.db ?? defaultDb());
  const previews = `${file}.previews`;
  const db = openCatalog(file);
  try {
    let result;
    if (command === 'ingest') result = ingest(db, resolve(positionals[0]), previews);
    if (command === 'coverage') result = { packs: coverage(db, values) };
    if (command === 'search') result = { ...search(db, positionals.join(' '), { ...values, limit, offset }, previews), coverage: coverage(db, values) };
    if (command === 'analyze') {
      const endpoint = new URL('/api/chat', process.env.ASSET_BROWSER_OLLAMA_URL || 'http://127.0.0.1:11434');
      result = await analyze(db, previews, { ...values, model, endpoint, limit });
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
