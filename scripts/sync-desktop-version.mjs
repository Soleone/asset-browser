import { readFileSync, writeFileSync } from 'node:fs';

const [first, second] = process.argv.slice(2);
const checkOnly = first === '--check';
const version = checkOnly ? second : first;
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
if (!stableVersion.test(version)) throw new Error('Desktop releases require a stable X.Y.Z version');

// Only the root crate changes; keep locked dependency versions intact without requiring Rust.
const files = [
  ['tauri.conf.json', /^(\s*"version": ")[^"]+("[,]?)$/m],
  ['Cargo.toml', /^(\[package\]\r?\nname = "asset-browser"\r?\nversion = ")[^"]+("$)/m],
  ['Cargo.lock', /^(\[\[package\]\]\r?\nname = "asset-browser"\r?\nversion = ")[^"]+("$)/m],
];
const updates = files.map(([name, pattern]) => {
  const file = new URL(`../src-tauri/${name}`, import.meta.url);
  const contents = readFileSync(file, 'utf8');
  if (!pattern.test(contents)) throw new Error(`Could not find the app version in src-tauri/${name}`);
  return [file, contents.replace(pattern, (_, prefix, suffix) => `${prefix}${version}${suffix}`)];
});
if (!checkOnly) {
  for (const [file, contents] of updates) writeFileSync(file, contents);
}
