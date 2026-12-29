import type { GraphProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import { ApiError } from "../../errors.js";
import { toApiError } from "./service-errors.js";

/** Lets core call a service that a plugin provides. */
export interface ServiceLink<Api extends object> {
  connect(provider: GraphProvider | undefined): void;
  pluginsStarted(): void;
  /** Resolves once a plugin provides the service, or once all plugins have started. */
  ready(): Promise<void>;
  /** The service right now, for a call that cannot wait. */
  current(): Api | undefined;
  use<T>(call: (service: Api) => Promise<T>, whenOff?: () => T): Promise<T>;
}

export function createServiceLink<Api extends object>(
  offMessage: string,
): ServiceLink<Api> {
  let service: Api | undefined;
  let connection = new AbortController();
  let settle = () => {};
  const started = new Promise<void>((resolve) => {
    settle = resolve;
  });

  return {
    connect(provider) {
      connection.abort();
      connection = new AbortController();
      const { signal } = connection;
      service =
        provider &&
        (provider.client({
          plugin: "bb",
          signal,
          order: "",
          live: () => !signal.aborted,
          invoke: async (_label, run) => run(),
        }) as Api);
      if (provider) settle();
    },
    pluginsStarted: () => settle(),
    ready: () => started,
    current: () => service,
    async use(call, whenOff) {
      await started;
      if (service === undefined) {
        if (whenOff) return whenOff();
        throw new ApiError(501, "not_configured", offMessage);
      }
      try {
        return await call(service);
      } catch (error) {
        throw toApiError(error);
      }
    },
  };
}
