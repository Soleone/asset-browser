import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { renderTargets, saveRenders, scene, store } from './catalog.js';
import { serve } from './server.js';

// Draws previews from the exported models and textures with the web app's own viewer code in a headless browser
// (the page's ?render mode), so assets get pictures with their real materials and animations a sheet of poses,
// without Unreal. Windows has Edge; elsewhere executablePath names a Chromium.
export async function openRenderer(site, executablePath) {
  const browser = await chromium.launch({ executablePath, channel: executablePath ? undefined : 'msedge',
    // Without a usable GPU, as in WSL, Chromium draws WebGL in software.
    args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
  const png = dataUrl => dataUrl && Buffer.from(dataUrl.split(',')[1], 'base64');
  return {
    async render({ pack, path }) {
      let onError;
      const crashed = new Promise((_, fail) => page.once('pageerror', onError = fail));
      // An error while the page loads arrives before the race below listens.
      crashed.catch(() => {});
      try {
        await page.goto(`${site}/?${new URLSearchParams({ render: '', pack, path })}`);
        const handle = await Promise.race([page.waitForFunction(() => window.rendered, null, { timeout: 60_000 }), crashed]);
        const { still, poses, ...rest } = await handle.jsonValue();
        return { ...rest, still: png(still), poses: png(poses) };
      } finally {
        page.off('pageerror', onError);
      }
    },
    close: () => browser.close(),
  };
}

// Renders every model, animation and textured material without a render yet, and adds the pictures to its media:
// "render", one picture, and for an animation "poses", a sheet of six poses with how far it travels in meters.
export async function renderAssets(db, previewDir, { pack, limit, executablePath, log }) {
  const server = await serve(db, previewDir, 0, null, null);
  const done = { rendered: 0, skipped: 0, failed: [] };
  try {
    const renderer = await openRenderer(`http://127.0.0.1:${server.address().port}`, executablePath);
    try {
      for (const asset of renderTargets(db, { pack, limit })) {
        // A material whose textures weren't exported would draw as a plain sphere; its Unreal thumbnail is better.
        if (asset.kind === 'material' && !Object.values(scene(db, asset.pack, asset.path, previewDir).materials).some(maps => Object.keys(maps).length)) {
          done.skipped++;
          continue;
        }
        try {
          const shot = await renderer.render(asset);
          if (shot.skipped) throw new Error(shot.skipped);
          const entry = async (role, png) => {
            const bytes = await sharp(png).webp({ quality: 90 }).toBuffer();
            return { role, file: store(previewDir, bytes, '.webp'), bytes: bytes.length };
          };
          const entries = [await entry('render', shot.still), ...shot.poses ? [{ ...await entry('poses', shot.poses), travel: shot.travel }] : []];
          if (saveRenders(db, asset, entries)) done.rendered++;
          if (done.rendered % 50 === 0) log?.(`rendered ${done.rendered}`);
        } catch (error) {
          done.failed.push({ pack: asset.pack, path: asset.path, error: error.message });
        }
      }
    } finally {
      await renderer.close();
    }
  } finally {
    server.close();
  }
  return done;
}
