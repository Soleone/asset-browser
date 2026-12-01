import { parentPort, workerData } from 'node:worker_threads';
import { openCatalog } from './catalog.js';
import { queueStatus } from './queue.js';

const { file, analyzers, embedder } = workerData;
const db = openCatalog(file, { readOnly: true });
try {
  // Keep totals and per-pack counts on the same SQLite snapshot while import writes continue.
  db.exec('BEGIN');
  parentPort.postMessage({ at: Date.now(), ...queueStatus(db, analyzers, embedder) });
} finally {
  db.close();
}
