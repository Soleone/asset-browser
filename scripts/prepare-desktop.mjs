import { execFileSync, execSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Packages only needed for building llama.cpp from source or running the node-llama-cpp CLI.
const SKIP_PACKAGES = new Set(['cmake-js', 'yargs', 'node-addon-api', 'validate-npm-package-name']);

const UNUSED_SUBTREES = [
  '.bin',
  '.modules.yaml',
  '.pnpm-workspace-state-v1.json',
  'node-llama-cpp/bins',
  'node-llama-cpp/dist/cli/commands',
  'node-llama-cpp/llama/gitRelease.bundle',
  'node-llama-cpp/llama/addon',
  'node-llama-cpp/llama/cmake',
  'node-llama-cpp/llama/patches',
  'node-llama-cpp/llama/profiles',
  'node-llama-cpp/llama/toolchains',
  'node-llama-cpp/llama/xpack',
  'node-llama-cpp/llama/CMakeLists.txt',
  'node-llama-cpp/llama/.clang-format',
  'playwright-core/types',
  'playwright-core/bin',
  'playwright-core/lib/vite',
  'playwright-core/lib/tools',
  'sharp/src',
  'sharp/install',
  'sharp/lib',
];

const NON_RUNTIME_DIRS = new Set(['.bin', 'docs', 'test', 'tests']);
const NON_RUNTIME_EXT = /\.(?:d\.[cm]?ts|[cm]?ts|map|md|markdown|hpp?|c(?:c|pp)?|cmake|npmignore|eslintrc(?:\.[^.]+)?|prettierrc(?:\.[^.]+)?|editorconfig|ya?ml)$/;
const NON_RUNTIME_NAMES = new Set(['binding.gyp', 'changelog', 'history', 'authors', 'contributors']);

function isNonRuntimeFile(name) {
  const lower = name.toLowerCase();
  if (NON_RUNTIME_NAMES.has(lower) || NON_RUNTIME_EXT.test(lower)) return true;
  return lower.endsWith('.txt') && !lower.includes('license') && !lower.includes('notice');
}

function reachablePackages(backend, nodeModules) {
  const root = JSON.parse(readFileSync(join(backend, 'package.json'), 'utf8'));
  const keep = new Set();
  const queue = Object.keys(root.dependencies ?? {});
  while (queue.length) {
    const name = queue.shift();
    if (keep.has(name) || SKIP_PACKAGES.has(name)) continue;
    const dir = join(nodeModules, name);
    if (!existsSync(dir)) continue;
    keep.add(name);
    const manifestPath = join(dir, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    for (const field of ['dependencies', 'optionalDependencies']) {
      for (const dep of Object.keys(manifest[field] ?? {})) {
        if (!SKIP_PACKAGES.has(dep) && !keep.has(dep)) queue.push(dep);
      }
    }
  }
  return keep;
}

function pruneDirectory(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (NON_RUNTIME_DIRS.has(entry.name)) {
        rmSync(full, { recursive: true, force: true });
        continue;
      }
      pruneDirectory(full);
      if (readdirSync(full).length === 0) rmdirSync(full);
    } else if (isNonRuntimeFile(entry.name)) {
      rmSync(full, { force: true });
    }
  }
}

// NSIS extracts and uninstalls files one by one; trimming build-only packages, TypeScript/map files
// and source bundles cuts thousands of files and ~55 MB from the installer payload.
export function pruneBackendNodeModules(backend) {
  const nodeModules = join(backend, 'node_modules');
  // Ship the prebuilt CPU engine. The optional GPU variants multiply the installer size.
  for (const variant of ['win-arm64', 'win-x64-cuda', 'win-x64-cuda-ext', 'win-x64-vulkan']) {
    rmSync(join(nodeModules, '@node-llama-cpp', variant), { recursive: true, force: true });
  }
  const keep = reachablePackages(backend, nodeModules);
  for (const entry of readdirSync(nodeModules)) {
    if (entry.startsWith('.')) continue;
    if (entry.startsWith('@')) {
      const scopeDir = join(nodeModules, entry);
      for (const sub of readdirSync(scopeDir)) {
        if (!keep.has(`${entry}/${sub}`)) rmSync(join(scopeDir, sub), { recursive: true, force: true });
      }
      if (readdirSync(scopeDir).length === 0) rmdirSync(scopeDir);
    } else if (!keep.has(entry)) {
      rmSync(join(nodeModules, entry), { recursive: true, force: true });
    }
  }
  for (const rel of UNUSED_SUBTREES) rmSync(join(nodeModules, rel), { recursive: true, force: true });
  pruneDirectory(nodeModules);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Build the installer on Windows x64.');
  process.chdir(fileURLToPath(new URL('..', import.meta.url)));
  const backend = 'src-tauri/backend';
  rmSync(backend, { recursive: true, force: true });
  mkdirSync(backend, { recursive: true });
  for (const file of ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'LICENSE', 'THIRD-PARTY-NOTICES.md']) copyFileSync(file, `${backend}/${file}`);
  execSync(`pnpm --dir ${backend} --config.node-linker=hoisted install --prod --frozen-lockfile --ignore-scripts`, { stdio: 'inherit' });
  pruneBackendNodeModules(backend);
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
    import { NodeIO } from '@gltf-transform/core';
    import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
    import { meshopt } from '@gltf-transform/functions';
    import { MeshoptEncoder } from 'meshoptimizer';
    import { chromium } from 'playwright-core';
    import { agentHost } from '@soleone/agent-host';
    import { getLlama, resolveModelFile } from 'node-llama-cpp';
    await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).png().toBuffer();
    await MeshoptEncoder.ready;
    if (!NodeIO || !ALL_EXTENSIONS.length || !meshopt || !chromium?.launch || !agentHost || !resolveModelFile) {
      throw new Error('Missing expected runtime export');
    }
    await getLlama({ gpu: false, build: 'never' });
  `], { cwd: backend, stdio: 'inherit' });
  execFileSync(node, ['--no-warnings', 'src/cli.js', '--help'], { cwd: backend });
}
