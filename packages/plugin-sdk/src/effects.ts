type Cleanup = () => void | Promise<void>;

export function setupEffect(signal: AbortSignal, setup: () => Cleanup) {
  signal.throwIfAborted();
  const cleanup = setup();
  if (typeof cleanup !== "function")
    throw new TypeError("effect must return a cleanup function");
  return cleanup;
}

export function createEffects() {
  const lifetime = new AbortController();
  const cleanups: Cleanup[] = [];
  return {
    signal: lifetime.signal,
    bind(signal: AbortSignal) {
      return (setup: () => Cleanup) => {
        cleanups.push(setupEffect(signal, setup));
      };
    },
    async release() {
      lifetime.abort();
      const errors: unknown[] = [];
      for (const cleanup of cleanups.splice(0).reverse()) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      return errors;
    },
  };
}
