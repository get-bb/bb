import { within } from "@bb-box/agents-runtime";
import { type Extension, GenerationTask } from "@earendil-works/pi-durable";

/**
 * How long what a plugin does for a run, between one request to the model and the next, is
 * waited for. Each such wait is code that pi-durable has running for the run: while it waits the
 * run counts as running, so the watchdog never looks at it, and nothing else would end it. A
 * thread was seen to wait 6.6 hours between a tool's end and its next request, and another 13
 * minutes until it was stopped.
 *
 * What gives up here is let fail the way pi-durable already lets each of them fail, and the run
 * goes on: a prompt section that fails keeps what it said last, a hook that fails is reported and
 * passed over, and a run whose environment cannot be had runs without one. What was begun is not
 * stopped: only the run stops waiting for it.
 */
export type PrepareWaits = {
  /** A plugin's section of the prompt, rendered before each request. */
  readonly sectionMs: number;
  /** A plugin's hook of the run's generation: before and after a request, after a round of tools. */
  readonly hookMs: number;
  /** The environment (a machine) a request's prompt and a tool's call are given. */
  readonly envMs: number;
};

export const PREPARE_WAITS: PrepareWaits = {
  sectionMs: 30_000,
  hookMs: 60_000,
  envMs: 60_000,
};

const seconds = (ms: number) =>
  ms >= 1_000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`;

/**
 * The extension with a limit on how long each of its prompt sections and each of its hooks of
 * the generation is waited for. Its tools, and its hooks of a tool's call, are left as they are:
 * a tool's call takes as long as it takes, and Stop is what ends one.
 */
export function withDeadlines(
  extension: Extension,
  waits: PrepareWaits,
): Extension {
  const generation = GenerationTask.definition.name;
  const hooked =
    extension.hooks?.some((one) => one.task === generation) === true;
  if ((extension.sections?.length ?? 0) === 0 && !hooked) return extension;
  return {
    ...extension,
    ...(extension.sections === undefined
      ? {}
      : {
          sections: extension.sections.map((section) => ({
            ...section,
            render: (input, context) =>
              within(
                waits.sectionMs,
                `The prompt section "${section.key}" of ${extension.name} was not ready within ${seconds(waits.sectionMs)}.`,
                Promise.resolve().then(() => section.render(input, context)),
              ),
          })),
        }),
    ...(extension.hooks === undefined
      ? {}
      : {
          hooks: extension.hooks.map((registration) => {
            if (registration.task !== generation) return registration;
            const handlers = registration.handlers as Record<string, unknown>;
            return {
              ...registration,
              handlers: Object.fromEntries(
                Object.entries(handlers).map(([name, handler]) => [
                  name,
                  typeof handler !== "function"
                    ? handler
                    : (...args: unknown[]) =>
                        within(
                          waits.hookMs,
                          `The ${name} hook of ${extension.name} did not finish within ${seconds(waits.hookMs)}.`,
                          Promise.resolve().then(() =>
                            (handler as (...args: unknown[]) => unknown).apply(
                              handlers,
                              args,
                            ),
                          ),
                        ),
                ]),
              ),
            };
          }),
        }),
  };
}

/** The environment, waited for no longer than `ms`. */
export function envWithin<T>(ms: number, work: Promise<T>): Promise<T> {
  return within(
    ms,
    `The environment was not ready within ${seconds(ms)}.`,
    work,
  );
}
