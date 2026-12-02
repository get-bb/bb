// do-code: what the rail (AppRail.tsx) decides without drawing anything.

/** How many plugin entries the rail draws before it puts the rest in a menu. */
export const RAIL_PLUGIN_LIMIT = 6;

/**
 * The entries drawn in the rail, and the ones in its "More from plugins" menu: all of them up
 * to the limit, and past it one fewer, so that the menu's button takes the last place.
 */
export function splitRailPages<T>(
  pages: ReadonlyArray<T>,
  limit = RAIL_PLUGIN_LIMIT,
): { shown: ReadonlyArray<T>; more: ReadonlyArray<T> } {
  if (pages.length <= limit) return { shown: pages, more: [] };
  return { shown: pages.slice(0, limit - 1), more: pages.slice(limit - 1) };
}

/** A count as a badge operation's answer has it, or null where it is not `{ count: number }`. */
export function railBadgeCount(result: unknown): number | null {
  const count = (result as { count?: unknown } | null)?.count;
  if (typeof count !== "number" || !Number.isFinite(count)) return null;
  return Math.max(0, Math.floor(count));
}

/** What the rail draws for a count: nothing at 0 (or none), and at most "99+". */
export const railBadgeLabel = (count: number | undefined): string | null =>
  count === undefined || count <= 0 ? null : count > 99 ? "99+" : String(count);
