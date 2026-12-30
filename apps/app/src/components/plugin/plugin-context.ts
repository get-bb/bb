import { createContext, useContext } from "react";

export const PluginContext = createContext<string | null>(null);

export interface PluginSlotOwnershipRegistry {
  register(owner: symbol, release: () => void): void;
  unregister(owner: symbol): void;
}

export const PluginSlotOwnershipContext =
  createContext<PluginSlotOwnershipRegistry | null>(null);

let runningAs: string | null = null;

export function runAsPlugin<T>(pluginId: string, run: () => T): T {
  const caller = runningAs;
  runningAs = pluginId;
  try {
    return run();
  } finally {
    runningAs = caller;
  }
}

export function useCurrentPluginId(): string | null {
  const surrounding = useContext(PluginContext);
  return runningAs ?? surrounding;
}

export function usePluginId(): string {
  const pluginId = useCurrentPluginId();
  if (pluginId === null) {
    throw new Error(
      "plugin SDK hooks can only be used inside a plugin slot component",
    );
  }
  return pluginId;
}

export const PluginSlotRevealingContext = createContext<(() => boolean) | null>(
  null,
);
