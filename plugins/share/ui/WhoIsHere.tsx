import type { ThreadRowMetadataProps } from "@get-bb/plugin/experimental-ui";
import type { Person } from "../people";
import { PersonMark } from "./PersonMark";

const SHOWN = 3;

export function describeHere(people: readonly Person[]): string {
  const [first, second] = people;
  if (first === undefined) return "";
  if (second === undefined) return `${first.name} is here`;
  if (people.length === 2) return `${first.name} and ${second.name} are here`;
  return `${first.name} and ${people.length - 1} others are here`;
}

export function nameHere(people: readonly Person[]): string {
  const names = people
    .slice(0, 2)
    .map(({ name }) => name.trim().split(/\s+/u)[0])
    .join(", ");
  return people.length > 2 ? `${names} +${people.length - 2}` : names;
}

export function WhoIsHere({
  thread,
  data,
}: ThreadRowMetadataProps<ReadonlyMap<string, readonly Person[]>>) {
  const people = data.get(thread.id);
  if (people === undefined) return null;
  return (
    <span
      role="img"
      title={describeHere(people)}
      aria-label={describeHere(people)}
      className="inline-flex items-center gap-0.5"
    >
      {people.slice(0, SHOWN).map((person) => (
        <PersonMark key={person.id} person={person} small />
      ))}
      {people.length > SHOWN ? (
        <span className="text-xs">+{people.length - SHOWN}</span>
      ) : null}
    </span>
  );
}
