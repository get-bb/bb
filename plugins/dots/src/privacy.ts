import { DotsError } from "./api";

export async function requirePrivate(
  owner: string,
  people: readonly { id: string }[],
  canRead: (id: string) => Promise<boolean>,
) {
  if (!people.some((x) => x.id === owner))
    throw new DotsError("The bb owner is unavailable.");
  for (const person of people) {
    if (person.id !== owner && (await canRead(person.id)))
      throw new DotsError("Use a thread only you can read for ChatGPT Dots.");
  }
}
