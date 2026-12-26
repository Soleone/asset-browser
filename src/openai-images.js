import { codexPainter } from './labelers.js';

export const defaultStyle = 'Dark fantasy dungeon, weathered';

const background = 'soft even neutral lighting, no cast shadows';
const pose = 'Keep exactly the same pose with arms down and out, the same body proportions, size and position in the frame, the same front view and the plain grey background. Full body';
const creaturePose = {
  legs: 'all four legs apart with clear gaps between them, and its one tail raised exactly where the model has it. A single animal with four legs and one tail',
  heavy: 'its body just as thick and heavy and its legs just as short, all four legs apart with clear gaps between them, and its one tail raised exactly where the model has it. A single animal with four legs and one tail',
  hanging: 'all four legs apart with clear gaps between them, and its one tail hanging down behind it exactly where the model has it. A single animal with four legs and one tail',
  lizard: 'its four legs reaching out to the sides with a clear gap between each leg and the body, and its one tail stretched out behind it. A single animal with four legs and one tail',
  snake: 'its head where the model has its eyes and mouth, and its body in exactly the same curves, never touching itself. A single animal without legs, with one head at the near end and the thin tip of its one tail at the far end',
  spider: 'its eight legs spread wide with clear gaps between them, every foot on the ground. A single spider with exactly eight legs, four on each side, and one round abdomen',
  scorpion: 'its eight walking legs spread wide with clear gaps between them, every foot on the ground, its two pincer arms held forward and off the ground, and its tail raised in the same curve behind it. A single scorpion with exactly eight legs, four on each side, two pincers with two fingers each, and one tail with a stinger',
  crab: 'its eight walking legs spread wide to both sides with clear gaps between them, every foot on the ground, and its two big claw arms held forward and off the ground, clear of the legs and of each other. A single crab with one wide flat shell, exactly eight legs, four on each side, and two claws with two fingers each',
  ant: 'its six legs spread wide with clear gaps between them, every foot on the ground. A single insect with exactly six legs, three on each side, two antennae, a thin waist and one abdomen',
  beetle: 'its six legs spread wide with clear gaps between them, every foot on the ground. A single insect with exactly six legs, three on each side, and closed wing cases',
  wasp: 'its six legs spread wide with clear gaps between them, every foot on the ground, and its wings held up and out to both sides, clear of the body and the legs. A single insect with exactly six legs, three on each side, two antennae, one abdomen, and two wings on each side that are solid thin sheets, not see-through',
  dragonfly: 'its six legs spread wide with clear gaps between them, every foot on the ground, and its four wings stretched straight out to both sides, clear of each other, the body and the legs. A single insect with exactly six legs, three on each side, one long thin straight tail, and two wings on each side that are solid thin sheets, not see-through',
  moth: 'seen from the front and from above, looking down onto a flat floor on which all six feet stand. Its head with two eyes and two short raised antennae is at the front, nearest to the camera, where the model has its black eyes, and its abdomen is behind it, far from the camera. Its four wings are exactly where the model has them: on each side one large front wing raised up and one smaller hind wing lower down behind it. Its six legs spread wide with clear gaps between them, every foot in view. A single insect with exactly four wings and exactly six legs, three on each side, all of them the ones the model already shows: add none, and keep the space between the wings and the floor behind the body empty. One abdomen without eyes, and wings that are solid thin sheets, not see-through',
  bird: 'its two legs apart and both feet on the ground, and its two wings spread wide open to both sides with a clear gap between the wings and the legs. A single bird with exactly two legs, two wings and one tail, every feather lying flat',
  bat: 'standing upright on its two hind legs like a bird, both feet on the ground, and its two wings spread wide open to both sides with a clear gap between the wings and the legs. A single bat facing the viewer, whose only arms are its two wings, with exactly two legs, the skin of the wings solid and not see-through',
  wyvern: 'standing upright on its two hind legs like a bird of prey, both feet on the ground, its two wings spread wide open to both sides with a clear gap between the wings and the legs, and its one tail stretched out behind it. A single wyvern with only two legs, no front legs, no arms, two wings and one tail, the skin of the wings solid and not see-through',
  griffin: 'all four legs apart with clear gaps between them, its two wings spread wide open and up to both sides, and its one long tail reaching back behind it exactly where the model has it, and with the head and hooked beak of an eagle. A single animal with four legs, two feathered wings and one tail',
  pegasus: 'all four legs apart with clear gaps between them, its two wings spread wide open and up to both sides, and its one tail hanging down behind it exactly where the model has it. A single winged horse with one head, two short horse ears, a flat bare forehead under its forelock, four legs, two feathered wings and one tail',
  dragon: 'all four legs apart with clear gaps between them, its two wings spread wide open and up to both sides, and its one long tail reaching back behind it exactly where the model has it. A single dragon with four legs, two wings and one tail, the skin of the wings solid and not see-through',
  raptor: 'its two hind legs apart with a clear gap between them and both feet flat on the ground, its two small arms held in front of its chest, clear of the body and the legs, and its one long tail stretched straight out behind it. A single animal with two legs, two arms and one tail',
  rex: 'its two hind legs apart with a clear gap between them and both feet flat on the ground, its two small arms held in front of its chest, clear of the body and the legs, and its one long tail stretched straight out behind it. A single animal with two legs, two tiny arms, one big head and one tail',
  ostrich: 'its two long legs apart with a clear gap between them and both feet flat on the ground, its wings folded flat against its body, and its neck held up straight. A single bird with two legs, one long neck and one short tail',
  triceratops: 'its four thick legs apart with clear gaps between them, its big head held low with a bony frill behind it, and its one tail reaching back behind it. A single animal with four legs, one head and one tail',
  stegosaurus: 'its four thick legs apart with clear gaps between them, its small head held low, a row of tall flat plates standing up along its back, and its one tail raised behind it with spikes at its tip. A single animal with four legs, one head and one tail',
  sauropod: 'its four pillar legs apart with clear gaps between them, its very long neck held up exactly where the model has it with one small head, and its one very long tail stretched out behind it. A single animal with four legs, one neck and one tail',
  hydra: 'its four legs apart with clear gaps between them, its very long snake neck held up exactly where the model has it with one dragon head, and its one long tail stretched out behind it. A single wingless animal with four legs, one neck and one tail',
  // Any word for a horse here gives the human half a horse's head or ears.
  centaur: 'both arms held out to the sides and slightly down, hands open and empty with five straight fingers spread apart, turned exactly as on the model, all four legs apart, one tail hanging down behind. From the waist up it is an ordinary person: a human portrait face with a human nose and mouth, human skin on face, arms and hands, short hair or hair tied up in a knot, nothing hanging from the head over the neck or shoulders, the chest covered by clothes or armor. The waist continues into the body of a four-legged animal with hooves',
  naga: 'the snake body lying on the ground in exactly the same curves and rising in front, and a human upper body from the waist up with one head and two arms, both arms held out to the sides and slightly down exactly where the model has them, clear of the body, hands open and empty with five straight fingers spread apart, turned exactly as on the model, a smooth head without hair, the neck and shoulders behind it bare of hair, ribbons, veils and jewelry, the chest covered by clothes or armor. A single naga: the human waist grows out of the raised front end of the snake body. No legs, two arms and one tail ending in a thin tip',
  arachne: 'seen from the front and from high above, looking down onto a flat floor on which all eight feet of the model stand, also the hind ones, its eight spider legs spread wide with clear gaps between them, and a human upper body from the waist up with two arms and one head: a human portrait face with human eyes, nose and mouth, and short hair or hair tied up in a knot on top, both arms held out to the sides and slightly down exactly where the model has them, clear of the body, hands open and empty with five straight fingers spread apart, turned exactly as on the model, the chest covered by clothes or armor. A single spider woman or man: the human waist grows out of the front of the spider body where its head would be. All eight legs are the ones the model already shows: add none, and keep the ground under and behind the body empty. There is no skirt and there are no human legs: under the spider body are only its legs. No spider head, exactly eight legs, four on each side, one round abdomen and two arms',
};
const withStyle = style => style?.trim() ? `, style: ${style.trim()}` : '';
export const brief = {
  prop: (subject, style = defaultStyle) => `${subject}. A single object, the whole object in frame and centered, isolated on a plain light grey background, three-quarter view from slightly above, soft even neutral studio lighting, no cast shadows, no text. Game prop${withStyle(style)}. Realistic PBR materials.`,
  character: (subject, style = defaultStyle) => `Turn the grey mannequin into ${subject}. ${pose}, hands empty, all five fingers of each hand straight, spread apart and separate like the mannequin's, ${background}. Game character${withStyle(style)}. Realistic PBR materials.`,
  // Only the clothes are kept: a MetaHuman lends its own head and hands.
  garment: (subject, style = defaultStyle) => `Dress the grey mannequin in the outfit of ${subject}. Draw only clothing and armor. The mannequin's head, neck and hands stay bare and plain grey: no face, hair, hood, hat, helmet, mask or gloves. The collar ends below the neck and the sleeves reach the wrists. ${pose}, ${background}. Game character outfit${withStyle(style)}. Realistic PBR materials.`,
  creature: (subject, style = defaultStyle, body = 'legs', heads = 1) => `Turn the grey ${body === 'centaur' ? 'figure' : 'animal model'} into ${subject}. Keep exactly the same pose, size and position in the frame, the same three-quarter view, ${creaturePose[body]}, plain light grey background, soft even neutral studio lighting, no cast shadows, no text. Mouth closed, no long whiskers.${heads > 1 ? ' Whatever the description says, draw it with exactly one head on one neck, like the model.' : ''} Game creature${withStyle(style)}. Realistic PBR materials.`,
};
// A skin keeps the mesh, so its picture may only differ in color and material.
export const skinBrief = (kind, look) => {
  const thing = kind === 'prop' ? 'object' : kind;
  return `Repaint this ${thing} as: ${look}. Change only the colors and materials. Keep the exact same ${thing}, outline, position, size, camera angle and every shape detail. Plain light grey background, flat even lighting.`;
};
const changeBrief = change => `Change this picture: ${change}. Keep everything else exactly as it is: the same subject, shapes, colors, materials, pose, position, size in the frame, camera angle and light. The whole subject stays in frame on its plain light grey background. No text.`;
// Parts drawn from the same picture of the whole fit each other.
const partBrief = part => `Image 1 shows a whole object. Draw only one part of it, taken off and alone: ${part}. Everything that belongs to the rest is gone, and where the part met the rest it ends cleanly, with the surface behind it visible. Keep the exact same design, colors, materials, wear, proportions, camera angle and scale as in image 1. The part is complete, centered and alone on the plain light grey background, flat even light, no text.`;
// The mesh model makes up whatever a picture doesn't show, so it gets the other side too.
const backBrief = kind => `Draw the exact same ${kind === 'character' ? 'character seen from directly behind, like the back page of a character turnaround sheet: same pose, size and position in the frame, same clothes' : 'object seen from the opposite side, so its back is visible: the camera went half way around it at the same height. Same size in the frame, same shapes. What belongs on the front only, like a lock, a latch, a door or a label, is not on the back'}, colors, materials and wear. Only the camera moved. Plain light grey background, flat even light, no text.`;
// Pictures of a project's finished assets show how the next one should look. first is the number of the first one.
const exampleBrief = (count, first) => `Image${count > 1 ? `s ${first} to ${first + count - 1} show other assets` : ` ${first} shows another asset`} of the same game. Draw this one in exactly the same art style: the same outlines, shading, colors, wear and amount of detail. Do not copy the object, its parts or its outline. `;

