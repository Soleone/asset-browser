import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const label = {
  type: 'object', additionalProperties: false, required: ['image', 'caption', 'tags'],
  properties: { image: { type: 'integer' }, caption: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } },
};
const schema = {
  type: 'object', additionalProperties: false, required: ['labels'],
  properties: { labels: { type: 'array', items: label } },
};
const prompt = 'Each attached image is a different Unreal Engine static mesh. Use only the images, in order. Ignore editor backgrounds and labels. Return one entry per image with its 1-based number, a one-sentence visible description and 3 to 10 short search tags with justified object names and synonyms. Do not invent functions or parts. For unusable images return an empty caption and tags.';

export class CodexLimit extends Error {
  constructor(resetAt) {
    super(resetAt ? 'Codex usage limit; waiting for reset' : 'Codex usage limit without a reliable reset time');
    this.resetAt = resetAt;
  }
}

function usageLimit(error) {
  const output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`.replaceAll('\\"', '"');
  if (!/usage limit|usage_limit_reached|rate_limit_exceeded|usage_not_included/i.test(output)) return null;
  const now = Date.now();
  const epoch = /"resets_at"\s*:\s*"?(\d{10,13})\b/.exec(output)?.[1];
  const seconds = /"resets_in_seconds"\s*:\s*(\d+)\b/.exec(output)?.[1];
  const relative = /try again in\s*~?\s*(\d+)\s*(days?|d\b|hours?|hrs?|h\b|minutes?|mins?|m\b|seconds?|secs?|s\b)(?:\s*(\d+)\s*(minutes?|mins?|m\b))?/i.exec(output);
  const units = { d: 86400, h: 3600, m: 60, s: 1 };
  const retryIn = relative ? Number(relative[1]) * units[relative[2][0].toLowerCase()] + Number(relative[3] ?? 0) * 60 : 0;
  const resetAt = epoch ? Number(epoch) * (epoch.length === 10 ? 1000 : 1) : now + Number(seconds ?? retryIn) * 1000;
  return new CodexLimit(resetAt > now && resetAt - now <= 8 * 86400_000 ? resetAt : null);
}

export function codexLabeler({ model, effort, signal }) {
  const executable = process.env.ASSET_BROWSER_CODEX || 'codex';
  let signedIn = false;
  return async images => {
    if (!signedIn) {
      const auth = await exec(executable, ['login', 'status'], { timeout: 15_000, signal });
      if (!/logged in using ChatGPT/i.test(`${auth.stdout}\n${auth.stderr}`)) throw new Error('Codex must be signed in with ChatGPT, not an API key');
      signedIn = true;
    }
    const cwd = await mkdtemp(join(tmpdir(), 'asset-browser-codex-'));
    try {
      await writeFile(join(cwd, 'schema.json'), JSON.stringify(schema));
      // Each flag accepts comma-separated filenames, so keep user paths out of its argument.
      const filenames = await Promise.all(images.map(async (image, i) => {
        const filename = `image-${i + 1}${/\.(png|jpe?g|webp)$/i.exec(image)?.[0] ?? '.png'}`;
        await writeFile(join(cwd, filename), await readFile(image));
        return filename;
      }));
      try {
        const attempt = exec(executable, ['exec', '--ignore-user-config', '--disable', 'shell_tool', '--disable', 'hooks',
          '-c', 'web_search="disabled"', '-c', 'approval_policy="never"', '-s', 'read-only',
          '--skip-git-repo-check', '--ephemeral', '--json', '-m', model, '-c', `model_reasoning_effort=${JSON.stringify(effort)}`,
          '--output-schema', 'schema.json', '-o', 'labels.json', '-i', filenames.join(','), '--', prompt],
        { cwd, timeout: 180_000, maxBuffer: 1024 * 1024, signal });
        attempt.child.stdin.end();
        await attempt;
      } catch (error) {
        throw usageLimit(error) ?? new Error(`Codex batch failed (${error.code ?? error.signal ?? error.message})`);
      }
      const { labels } = JSON.parse(await readFile(join(cwd, 'labels.json'), 'utf8'));
      if (!Array.isArray(labels) || labels.length !== images.length) throw new Error('Codex did not return one label per thumbnail');
      return images.map((_, i) => {
        const { caption, tags } = labels.find(item => item?.image === i + 1) ?? {};
        if (typeof caption !== 'string' || !Array.isArray(tags) || !tags.every(tag => typeof tag === 'string')) {
          throw new Error(`Invalid Codex label for thumbnail ${i + 1}`);
        }
        return { caption: caption.trim(), tags: caption.trim() ? [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))] : [] };
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
}
