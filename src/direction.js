const media = new Set(['Prop', 'Character', 'Sound', 'Motion']);
const layersAllowed = new Set(['Project', 'Persona']);

export function motionSentence(text) {
  return typeof text === 'string' ? text.trim().replace(/\s+/g, ' ').replace(/\.$/, '').trim() : '';
}

export function approvedDirection(expectedMedium, rawPrompt, direction) {
  if (!direction) return undefined;
  if (!media.has(expectedMedium) || typeof direction !== 'object' || Array.isArray(direction)) {
    throw new Error(`Expected approved ${expectedMedium.toLowerCase()} direction`);
  }
  const { medium, raw, effective, resolver, overridden, layers } = direction;
  const meshMatch = (expectedMedium === 'Prop' || expectedMedium === 'Character') && effective === rawPrompt;
  if (raw !== rawPrompt && !meshMatch) throw new Error('Direction belongs to a different request');
  if (
    medium !== expectedMedium ||
    typeof effective !== 'string' ||
    typeof overridden !== 'boolean' ||
    typeof resolver !== 'string' ||
    !resolver ||
    !Array.isArray(layers) ||
    new Set(layers.map(entry => entry?.layer)).size !== layers.length ||
    layers.some(
      entry =>
        !layersAllowed.has(entry?.layer) ||
        typeof entry.id !== 'string' ||
        !entry.id ||
        !Number.isSafeInteger(entry.revision) ||
        entry.revision < 1,
    )
  ) {
    throw new Error(`Expected approved ${expectedMedium.toLowerCase()} direction`);
  }
  const limit = expectedMedium === 'Motion' ? 500 : 2000;
  if (!effective.trim() || effective.length > limit) {
    throw new Error(`Enter a prompt of 1 to ${limit} characters`);
  }
  if (expectedMedium === 'Motion') {
    const sentence = motionSentence(effective);
    if (!sentence || /[\r\n\0]/.test(effective) || sentence.includes('.')) {
      throw new Error('Describe one motion in a single sentence of up to 500 characters');
    }
    if (/[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/u.test(effective)) {
      throw new Error('Use printable characters and ordinary spaces for Motion');
    }
  }
  return {
    medium,
    raw,
    effective,
    resolver,
    overridden,
    layers: layers.map(({ layer, id, revision }) => ({ layer, id, revision })),
  };
}
