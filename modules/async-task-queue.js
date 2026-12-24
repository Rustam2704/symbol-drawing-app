function abortError() {
  const error = new Error("Task queue was cleared.");
  error.name = "AbortError";
  return error;
}

// Each task gets a signal, by which clear() tells it to give up.
export function createAsyncTaskQueue({ concurrency = 2 } = {}) {
  const limit = Math.max(1, Math.floor(concurrency));
  const pending = [];
  let active = 0;
  let controller = new AbortController();

  function drain() {
    while (active < limit && pending.length) {
      const entry = pending.shift();
      active += 1;
      const { signal } = controller;
      Promise.resolve()
        .then(() => {
          if (signal.aborted) throw abortError();
          return entry.task(signal);
        })
        .then(entry.resolve, entry.reject)
        .finally(() => {
          active -= 1;
          drain();
        });
    }
  }

  function run(task) {
    return new Promise((resolve, reject) => {
      pending.push({ task, resolve, reject });
      drain();
    });
  }

  function clear() {
    const error = abortError();
    controller.abort();
    controller = new AbortController();
    pending.splice(0).forEach((entry) => entry.reject(error));
  }

  return {
    clear,
    run,
    get activeCount() {
      return active;
    },
    get pendingCount() {
      return pending.length;
    },
  };
}
