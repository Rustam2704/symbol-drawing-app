export function createRequestGate({ AbortControllerClass = globalThis.AbortController } = {}) {
  let generation = 0;
  let controller = null;
  let isPending = false;

  return {
    // Whether the latest request is still without its answer.
    get isPending() {
      return isPending;
    },

    begin() {
      generation += 1;
      isPending = true;
      controller?.abort();
      controller = AbortControllerClass ? new AbortControllerClass() : null;
      const requestGeneration = generation;
      return {
        signal: controller?.signal,
        isCurrent: () => requestGeneration === generation,
        end() {
          if (requestGeneration === generation) isPending = false;
        },
      };
    },
  };
}
