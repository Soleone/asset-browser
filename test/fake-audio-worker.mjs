// Stands in for audio/worker.py: the same caption for every file, and a vector that turns with the file's size, so
// sounds of similar length come out similar.
import { statSync } from 'node:fs';
import { createInterface } from 'node:readline';

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const task = process.argv[2];
send({ ready: 'fake' });
for await (const file of createInterface({ input: process.stdin })) {
  if (task === 'match') { send({ matches: JSON.parse(file).files.map((_, i) => i / 10) }); continue; }
  const angle = statSync(file).size / 1e6;
  send(task === 'caption' ? { caption: 'A wooden door creaks open.' } : { vector: [Math.cos(angle), Math.sin(angle)] });
}
