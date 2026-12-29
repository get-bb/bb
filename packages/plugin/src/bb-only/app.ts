import type { ReactElement } from "react";
import { Outlet as PlainOutlet, type SlotNames } from "../app.js";
import type { DataSlot, Service } from "../contract.js";
import { drawOutlet, useScope } from "../scope.js";

export type DataSlotNames<S extends Service> = {
  [K in keyof S["members"]]: S["members"][K] extends {
    readonly carriesData: true;
  }
    ? K
    : never;
}[keyof S["members"]] &
  string;
export type SlotData<S extends Service, K extends keyof S["members"]> =
  S["members"][K] extends DataSlot<infer _Props, infer Data> ? Data : undefined;

/** What another plugin added to a slot, without drawing it. */
export interface SlotEntry<Data> {
  /** Names this entry among all plugins. Pass it to `Outlet` as `only`. */
  readonly key: string;
  readonly id: string;
  /** The plugin that added it. */
  readonly pluginId: string;
  readonly data: Data;
}

/**
 * The entries of one of this plugin's slots, in the order they are shown. The
 * list changes when a plugin that adds to it starts or stops.
 */
export function useSlotEntries<
  S extends Service,
  const K extends DataSlotNames<S>,
>(of: S, slot: K): readonly SlotEntry<SlotData<S, K>>[] {
  const scope = useScope();
  if (!scope.useSlotEntries)
    throw new Error("Reading slot entries needs a newer version of bb");
  return scope.useSlotEntries(of, slot) as readonly SlotEntry<SlotData<S, K>>[];
}

/** Draw the entries of a slot that carries data: all of them, or only one. */
export function Outlet<
  S extends Service,
  const K extends DataSlotNames<S> & SlotNames<S>,
>(
  props: Parameters<typeof PlainOutlet<S, K>>[0] & {
    /** The `key` of the entry to draw. The children show when it is gone. */
    only?: string;
  },
): ReactElement | null {
  return drawOutlet(props);
}
