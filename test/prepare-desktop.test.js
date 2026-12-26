import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pruneBackendNodeModules } from '../scripts/prepare-desktop.mjs';

function touch(root, rel, content = '') {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

test('pruneBackendNodeModules drops build/CLI packages and non-runtime files while keeping runtime assets', () => {
  const root = mkdtempSync(join(tmpdir(), 'supplydrop-prepare-'));
  try {
    touch(root, 'package.json', JSON.stringify({
      dependencies: { 'node-llama-cpp': '1.0.0', 'playwright-core': '1.0.0', sharp: '1.0.0' },
    }));
    touch(root, 'node_modules/node-llama-cpp/package.json', JSON.stringify({
      dependencies: { 'cmake-js': '1.0.0', ipull: '1.0.0', yargs: '1.0.0' },
      optionalDependencies: { '@node-llama-cpp/win-x64': '1.0.0', '@node-llama-cpp/win-x64-cuda': '1.0.0' },
    }));
    touch(root, 'node_modules/node-llama-cpp/dist/index.js', 'export const ok = true;');
    touch(root, 'node_modules/node-llama-cpp/dist/index.d.ts', 'export const ok: boolean;');
    touch(root, 'node_modules/node-llama-cpp/dist/index.js.map', '{}');
    touch(root, 'node_modules/node-llama-cpp/dist/cli/utils/ConsoleInteraction.js', 'export {};');
    touch(root, 'node_modules/node-llama-cpp/dist/cli/commands/PullCommand.js', 'export {};');
    touch(root, 'node_modules/node-llama-cpp/llama/gitRelease.bundle', 'huge');
    touch(root, 'node_modules/node-llama-cpp/llama/grammars/json.gbnf', 'root ::= ""');
    touch(root, 'node_modules/@node-llama-cpp/win-x64/package.json', '{}');
    touch(root, 'node_modules/@node-llama-cpp/win-x64/llama.node', 'bin');
    touch(root, 'node_modules/@node-llama-cpp/win-x64-cuda/llama.node', 'cuda');
    touch(root, 'node_modules/ipull/package.json', '{}');
    touch(root, 'node_modules/ipull/dist/index.js', 'export {};');
    touch(root, 'node_modules/ipull/README.md', '# ipull');
    touch(root, 'node_modules/ipull/LICENSE.txt', 'MIT');
    touch(root, 'node_modules/cmake-js/package.json', JSON.stringify({ dependencies: { tar: '1.0.0' } }));
    touch(root, 'node_modules/tar/package.json', '{}');
    touch(root, 'node_modules/tar/index.js', '');
    touch(root, 'node_modules/yargs/package.json', '{}');
    touch(root, 'node_modules/playwright-core/package.json', '{}');
    touch(root, 'node_modules/playwright-core/lib/coreBundle.js', '');
    touch(root, 'node_modules/playwright-core/lib/vite/traceViewer/index.html', '');
    touch(root, 'node_modules/playwright-core/lib/tools/cli.js', '');
    touch(root, 'node_modules/playwright-core/types/types.d.ts', '');
    touch(root, 'node_modules/playwright-core/bin/reinstall.sh', '');
    touch(root, 'node_modules/sharp/package.json', '{}');
    touch(root, 'node_modules/sharp/dist/index.mjs', '');
    touch(root, 'node_modules/sharp/src/sharp.cc', '');
    touch(root, 'node_modules/.bin/cmake-js', '');

    pruneBackendNodeModules(root);

    // Kept runtime files and licenses
    assert.ok(existsSync(join(root, 'node_modules/node-llama-cpp/dist/index.js')));
    assert.ok(existsSync(join(root, 'node_modules/node-llama-cpp/dist/cli/utils/ConsoleInteraction.js')));
    assert.ok(existsSync(join(root, 'node_modules/node-llama-cpp/llama/grammars/json.gbnf')));
    assert.ok(existsSync(join(root, 'node_modules/@node-llama-cpp/win-x64/llama.node')));
    assert.ok(existsSync(join(root, 'node_modules/ipull/dist/index.js')));
    assert.ok(existsSync(join(root, 'node_modules/ipull/LICENSE.txt')));
    assert.ok(existsSync(join(root, 'node_modules/playwright-core/lib/coreBundle.js')));
    assert.ok(existsSync(join(root, 'node_modules/sharp/dist/index.mjs')));

    // Pruned packages, subtrees, and non-runtime files
    assert.ok(!existsSync(join(root, 'node_modules/@node-llama-cpp/win-x64-cuda')));
    assert.ok(!existsSync(join(root, 'node_modules/cmake-js')));
    assert.ok(!existsSync(join(root, 'node_modules/tar')));
    assert.ok(!existsSync(join(root, 'node_modules/yargs')));
    assert.ok(!existsSync(join(root, 'node_modules/.bin')));
    assert.ok(!existsSync(join(root, 'node_modules/node-llama-cpp/dist/index.d.ts')));
    assert.ok(!existsSync(join(root, 'node_modules/node-llama-cpp/dist/index.js.map')));
    assert.ok(!existsSync(join(root, 'node_modules/node-llama-cpp/dist/cli/commands')));
    assert.ok(!existsSync(join(root, 'node_modules/node-llama-cpp/llama/gitRelease.bundle')));
    assert.ok(!existsSync(join(root, 'node_modules/ipull/README.md')));
    assert.ok(!existsSync(join(root, 'node_modules/playwright-core/lib/vite')));
    assert.ok(!existsSync(join(root, 'node_modules/playwright-core/lib/tools')));
    assert.ok(!existsSync(join(root, 'node_modules/playwright-core/types')));
    assert.ok(!existsSync(join(root, 'node_modules/playwright-core/bin')));
    assert.ok(!existsSync(join(root, 'node_modules/sharp/src')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
