// do-code: what the rail (AppRail.tsx) decides without drawing anything.

/** What the rail draws for a count: nothing at 0 (or none), and at most "99+". */
export const railBadgeLabel = (count: number | undefined): string | null =>
  count === undefined || count <= 0 ? null : count > 99 ? "99+" : String(count);
