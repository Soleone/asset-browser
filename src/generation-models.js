import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

// What can draw a reference image and build a mesh. folder is where mesh/make.py looks for it under meshModels; takes is
// how many pictures one run draws unless asked otherwise.
export const imageModels = {
  openai: { label: 'OpenAI', takes: 2, most: 4, note: 'Follows the description best. Sent to OpenAI, on your ChatGPT plan.' },
  flux3: { label: 'FLUX 3 Klein', folder: 'flux3', takes: 2, most: 4, note: 'Clean and detailed. On this machine, with about 20 GB of free video memory.' },
  hidream: { label: 'HiDream-O1', folder: 'hidream', takes: 1, most: 2, note: 'Dramatic, but follows instructions loosely, and takes minutes. On this machine, with about 20 GB of free video memory.' },
  flux2: { label: 'FLUX.2 klein', folder: 'image', takes: 4, most: 8, note: 'Simple results in seconds. On this machine.' },
};
export const meshModels = {
  trellis2: { label: 'TRELLIS.2', folder: 'trellis2', note: 'The best all-rounder, and the one kept loaded.' },
  pixal3d: { label: 'Pixal3D', folder: 'pixal3d', note: 'Follows the picture more closely. Better on flat and intricate shapes, worse on open frames.' },
};

// The installed models. Only WSL can read the models folder, so Windows asks it.
export function installedModels(root) {
  const names = !root ? [] : process.platform === 'win32'
    ? execFileSync('wsl.exe', ['-e', 'ls', root], { encoding: 'utf8', windowsHide: true }).split('\n') : readdirSync(root);
  const installed = models => Object.entries(models).filter(([, { folder }]) => !folder || names.includes(folder))
    .map(([id, { folder: _, ...model }]) => ({ id, ...model }));
  return { image: installed(imageModels), mesh: installed(meshModels) };
}
