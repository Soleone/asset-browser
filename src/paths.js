import { existsSync } from 'node:fs';

// Prefer the new Supplydrop path unless only the legacy Asset Browser path exists on disk.
export const preferPath = (next, legacy) => existsSync(next) || !existsSync(legacy) ? next : legacy;
