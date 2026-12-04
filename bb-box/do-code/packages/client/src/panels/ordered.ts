/**
 * Writes that arrive in the order they were made: one at a time for each key, and what is
 * written while one is on its way is joined and sent as one after it.
 *
 * A terminal's keystrokes are a write each. Sent side by side, each is a request of its own to
 * the thread and on to the machine, and nothing keeps requests in order: on Cloudflare, where
 * each crosses two Durable Objects, `echo hello` typed at a Daytona sandbox arrived as
 * `mtan 0-i(-r)k`. On one Node process they happened to arrive as sent.
 */
export function createOrderedWrites() {
  type Batch = {
    data: string;
    send: (data: string) => Promise<void>;
    done: Promise<void>;
    resolve: () => void;
    reject: (error: unknown) => void;
  };
  const waiting = new Map<string, Batch>();
  const busy = new Set<string>();

  const drain = async (key: string) => {
    busy.add(key);
    try {
      for (
        let batch = waiting.get(key);
        batch !== undefined;
        batch = waiting.get(key)
      ) {
        waiting.delete(key);
        await batch.send(batch.data).then(batch.resolve, batch.reject);
      }
    } finally {
      busy.delete(key);
    }
  };

  /** Send `data` after everything written for `key` before it. Settles as its own send does. */
  return (
    key: string,
    data: string,
    send: (data: string) => Promise<void>,
  ): Promise<void> => {
    let batch = waiting.get(key);
    if (batch === undefined) {
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const done = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      batch = { data: "", send, done, resolve, reject };
      waiting.set(key, batch);
    }
    batch.data += data;
    if (!busy.has(key)) void drain(key);
    return batch.done;
  };
}
