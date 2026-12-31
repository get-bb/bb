// No import of React here: contracts use this file, and the server loads them too.
import type { ReactElement, ReactNode } from "react";
import type { Service } from "./contract.js";

interface Mutation {
  mutate(packed: unknown): Promise<unknown>;
  readonly pendingInputs: readonly unknown[];
  readonly error: Error | null;
  reset(): void;
}
export interface Runtime {
  useAppContext?: () => object | undefined;
  pluginSdkApp?: {
    experimental_useRpcMutation(options: {
      pluginId: string;
      contract: object;
      method: string;
      optimistic(
        packed: unknown,
        cache: {
          update(
            method: string,
            input: unknown,
            next: (current: unknown) => unknown,
          ): void;
          updateKey(
            method: string,
            key: string,
            next: (current: unknown) => unknown,
          ): void;
        },
      ): void;
    }): Mutation;
    experimental_useRpcKeyedQuery(options: {
      pluginId: string;
      contract: object;
      method: string;
      keys: readonly string[];
      select?(entries: object): unknown;
    }): {
      readonly data: unknown;
      readonly error: Error | null;
      readonly isLoading: boolean;
      readonly isFetching: boolean;
    };
    experimental_useRpcRefresh(only?: object): {
      refresh(read?: object): Promise<void>;
      isRefreshing: boolean;
    };
  };
}
export interface ViewScope {
  on?(name: string, listener: (payload: never) => void): () => void;
  service?(service: Service): unknown;
  optionalService?(service: Service): unknown;
  Outlet?: (props: {
    service: Service;
    slot: string;
    props: object;
    only?: string;
    children?: ReactNode;
  }) => ReactElement | null;
  useSlotEntries?(service: Service, slot: string): readonly unknown[];
  /** Run a hook of a service, or draw one of its components with `args[0]`. */
  usePart?(service: Service, name: string, args: readonly unknown[]): unknown;
}
export const runtime = () =>
  (globalThis as { __bbPluginRuntime?: Runtime }).__bbPluginRuntime;
export function useScope(): ViewScope {
  const scope = runtime()?.useAppContext?.();
  if (!scope)
    throw new Error("Use plugin hooks inside a component that bb renders");
  return scope;
}

/** A component or a hook that a contract offers. bb finds who provides it. */
export function createPart(service: () => Service, name: string) {
  const part = (...args: readonly unknown[]): unknown => {
    const { usePart } = useScope();
    if (!usePart)
      throw new Error(`"${service().id}.${name}" needs a newer version of bb`);
    return usePart(service(), name, args);
  };
  return Object.assign(part, { displayName: name });
}
