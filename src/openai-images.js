import { codexPainter } from './labelers.js';

export const defaultStyle = 'Dark fantasy dungeon, weathered';

const creaturePose = {
  legs: 'all four legs apart with clear gaps between them, and its one tail raised exactly where the model has it. A single animal with four legs and one tail',
  lizard: 'its four legs reaching out to the sides with a clear gap between each leg and the body, and its one tail stretched out behind it. A single animal with four legs and one tail',
  snake: 'its head where the model has its eyes and mouth, and its body in exactly the same curves, never touching itself. A single animal without legs, with one head at the near end and the thin tip of its one tail at the far end',
  spider: 'its eight legs spread wide with clear gaps between them, every foot on the ground. A single spider with exactly eight legs, four on each side, and one round abdomen',
  scorpion: 'its eight walking legs spread wide with clear gaps between them, every foot on the ground, its two pincer arms held forward and off the ground, and its tail raised in the same curve behind it. A single scorpion with exactly eight legs, four on each side, two pincers with two fingers each, and one tail with a stinger',
  ant: 'its six legs spread wide with clear gaps between them, every foot on the ground. A single insect with exactly six legs, three on each side, two antennae, a thin waist and one abdomen',
  beetle: 'its six legs spread wide with clear gaps between them, every foot on the ground. A single insect with exactly six legs, three on each side, and closed wing cases',
  wasp: 'its six legs spread wide with clear gaps between them, every foot on the ground, and its wings held up and out to both sides, clear of the body and the legs. A single insect with exactly six legs, three on each side, two antennae, one abdomen, and two wings on each side that are solid thin sheets, not see-through',
};

// The full prompt every painter gets, so any of them draws what the mesh step expects: one whole object on a plain
// background, lit flat. Characters and creatures are painted over a picture of their pose.
export const brief = {
  prop: (subject, style = defaultStyle) => `${subject}. A single object, the whole object in frame and centered, isolated on a plain light grey background, three-quarter view from slightly above, soft even neutral studio lighting, no cast shadows, no text. Game prop, style: ${style}. Realistic PBR materials.`,
  character: (subject, style = defaultStyle) => `Turn the grey mannequin into ${subject}. Keep exactly the same pose with arms down and out, the same body proportions, size and position in the frame, the same front view and the plain grey background. Full body, hands open, soft even neutral lighting, no cast shadows. Game character, style: ${style}. Realistic PBR materials.`,
  creature: (subject, style = defaultStyle, body = 'legs') => `Turn the grey animal model into ${subject}. Keep exactly the same pose, size and position in the frame, the same three-quarter view, ${creaturePose[body]}, plain light grey background, soft even neutral studio lighting, no cast shadows, no text. Mouth closed, no long whiskers. Game creature, style: ${style}. Realistic PBR materials.`,
};

// A skin keeps the mesh, so its picture may only differ in color and material.
export const skinBrief = (kind, look) => {
  const thing = kind === 'prop' ? 'object' : kind;
  return `Repaint this ${thing} as: ${look}. Change only the colors and materials. Keep the exact same ${thing}, outline, position, size, camera angle and every shape detail. Plain light grey background, flat even lighting.`;
};

// Draws reference images with the ChatGPT plan's image model and returns their PNG bytes. pose is the picture
// characters and creatures are drawn over.
export async function drawWithOpenAI({ kind, prompt, style, body, takes, pose, signal }) {
  const ask = takes === 1 ? 'Use your built-in image_gen tool once to draw one square image of this brief'
    : `Use your built-in image_gen tool ${takes} times to draw ${takes} different square takes of this brief`;
  const drawn = await codexPainter(signal)(`${ask}, then stop: ${pose ? `Image 1 is a grey ${kind === 'creature' ? 'animal model' : 'mannequin'}. ` : ''}${brief[kind](prompt, style, body)}`, pose ? [pose] : []);
  return drawn.slice(0, takes);
}
