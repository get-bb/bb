// How Machines' page says a computer: who else may use it, and the code a pairing link carries.
import { describe, expect, test } from "vitest";
import { pairingCodeOf, sharedInWords, type Machine } from "../src/page/words.ts";

const members = [
  { id: "bea", name: "Bea" },
  { id: "cy", name: "Cy" },
  { id: "di", name: "Di" },
];
const sharing = (shared: boolean, sharedWith: string[]) =>
  ({ shared, sharedWith }) as Pick<Machine, "shared" | "sharedWith"> as Machine;

describe("Machines' page", () => {
  test("says who else may use a computer in a few words, by the members' names", () => {
    expect(sharedInWords(sharing(false, []), members)).toBeNull();
    expect(sharedInWords(sharing(true, []), members)).toBe("Shared with everyone");
    expect(sharedInWords(sharing(false, ["bea"]), members)).toBe("Shared with Bea");
    expect(sharedInWords(sharing(false, ["bea", "cy"]), members)).toBe("Shared with Bea and Cy");
    expect(sharedInWords(sharing(false, ["bea", "cy", "di"]), members)).toBe(
      "Shared with 3 people",
    );
    // One who has left is still counted, and said as such.
    expect(sharedInWords(sharing(false, ["gone"]), members)).toBe(
      "Shared with Someone no longer here",
    );
  });

  test("reads the code of a pairing link as the code it is, and none where it has none", () => {
    expect(pairingCodeOf("/pair?code=abcd-1234")).toBe("ABCD-1234");
    // However it was typed: the dash and the case do not matter, spaces neither.
    expect(pairingCodeOf("/pair?code=lddy692d")).toBe("LDDY-692D");
    expect(pairingCodeOf("/pair?code=LDDY%20692D")).toBe("LDDY-692D");
    expect(pairingCodeOf("/pair?code=lddy-692d")).toBe("LDDY-692D");
    expect(pairingCodeOf("/pair?code=K7QX-2M9P#top")).toBe("K7QX-2M9P");
    expect(pairingCodeOf("/pair?code=%20")).toBeNull();
    expect(pairingCodeOf("/pair")).toBeNull();
  });
});
