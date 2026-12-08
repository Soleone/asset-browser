import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const send = message => console.log(JSON.stringify(message));
send({ ready: 'fake' });
for await (const line of createInterface({ input: process.stdin })) {
  const { out, seed = 42, duration, prompt } = JSON.parse(line);
  if (prompt === 'fail') { send({ error: 'Fake model failure' }); continue; }
  if (prompt === 'slow') await sleep(1000);
  const data = Math.round(44100 * duration) * 2;
  const wav = Buffer.alloc(44 + data);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24);
  wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(data, 40);
  writeFileSync(out, wav);
  send({ file: out, seed });
}