// The reference can be anything, such as a screenshot of a level, so its light and surroundings must stay out.
const referenceBrief = 'Image 1 is only a reference. Take from it what the description below asks for. If the description names nothing, match its art style, colors, materials and wear, also where the style below says otherwise. Never copy its background, lighting, framing or anything else in it. The brief: ';

export const isGarment = ({ kind, assembly }) => kind === 'character' && assembly === 'metahuman-garment';

// What every painter is told, so any of them draws what the mesh step expects: one whole object on a plain background,
// lit flat. Characters and creatures are drawn over a picture of their pose, which comes before the examples, and body
// says which one a creature has. over is a picture to change as the prompt says, with part the whole that the prompt is
// a part of, with back the front of what to draw from behind, and original the asset a skin is for.
// reference is a picture to look at, for props drawn by OpenAI only and never with examples.
export function pictureBrief({ kind, prompt, style, assembly, body, heads, over, part, back, original, reference, examples = [] }) {
  if (back) return backBrief(kind);
  if (over) return part ? partBrief(prompt) : changeBrief(prompt);
  if (original) return skinBrief(kind, prompt);
  const asked = brief[isGarment({ kind, assembly }) ? 'garment' : kind](prompt, style, body, heads);
  if (reference) return referenceBrief + asked;
  if (!examples.length) return asked;
  // FLUX.2 follows a word like realistic over the pictures.
  return exampleBrief(examples.length, kind === 'prop' ? 1 : 2) + asked.replace(' Realistic PBR materials.', '');
}

// Draws with the ChatGPT plan's image model and returns PNG bytes. pose is the picture a new character or creature is
// drawn over.
export async function drawWithOpenAI({ takes, pose, signal, ...asked }) {
  const { kind, over, reference, examples = [] } = asked;
  const paint = codexPainter(signal);
  const ask = `Use your built-in image_gen tool once to draw one square image of this brief, then stop: ${pose ? `Image 1 is a grey ${kind === 'creature' ? 'animal model' : 'mannequin'}. ` : ''}${pictureBrief(asked)}`;
  const shown = over ? [over] : [pose, reference, ...examples].filter(Boolean);
  // One request per picture, so a slow or refused one doesn't take the others with it.
  const drawn = await Promise.allSettled(Array.from({ length: takes }, () => paint(ask, shown)));
  const pictures = drawn.flatMap(({ value }) => value?.slice(0, 1) ?? []);
  if (!pictures.length) throw drawn[0].reason;
  return pictures;
}
