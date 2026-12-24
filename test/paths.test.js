import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { preferPath } from '../src/paths.js';

test('preferPath chooses new path unless only legacy exists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'supplydrop-paths-'));
  try {
    const next = join(dir, 'supplydrop', 'config.json');
    const legacy = join(dir, 'asset-browser', 'config.json');

    // Neither exists -> new path
    assert.equal(preferPath(next, legacy), next);

    // Only legacy exists -> legacy path
    mkdirSync(join(dir, 'asset-browser'), { recursive: true });
    writeFileSync(legacy, '{}');
    assert.equal(preferPath(next, legacy), legacy);

    // Both exist -> new path
    mkdirSync(join(dir, 'supplydrop'), { recursive: true });
    writeFileSync(next, '{}');
    assert.equal(preferPath(next, legacy), next);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
