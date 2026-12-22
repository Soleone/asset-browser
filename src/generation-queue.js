// The one line everything that needs the GPU waits in, so sounds, meshes and motions run one at a time, in order.
export function generationQueue() {
  let tail = Promise.resolve();
  return {
    // work handles its own failures.
    add(work) { tail = tail.then(work); },
    done: () => tail,
  };
}
