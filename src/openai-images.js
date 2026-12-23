import { codexPainter } from './labelers.js';

export const defaultStyle = 'Dark fantasy dungeon, weathered';

// The full prompt every painter gets, so any of them draws what the mesh step expects: one whole object on a plain
// background, lit flat. pose says the mannequin picture comes along, for characters.
export const brief = {
  prop: (subject, style = defaultStyle) => `${subject}. A single object, the whole object in frame and centered, isolated on a plain light grey background, three-quarter view from slightly above, soft even neutral studio lighting, no cast shadows, no text. Game prop, style: ${style}. Realistic PBR materials.`,
  character: (subject, style = defaultStyle) => `Turn the grey mannequin into ${subject}. Keep exactly the same pose with arms down and out, the same body proportions, size and position in the frame, the same front view and the plain grey background. Full body, hands open, soft even neutral lighting, no cast shadows. Game character, style: ${style}. Realistic PBR materials.`,
};

// A skin keeps the mesh, so its picture may only differ in color and material.
export const skinBrief = (kind, look) => {
  const thing = kind === 'character' ? 'character' : 'object';
  return `Repaint this ${thing} as: ${look}. Change only the colors and materials. Keep the exact same ${thing}, outline, position, size, camera angle and every shape detail. Plain light grey background, flat even lighting.`;
};

// Another version of a picture that is right except for one thing.
export const changeBrief = change => `Change this picture: ${change}. Keep everything else exactly as it is: the same subject, shapes, colors, materials, pose, position, size in the frame, camera angle and light. The whole subject stays in frame on its plain light grey background. No text.`;

// Draws reference images with the ChatGPT plan's image model and returns their PNG bytes. pose is the mannequin picture
// characters are drawn over. over is a picture to change as the prompt says.
export async function drawWithOpenAI({ kind, prompt, style, takes, pose, over, signal }) {
  const paint = codexPainter(signal);
  const ask = `Use your built-in image_gen tool once to draw one square image of this brief, then stop: ${over ? changeBrief(prompt) : `${pose ? 'Image 1 is a grey mannequin. ' : ''}${brief[kind](prompt, style)}`}`;
  const shown = [over ?? pose].filter(Boolean);
  // One request per picture, so a slow or refused one doesn't take the others with it.
  const drawn = await Promise.allSettled(Array.from({ length: takes }, () => paint(ask, shown)));
  const pictures = drawn.flatMap(({ value }) => value?.slice(0, 1) ?? []);
  if (!pictures.length) throw drawn[0].reason;
  return pictures;
}
