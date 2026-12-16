import { observationKey } from "@bb/domain/plugin-app-services";

export type Producer = (
  args: readonly unknown[],
  signal: AbortSignal,
) => void | Promise<void>;

interface Running {
  controller: AbortController;
  references: number;
}

export class ServiceDemand {
  private readonly producers = new Map<string, Producer>();
  private readonly running = new Map<string, Running>();

  constructor(
    private readonly start: (
      work: () => void | Promise<void>,
    ) => void | Promise<void>,
    private readonly report: (error: unknown) => void,
  ) {}

  add(id: string, name: string, producer: Producer) {
    const key = JSON.stringify([id, name]);
    if (this.producers.has(key))
      throw Error("Duplicate state producer: " + name);
    if (typeof producer !== "function")
      throw Error("Expected a state producer");
    this.producers.set(key, producer);
  }

  has(id: string, name: string) {
    return this.producers.has(JSON.stringify([id, name]));
  }

  acquire(id: string, name: string, args: readonly unknown[]) {
    const produce = this.producers.get(JSON.stringify([id, name]));
    if (!produce) throw Error("No state producer: " + name);
    const input = observationKey(args);
    const key = JSON.stringify([id, name, input]);
    const running = this.running.get(key) ?? {
      controller: new AbortController(),
      references: 0,
    };
    if (!running.references) {
      this.running.set(key, running);
      const { signal } = running.controller;
      void Promise.resolve()
        .then(() => {
          if (!signal.aborted)
            return this.start(() => produce(JSON.parse(input), signal));
        })
        .catch((error) => {
          if (!signal.aborted) this.report(error);
        });
    }
    running.references++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--running.references === 0) {
        this.running.delete(key);
        running.controller.abort();
      }
    };
  }
}
