import { Type } from "@bb-box/agents-plugin";

/**
 * A computer as anything saved keeps it: its id, which a rename leaves alone and which it is
 * found by when it is used, and its name, for showing. One saved before ids were kept has the
 * name alone; it is found by that once, and saved again with the id and the name it has now.
 * Whatever saves a computer goes through here and `machines.find`, one way.
 */
export type SavedComputer = { id?: string; name: string };

export const SavedComputerShape = Type.Object({
  id: Type.Optional(Type.String()),
  name: Type.String(),
});

/** The one of `list` a saved computer is: by its id, or by its name where it has none. */
export function savedIn<T extends { id: string; name: string }>(
  list: readonly T[],
  saved: SavedComputer,
): T | undefined {
  if (saved.id !== undefined) return list.find((one) => one.id === saved.id);
  const name = saved.name.trim().toLowerCase();
  return list.find((one) => one.name.toLowerCase() === name);
}

/** Whether a saved computer is to be saved again: it had no id, or its name changed. */
export const savedAgain = (
  saved: SavedComputer,
  now: { id: string; name: string },
) => saved.id !== now.id || saved.name !== now.name;

/** What is said of a saved computer the person it is for can no longer use. */
export const noLonger = (name: string) =>
  `This thread can no longer use "${name}": it was removed, or is no longer shared.`;
