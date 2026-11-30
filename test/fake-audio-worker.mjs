// Stands in for audio/worker.py, with the same answer for every file.
import { createInterface } from 'node:readline';

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const task = process.argv[2];
send({ ready: 'fake' });
for await (const file of createInterface({ input: process.stdin })) {
  send(task === 'caption' ? { caption: 'A wooden door creaks open.' } : { vector: [1, 0, 0] });
}
