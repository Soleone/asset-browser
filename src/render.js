import { join } from 'node:path';
import sharp from 'sharp';
import { renderTargets, saveRenders, scene, store } from './catalog.js';
import { record, steps } from './steps.js';
import { serve } from './server.js';

// Draws previews from the exported models and textures with the web app's own viewer code in a headless browser
// (the page's ?render mode), so assets get pictures with their real materials and animations a sheet of poses,
// without Unreal. Windows has Edge; elsewhere executablePath names a Chromium.
export async function openRenderer(site, executablePath) {
  // Loading Playwright takes longer than an import with nothing to draw.
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath, channel: executablePath ? undefined : 'msedge',
    // Without a usable GPU, as in WSL, Chromium draws WebGL in software.
    args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
  const decode = dataUrl => dataUrl && {
    webp: dataUrl.startsWith('data:image/webp;'),
    bytes: Buffer.from(dataUrl.split(',')[1], 'base64'),
  };
  let mounted = false;
  return {
    async render({ pack, path }) {
      let onError;
      const crashed = new Promise((_, fail) => page.once('pageerror', onError = fail));
      // An error while the page loads arrives before the race below listens.
      crashed.catch(() => {});
      try {
        // Reuse the mounted WebGL context and studio environment across assets instead of reloading the page each time.
        const reused = mounted && await page.evaluate(target => {
          if (typeof window.renderNext !== 'function') return false;
          window.renderNext(target);
          return true;
        }, { pack, path }).catch(() => false);
        if (!reused) {
          await page.goto(`${site}/?${new URLSearchParams({ render: '', pack, path })}`);
          mounted = true;
        }
        const handle = await Promise.race([page.waitForFunction(() => window.rendered, null, { timeout: 60_000 }), crashed]);
        const { still, poses, ...rest } = await handle.jsonValue();
        return { ...rest, still: decode(still), poses: decode(poses) };
      } catch (error) {
        mounted = false;
        throw error;
      } finally {
        page.off('pageerror', onError);
      }
    },
    close: () => browser.close(),
  };
}

// How colored an image's opaque pixels are, from 0 (grey) to 1, on a 32 px copy.
async function colorfulness(input) {
  const data = await sharp(input).resize(32, 32, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  let sum = 0;
  let pixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    sum += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
    pixels++;
  }
  return pixels ? sum / pixels / 255 : 0;
}

// Unreal draws thumbnails while shaders still compile, with a grey stand-in material. Color alone can't tell that
// from a stone wall, but a render from the exported textures can: a clearly colored render with a thumbnail a third
// as colored or less means the thumbnail lost its material. Measured: a grey spider thumbnail 0.05 against its render
// 0.20, a correct one 0.08 against 0.22, a dark barrel 0.02 against 0.02. Not for animations: Unreal shows those small on
// a grey floor that sets their color (0.047 for every creature), so their render always wins.
const missesMaterial = (thumbnail, render) => render >= 0.08 && thumbnail <= render / 3;

// Renders every model, animation and textured material without a render yet, and adds the pictures to its media:
// "render", one picture, and for an animation "poses", a sheet of six poses with how far it travels in meters.
// The render is shown in place of Unreal's thumbnail for animations and when that has none or lost its material.
export async function renderAssets(db, previewDir, { pack, limit, executablePath, log, signal, onRendered }) {
  const done = { rendered: 0, shown: 0, skipped: 0, failed: [] };
  const { version } = steps.render;
  // The page and the browser open at the first asset that needs them, so a run with nothing to draw starts neither.
  let server;
  let renderer;
  try {
    for (const asset of renderTargets(db, { pack, limit })) {
      signal?.throwIfAborted();
      // A material whose textures weren't exported would draw as a plain sphere; its Unreal thumbnail is better.
      if (asset.kind === 'material' && !Object.values(scene(db, asset.pack, asset.path, previewDir).materials).some(maps => Object.keys(maps).length)) {
        done.skipped++;
        record(db, 'render', asset, version);
        continue;
      }
      server ??= await serve(db, previewDir, 0, null, null);
      renderer ??= await openRenderer(`http://127.0.0.1:${server.address().port}`, executablePath);
      try {
        const shot = await renderer.render(asset);
        if (shot.skipped) throw new Error(shot.skipped);
        const entry = async (role, shotImage) => {
          const bytes = shotImage.webp ? shotImage.bytes : await sharp(shotImage.bytes).webp({ quality: 90 }).toBuffer();
          return { role, file: store(previewDir, bytes, '.webp'), bytes: bytes.length };
        };
        const entries = [await entry('render', shot.still), ...shot.poses ? [{ ...await entry('poses', shot.poses), travel: shot.travel }] : []];
        const thumbnail = JSON.parse(asset.previews)[0];
        const shown = asset.kind === 'animation' || !thumbnail || missesMaterial(await colorfulness(join(previewDir, thumbnail)), await colorfulness(shot.still.bytes));
        if (saveRenders(db, asset, entries, shown)) {
          done.rendered++;
          onRendered?.();
        }
        record(db, 'render', asset, version);
        if (shown) done.shown++;
        if (done.rendered % 50 === 0) log?.(`rendered ${done.rendered}`);
      } catch (error) {
        signal?.throwIfAborted();
        done.failed.push({ pack: asset.pack, path: asset.path, error: error.message });
        record(db, 'render', asset, version, error.message);
      }
    }
  } finally {
    await renderer?.close();
    server?.close();
  }
  return done;
}
