import { codexPainter } from './labelers.js';

// Same wording as mesh/image.py, so either painter draws what the mesh stage expects.
const briefs = {
  prop: subject => `${subject}. A single object, the whole object in frame and centered, isolated on a plain light grey background, three-quarter view from slightly above, soft even neutral studio lighting, no cast shadows, no text. Dark fantasy dungeon game prop, weathered, realistic PBR materials.`,
  character: subject => `Image 1 is a grey mannequin. Turn the grey mannequin into ${subject}. Keep exactly the same pose with arms down and out, the same body proportions, size and position in the frame, the same front view and the plain grey background. Full body, hands open, soft even neutral lighting, no cast shadows. Dark fantasy game character, realistic PBR materials.`,
};

// Draws reference images with the ChatGPT plan's image model and returns their PNG bytes. pose is the mannequin picture
// characters are drawn over.
export async function drawWithOpenAI({ kind, prompt, takes, pose, signal }) {
  const ask = takes === 1 ? 'Use your built-in image_gen tool once to draw one square image of this brief'
    : `Use your built-in image_gen tool ${takes} times to draw ${takes} different square takes of this brief`;
  const drawn = await codexPainter(signal)(`${ask}, then stop: ${briefs[kind](prompt)}`, kind === 'character' ? [pose] : []);
  return drawn.slice(0, takes);
}
