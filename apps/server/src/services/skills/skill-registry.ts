import type { Client } from "@get-bb/plugin";
import type { SkillRegistry as Contract } from "@get-bb/plugin/experimental";
import type { GraphProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import { ApiError } from "../../errors.js";
import { toApiError } from "../plugins/service-errors.js";

type Api = Client<typeof Contract>;

const OFF_MESSAGE =
  "The skill registry is off. Turn on the Skills marketplace plugin to find and install skills.";

export interface SkillRegistry {
  connect(provider: GraphProvider | undefined): void;
  pluginsStarted(): void;
  use<T>(call: (registry: Api) => Promise<T>): Promise<T>;
}

export function createSkillRegistry(): SkillRegistry {
  let registry: Api | undefined;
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
      registry =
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
    async use(call) {
      await started;
      if (registry === undefined)
        throw new ApiError(501, "not_configured", OFF_MESSAGE);
      try {
        return await call(registry);
      } catch (error) {
        throw toApiError(error);
      }
    },
  };
}
