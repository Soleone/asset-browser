import { execFileSync, execSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Build the installer on Windows x64.');
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const backend = 'src-tauri/backend';
rmSync(backend, { recursive: true, force: true });
mkdirSync(backend, { recursive: true });
for (const file of ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'LICENSE', 'THIRD-PARTY-NOTICES.md']) copyFileSync(file, `${backend}/${file}`);
execSync(`pnpm --dir ${backend} --config.node-linker=hoisted install --prod --frozen-lockfile --ignore-scripts`, { stdio: 'inherit' });
// Ship the prebuilt CPU engine. The optional GPU variants multiply the installer size.
for (const variant of ['win-arm64', 'win-x64-cuda', 'win-x64-cuda-ext', 'win-x64-vulkan']) {
  rmSync(`${backend}/node_modules/@node-llama-cpp/${variant}`, { recursive: true, force: true });
}
// Only its math is used.
for (const part of ['examples', 'src']) rmSync(`${backend}/node_modules/three/${part}`, { recursive: true, force: true });
for (const directory of ['audio', 'mesh', 'motion', 'src', 'unreal', 'web/dist']) cpSync(directory, `${backend}/${directory}`, { recursive: true });
for (const file of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) rmSync(`${backend}/${file}`, { recursive: true });
copyFileSync(process.execPath, `${backend}/node.exe`);
const license = join(dirname(process.execPath), 'LICENSE');
if (existsSync(license)) copyFileSync(license, `${backend}/NODE-LICENSE.txt`);
else {
  const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Could not retrieve Node license: HTTP ${response.status}`);
  writeFileSync(`${backend}/NODE-LICENSE.txt`, await response.text());
}
// Test the exact runtime and native modules that go into the installer, without loading a model.
const node = resolve(backend, 'node.exe');
execFileSync(node, ['--no-warnings', '--input-type=module', '-e', `
  import sharp from 'sharp';
  import { getLlama } from 'node-llama-cpp';
  await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).png().toBuffer();
  await getLlama({ gpu: false, build: 'never' });
`], { cwd: backend, stdio: 'inherit' });
execFileSync(node, ['--no-warnings', 'src/cli.js', '--help'], { cwd: backend });
