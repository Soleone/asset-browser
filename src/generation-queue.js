// A line where one works at a time, first come first served. Everything that needs the GPU waits in the same one, so
// sounds, meshes and motions take turns. Who is stopped while waiting leaves at once.
export function generationQueue() {
  let tail = Promise.resolve();
  return {
    add: (work, signal) => new Promise((resolve, reject) => {
      let started = false;
      signal?.addEventListener('abort', () => { if (!started) reject(signal.reason); }, { once: true });
      tail = tail.then(async () => {
        if (signal?.aborted) return reject(signal.reason);
        started = true;
        try { resolve(await work()); } catch (error) { reject(error); }
      });
    }),
    done: () => tail,
  };
}
