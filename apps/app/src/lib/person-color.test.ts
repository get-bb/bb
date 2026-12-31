import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { personTextColor } from "./person-color";

const people = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id }));
const colors = people.map(({ id }) => personTextColor(people, id));

it("gives the first six people their own color", () => {
  expect(new Set(colors).size).toBe(6);
  expect(colors[6]).toBe(colors[0]);
});

it("uses the same colors as the initials of the share plugin", () => {
  const source = readFileSync(
    new URL("../../../../plugins/share/ui/PersonMark.tsx", import.meta.url),
    "utf8",
  );
  const marks = [...source.matchAll(/"bg-([a-z]+)-500\/20"/gu)].map(
    ([, name]) => name,
  );
  expect(marks).toEqual(
    colors.slice(0, 6).map((color) => /^text-([a-z]+)-/u.exec(color)?.[1]),
  );
});
