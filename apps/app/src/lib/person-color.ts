const COLORS = [
  "text-blue-700 dark:text-blue-300",
  "text-green-700 dark:text-green-300",
  "text-pink-700 dark:text-pink-300",
  "text-amber-700 dark:text-amber-300",
  "text-violet-700 dark:text-violet-300",
  "text-cyan-700 dark:text-cyan-300",
];

export function personTextColor(
  people: readonly { id: string }[],
  personId: string,
): string {
  const place = people.findIndex(({ id }) => id === personId);
  return COLORS[Math.max(0, place) % COLORS.length] ?? "";
}
