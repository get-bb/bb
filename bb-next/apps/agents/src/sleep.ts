/** Sleeps that `wakeAll` ends at once, so nothing waits out a delay while the backend stops. */
export const makeSleeper = () => {
  const waiting = new Set<() => void>();
  return {
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        waiting.add(done);
      }),
    wakeAll: () => {
      for (const done of waiting) done();
    },
  };
};
