import { replaceEqualDeep, type QueryClient } from "@tanstack/react-query";

interface PluginShellSummaryOrder {
  lastTicket: number;
  changedAtTicket: number;
}

const orders = new WeakMap<QueryClient, PluginShellSummaryOrder>();
const ticketsByData = new WeakMap<object, number>();

function orderFor(queryClient: QueryClient): PluginShellSummaryOrder {
  const existing = orders.get(queryClient);
  if (existing !== undefined) return existing;
  const created = { lastTicket: 0, changedAtTicket: 0 };
  orders.set(queryClient, created);
  return created;
}

export function beginPluginShellSummaryRead(queryClient: QueryClient): number {
  const order = orderFor(queryClient);
  order.lastTicket += 1;
  return order.lastTicket;
}

export function markPluginShellSummaryChanged(queryClient: QueryClient): void {
  const order = orderFor(queryClient);
  order.lastTicket += 1;
  order.changedAtTicket = order.lastTicket;
}

export function isPluginShellSummaryReadCurrent(
  queryClient: QueryClient,
  ticket: number,
): boolean {
  return ticket > orderFor(queryClient).changedAtTicket;
}

export function pluginShellSummaryTicket(data: unknown): number {
  if (typeof data !== "object" || data === null) return -1;
  return ticketsByData.get(data) ?? 0;
}

export function stampPluginShellSummary<T extends object>(
  data: T,
  ticket: number,
): T {
  ticketsByData.set(data, ticket);
  return data;
}

export function keepNewerPluginShellSummary<T>(
  previous: T | undefined,
  next: T,
): T {
  const nextTicket = pluginShellSummaryTicket(next);
  if (
    previous !== undefined &&
    pluginShellSummaryTicket(previous) > nextTicket
  ) {
    return previous;
  }
  const shared = replaceEqualDeep(previous, next);
  if (typeof shared === "object" && shared !== null) {
    stampPluginShellSummary(shared, nextTicket);
  }
  return shared;
}
