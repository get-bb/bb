import { slot as plainSlot, type DataSlot } from "../contract.js";

// Parts for the plugins that ship with bb. They can change in any release.

export type { DataSlot, DataSlotClient } from "../contract.js";
/**
 * A slot whose entries carry data, such as a label and an icon. Read them with
 * `useSlotEntries`, and draw one with `Outlet` and `only`, both from
 * `@get-bb/plugin/bb-only/app`.
 */
export function slot<Props extends object, Data extends object>(): DataSlot<
  Props,
  Data
> {
  return Object.freeze({ ...plainSlot<Props>(), carriesData: true });
}
