import { describeSchema, type Schema } from "@get-bb/plugin";
export function providerInputs(
  lifetime: AbortSignal,
  schema: Schema | undefined,
) {
  if (schema === undefined) return undefined;
  const standard = schema["~standard"];
  const description = describeSchema(schema, "input");
  return {
    "~standard": {
      version: standard.version,
      vendor: standard.vendor,
      async validate(value: unknown) {
        lifetime.throwIfAborted();
        const result = await standard.validate(value);
        lifetime.throwIfAborted();
        return result;
      },
    },
    toJSONSchema: () => description,
  };
}
type Operation = {
  signal: AbortSignal;
  report: { step(text: string): void; log(text: string): void };
};
export function lifecycleOperation<T extends Operation, V>(
  lifetime: AbortSignal,
  run: (context: T) => Promise<V>,
  bind?: (context: T, signal: AbortSignal) => Partial<T>,
) {
  return async (context: T) => {
    const done = new AbortController();
    const signal = AbortSignal.any([context.signal, lifetime, done.signal]);
    signal.throwIfAborted();
    try {
      const result = await run({
        ...context,
        ...bind?.(context, signal),
        signal,
        report: {
          step(text: string) {
            signal.throwIfAborted();
            context.report.step(text);
          },
          log(text: string) {
            signal.throwIfAborted();
            context.report.log(text);
          },
        },
      });
      signal.throwIfAborted();
      return result;
    } finally {
      done.abort();
    }
  };
}
export function guardProviderCall<T extends unknown[], R>(
  lifetime: AbortSignal,
  run: ((...args: T) => Promise<R> | R) | undefined,
) {
  if (run === undefined) return undefined;
  if (typeof run !== "function") throw Error("Expected a provider callback");
  return async (...args: T) => {
    lifetime.throwIfAborted();
    const result = await run(...args);
    lifetime.throwIfAborted();
    return result;
  };
}
