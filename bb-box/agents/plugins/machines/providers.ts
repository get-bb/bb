import type { ConnectorTraits } from "./connector.ts";

/** The setting that means having no machine at all. */
export const NONE = "none";

/** A sandbox the app drives through its provider's API. */
export const DIRECT_SANDBOX: ConnectorTraits = {
  provision: "api",
  lifecycle: "managed",
  state: "blank",
};
/** Somebody's own computer, held by another app (bb box's Machines) and reached through it. */
export const HELD_COMPUTER: ConnectorTraits = {
  provision: "enrolled",
  lifecycle: "external",
  state: "lived-in",
};
