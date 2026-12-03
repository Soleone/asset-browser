// Words in one group point the same way, so they count as related without loading a model.
const groups = [['pot', 'pots', 'cauldron', 'jar', 'vessel', 'planter'], ['crate', 'box', 'container']];

function vector(text) {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const values = groups.map(group => Number(words.some(word => group.includes(word))));
  const norm = Math.hypot(...values) || 1;
  return Float32Array.from(values, value => value / norm);
}

export default {
  id: 'fake:groups',
  minScore: 0.5,
  embedQuery: async text => vector(text),
  embedDocuments: async documents => documents.map(({ title, text }) => vector(`${title} ${text}`)),
};
