import type { ConnectorTraits } from "./connector.ts";

/** The connector a computer paired by code comes through. It is named only to find it. */
export const PAIRED = "paired";
/** The setting that means having no machine at all. */
export const NONE = "none";

/** A sandbox the app drives through its provider's API. */
export const DIRECT_SANDBOX: ConnectorTraits & { transport: "direct" } = {
  provision: "api",
  lifecycle: "managed",
  state: "blank",
  transport: "direct",
};
/** A sandbox with the daemon in it. */
export const LINKED_SANDBOX: ConnectorTraits & { provision: "api"; transport: "link" } = {
  provision: "api",
  lifecycle: "managed",
  state: "blank",
  transport: "link",
};
/**
 * Somebody's own computer, held by another app (bb box's Machines) and reached through it: the
 * same as one paired here in every rule, but for how calls reach it.
 */
export const HELD_COMPUTER: ConnectorTraits & { transport: "direct" } = {
  provision: "enrolled",
  lifecycle: "external",
  state: "lived-in",
  transport: "direct",
};
/** Somebody's own computer. */
export const OWN_COMPUTER: ConnectorTraits & { provision: "enrolled"; transport: "link" } = {
  provision: "enrolled",
  lifecycle: "external",
  state: "lived-in",
  transport: "link",
};
