import { codexPainter } from './labelers.js';

export const defaultStyle = 'Dark fantasy dungeon, weathered';

const background = 'soft even neutral lighting, no cast shadows';
const pose = 'Keep exactly the same pose with arms down and out, the same body proportions, size and position in the frame, the same front view and the plain grey background. Full body';
export const brief = {
  prop: (subject, style = defaultStyle) => `${subject}. A single object, the whole object in frame and centered, isolated on a plain light grey background, three-quarter view from slightly above, soft even neutral studio lighting, no cast shadows, no text. Game prop, style: ${style}. Realistic PBR materials.`,
  character: (subject, style = defaultStyle) => `Turn the grey mannequin into ${subject}. ${pose}, hands empty, all five fingers of each hand straight, spread apart and separate like the mannequin's, ${background}. Game character, style: ${style}. Realistic PBR materials.`,
  // Only the clothes are kept: a MetaHuman lends its own head and hands.
  garment: (subject, style = defaultStyle) => `Dress the grey mannequin in the outfit of ${subject}. Draw only clothing and armor. The mannequin's head, neck and hands stay bare and plain grey: no face, hair, hood, hat, helmet, mask or gloves. The collar ends below the neck and the sleeves reach the wrists. ${pose}, ${background}. Game character outfit, style: ${style}. Realistic PBR materials.`,
};
// A skin keeps the mesh, so its picture may only differ in color and material.
export const skinBrief = (kind, look) => {
  const thing = kind === 'character' ? 'character' : 'object';
  return `Repaint this ${thing} as: ${look}. Change only the colors and materials. Keep the exact same ${thing}, outline, position, size, camera angle and every shape detail. Plain light grey background, flat even lighting.`;
};
const changeBrief = change => `Change this picture: ${change}. Keep everything else exactly as it is: the same subject, shapes, colors, materials, pose, position, size in the frame, camera angle and light. The whole subject stays in frame on its plain light grey background. No text.`;
// Parts drawn from the same picture of the whole fit each other.
const partBrief = part => `Image 1 shows a whole object. Draw only one part of it, taken off and alone: ${part}. Everything that belongs to the rest is gone, and where the part met the rest it ends cleanly, with the surface behind it visible. Keep the exact same design, colors, materials, wear, proportions, camera angle and scale as in image 1. The part is complete, centered and alone on the plain light grey background, flat even light, no text.`;
// The mesh model makes up whatever a picture doesn't show, so it gets the other side too.
const backBrief = kind => `Draw the exact same ${kind === 'character' ? 'character seen from directly behind, like the back page of a character turnaround sheet: same pose, size and position in the frame, same clothes' : 'object seen from the opposite side, so its back is visible: the camera went half way around it at the same height. Same size in the frame, same shapes'}, colors, materials and wear. Only the camera moved. Plain light grey background, flat even light, no text.`;
// Pictures of a project's finished assets show how the next one should look. first is the number of the first one.
const exampleBrief = (count, first) => `Image${count > 1 ? `s ${first} to ${first + count - 1} show other assets` : ` ${first} shows another asset`} of the same game. Draw this one in exactly the same art style: the same outlines, shading, colors, wear and amount of detail. Do not copy the object, its parts or its outline. `;

export const isGarment = ({ kind, assembly }) => kind === 'character' && assembly === 'metahuman-garment';

// What every painter is told, so any of them draws what the mesh step expects: one whole object on a plain background,
// lit flat. Characters are drawn over the mannequin picture, which comes before the examples. over is a picture to
// change as the prompt says, with part the whole that the prompt is a part of, with back the front of what to draw from behind, and original the asset a skin is for.
export function pictureBrief({ kind, prompt, style, assembly, over, part, back, original, examples = [] }) {
  if (back) return backBrief(kind);
  if (over) return part ? partBrief(prompt) : changeBrief(prompt);
  if (original) return skinBrief(kind, prompt);
  const asked = brief[isGarment({ kind, assembly }) ? 'garment' : kind](prompt, style);
  if (!examples.length) return asked;
  // FLUX.2 follows a word like realistic over the pictures.
  return exampleBrief(examples.length, kind === 'character' ? 2 : 1) + asked.replace(' Realistic PBR materials.', '');
}

// Draws with the ChatGPT plan's image model and returns PNG bytes. pose is the mannequin picture, for a new character.
export async function drawWithOpenAI({ takes, pose, signal, ...asked }) {
  const { over, examples = [] } = asked;
  const paint = codexPainter(signal);
  const ask = `Use your built-in image_gen tool once to draw one square image of this brief, then stop: ${pose ? 'Image 1 is a grey mannequin. ' : ''}${pictureBrief(asked)}`;
  const shown = over ? [over] : [...(pose ? [pose] : []), ...examples];
  // One request per picture, so a slow or refused one doesn't take the others with it.
  const drawn = await Promise.allSettled(Array.from({ length: takes }, () => paint(ask, shown)));
  const pictures = drawn.flatMap(({ value }) => value?.slice(0, 1) ?? []);
  if (!pictures.length) throw drawn[0].reason;
  return pictures;
}
