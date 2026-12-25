import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { judgePictures } from '../src/checks.js';

test('generate.hands: of the pictures that passed, one with a wrong hand is refused and the next one picked, unless all have one', async () => {
  const picture = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: 'grey' } }).png().toBuffer();
  const shown = [];
  const decide = async (question, schema, images) => {
    shown.push(images.length);
    if (schema.properties.pick) return { pictures: [true, false, true].map((usable, i) => ({ image: i + 1, shows: '', usable, reason: 'whole' })), pick: 1, redraw: '', glows: false };
    return { hands: images.map((_, i) => ({ image: i + 1, tips: [], hidden: 0, natural: i !== 1, problem: i === 1 ? 'six fingers' : '' })) };
  };
  const pictures = [picture, picture, picture];
  const { verdicts, pick } = await judgePictures(decide, { kind: 'creature', prompt: 'a naga', build: 'naga' }, pictures);
  assert.deepEqual(shown, [3, 4]);
  assert.deepEqual(verdicts.map(({ usable }) => usable), [false, false, true]);
  assert.equal(verdicts[0].reason, 'A hand is wrong: six fingers');
  assert.equal(pick, 2);
  const allWrong = async (question, schema, images) => schema.properties.pick
    ? { pictures: [1, 2, 3].map(image => ({ image, shows: '', usable: true, reason: 'whole' })), pick: 2, redraw: '', glows: false }
    : { hands: images.map((_, i) => ({ image: i + 1, tips: [], hidden: 0, natural: false, problem: 'six fingers' })) };
  assert.equal((await judgePictures(allWrong, { kind: 'creature', prompt: 'a naga', build: 'naga' }, pictures)).pick, 1);
  shown.length = 0;
  assert.equal((await judgePictures(decide, { kind: 'creature', prompt: 'a wolf', build: 'wolf' }, pictures)).pick, 0);
  assert.deepEqual(shown, [3]);
});
