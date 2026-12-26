import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { store } from './catalog.js';
import { previewWebp } from './media.js';

/** Converts referenced .png previews in catalog.sqlite.previews to WebP q82, updating assets.previews,
 * assets.previewKey, and asset_steps.input atomically so vision labels are not invalidated. */
export async function migratePngPreviews(db, previewDir, { dryRun = false, batchSize = 200, minBytes = 512, onProgress, signal } = {}) {
  const rows = db.prepare("SELECT id, previews, previewKey FROM assets WHERE previews LIKE '%.png%'").all();
  const result = {
    dryRun,
    assetsChecked: rows.length,
    assetsUpdated: 0,
    filesConverted: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    savedBytes: 0,
    deletedOldFiles: 0,
  };
  if (!rows.length || !existsSync(previewDir)) return result;

  // Map unique .png filenames to their converted .webp replacements.
  const uniquePngs = new Set();
  for (const row of rows) {
    for (const name of JSON.parse(row.previews)) {
      if (typeof name === 'string' && name.endsWith('.png')) uniquePngs.add(name);
    }
  }

  const replacements = new Map();
  let processed = 0;
  for (const name of uniquePngs) {
    signal?.throwIfAborted();
    const file = join(previewDir, name);
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const bytes = readFileSync(file);
    const webp = await previewWebp(bytes, { minBytes });
    processed++;
    if (processed % 100 === 0) onProgress?.({ phase: 'converting', processed, total: uniquePngs.size });
    if (!webp) continue;
    result.filesConverted++;
    result.bytesBefore += bytes.length;
    result.bytesAfter += webp.length;
    result.savedBytes += bytes.length - webp.length;
    if (dryRun) {
      replacements.set(name, `${name.slice(0, -4)}.webp`);
    } else {
      replacements.set(name, store(previewDir, webp, '.webp'));
    }
  }

  if (!replacements.size) return result;
  if (dryRun) {
    result.assetsUpdated = rows.filter(row => JSON.parse(row.previews).some(name => replacements.has(name))).length;
    return result;
  }

  const updateAsset = db.prepare('UPDATE assets SET previews = ?, previewKey = ? WHERE id = ?');
  const updateStep = db.prepare("UPDATE asset_steps SET input = ? WHERE asset = ? AND step = 'label' AND input = ?");

  for (let start = 0; start < rows.length; start += batchSize) {
    signal?.throwIfAborted();
    const slice = rows.slice(start, start + batchSize);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of slice) {
        const list = JSON.parse(row.previews);
        let changed = false;
        const next = list.map(name => {
          const mapped = replacements.get(name);
          if (!mapped) return name;
          changed = true;
          return mapped;
        });
        if (!changed) continue;
        const nextKey = next.join(':');
        updateAsset.run(JSON.stringify(next), nextKey, row.id);
        if (row.previewKey) updateStep.run(nextKey, row.id, row.previewKey);
        result.assetsUpdated++;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    onProgress?.({ phase: 'updating-catalog', updated: result.assetsUpdated, total: rows.length });
  }

  // Delete old .png files only after confirming zero assets still reference them.
  const stillReferenced = new Set();
  for (const row of db.prepare("SELECT previews, media FROM assets WHERE previews LIKE '%.png%' OR media LIKE '%.png%'").all()) {
    for (const name of JSON.parse(row.previews)) stillReferenced.add(name);
    for (const entry of JSON.parse(row.media)) if (entry?.file) stillReferenced.add(entry.file);
  }
  for (const oldName of replacements.keys()) {
    if (stillReferenced.has(oldName)) continue;
    const oldFile = join(previewDir, oldName);
    if (existsSync(oldFile)) {
      rmSync(oldFile, { force: true });
      result.deletedOldFiles++;
    }
  }

  return result;
}
