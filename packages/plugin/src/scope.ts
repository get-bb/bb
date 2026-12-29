import { createElement, type ReactElement, type ReactNode } from "react";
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
}
export const runtime = () =>
  (globalThis as { __bbPluginRuntime?: Runtime }).__bbPluginRuntime;
export function useScope(): ViewScope {
  const scope = runtime()?.useAppContext?.();
  if (!scope)
    throw new Error("Use plugin hooks inside a component that bb renders");
  return scope;
}

export function drawOutlet(input: {
  of: Service;
  slot: string;
  props?: object;
  only?: string;
  children?: ReactNode;
}): ReactElement | null {
  const scope = useScope();
  if (!scope.Outlet)
    throw new Error("This plugin's app entry does not use @get-bb/plugin");
  return createElement(scope.Outlet, {
    service: input.of,
    slot: input.slot,
    props: input.props ?? {},
    ...(input.only !== undefined && { only: input.only }),
    children: input.children,
  });
}
